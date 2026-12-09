import { hasAppWrites } from '../lib/app-writes';
import { now } from '../lib/clock';
import { activateUpdate, readShellStatus, type ShellStatus } from '../pwa/protocol';
import { appRelease } from '../pwa/release';

const workers = import.meta.env.PROD && typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
const scope = workers ? new URL(import.meta.env.BASE_URL, location.href).href : '';
const scriptURL = workers ? new URL('sw.js', scope).href : '';
const checkInterval = 5 * 60_000;
const timeout = 20_000;
const slowCheck = '无法完成软件更新检查，应用资源仍在后台准备。';
const failedCheck = '无法完成软件更新检查。请确认网络连接后重新检查。';

type CheckState = 'idle' | 'checking' | 'current' | 'failed';
interface AppUpdateState {
  supported: boolean;
  online: boolean;
  shellReady: boolean;
  fallbackBuild: string | null;
  pending: boolean;
  deferred: boolean;
  checking: CheckState;
  applying: boolean;
  error: string | null;
}

let state: AppUpdateState = {
  supported: Boolean(workers),
  online: true,
  shellReady: false,
  fallbackBuild: null,
  pending: false,
  deferred: false,
  checking: 'idle',
  applying: false,
  error: null,
};
const listeners = new Set<() => void>();
const installations = new WeakMap<ServiceWorker, Promise<boolean>>();
let registration: ServiceWorkerRegistration | undefined;
let controllerStatus: ShellStatus | undefined;
let controllerStatusFor: ServiceWorker | null | undefined;
let lastCheck = -Infinity;
let checkInProgress: Promise<void> | undefined;
let deferredWorker: ServiceWorker | null = null;
let started = false;

function publish(patch: Partial<AppUpdateState>) {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
}

export const getAppUpdateState = () => state;

export function subscribeAppUpdates(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function ownWorker(worker: ServiceWorker | null | undefined): worker is ServiceWorker {
  return Boolean(worker && worker.scriptURL === scriptURL && worker.state !== 'redundant');
}

function ownController() {
  const worker = workers?.controller;
  return ownWorker(worker) && registration?.scope === scope && registration.active === worker ? worker : null;
}

function ownRegistration(reg: ServiceWorkerRegistration | undefined) {
  return Boolean(reg && reg.scope === scope && [reg.installing, reg.waiting, reg.active].some(ownWorker));
}

function verifiedControllerStatus() {
  const controller = ownController();
  return controller && controller === controllerStatusFor ? controllerStatus : undefined;
}

function pendingWorker() {
  const waiting = registration?.waiting;
  if (ownWorker(waiting) && waiting.state === 'installed') return waiting;
  const shell = verifiedControllerStatus();
  return shell && (shell.targetBuild ?? shell.build) !== appRelease.build ? ownController() : null;
}

function reflectWorkers(patch: Partial<AppUpdateState> = {}) {
  const pending = pendingWorker();
  const shell = verifiedControllerStatus();
  const checking = patch.checking ?? state.checking;
  publish({
    ...patch,
    shellReady: shell?.ready === true,
    fallbackBuild: shell?.ready && shell.targetReady === false ? shell.build : null,
    pending: pending !== null,
    deferred: pending !== null && pending === deferredWorker,
    checking: checking === 'current' && (!shell?.ready || shell.targetReady === false) ? 'idle' : checking,
  });
}

function queryShell(worker: ServiceWorker, repair = false): Promise<ShellStatus> {
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const finish = () => {
      channel.port1.close();
      clearTimeout(timer);
    };
    const timer = setTimeout(() => {
      finish();
      reject(new Error('Service worker status timed out'));
    }, timeout);
    channel.port1.onmessage = (event: MessageEvent<ShellStatus>) => {
      finish();
      resolve(event.data);
    };
    try {
      worker.postMessage({ type: readShellStatus, repair, clientBuild: appRelease.build }, [channel.port2]);
    } catch (error) {
      finish();
      reject(error);
    }
  });
}

let shellQuery = 0;
async function inspectShell(repair = false) {
  const worker = ownController();
  const query = ++shellQuery;
  const status = worker ? await queryShell(worker, repair).catch(() => undefined) : undefined;
  if (worker !== ownController()) return undefined;
  if (query === shellQuery) {
    controllerStatusFor = worker;
    controllerStatus = status;
    reflectWorkers();
  }
  return status;
}

function refreshController() {
  reflectWorkers();
  void inspectShell().then((shell) => {
    if (shell?.ready && !state.pending && navigator.onLine && state.checking === 'idle') {
      reflectWorkers({ checking: 'current' });
    }
  });
}

function observeInstall() {
  const reg = registration;
  const worker = reg?.installing;
  if (!ownWorker(worker)) return;
  const existing = installations.get(worker);
  if (existing) return existing;

  // The UI deadline does not end the browser's install or detach this listener.
  const result = new Promise<boolean>((resolve) => {
    const inspect = () => {
      if (worker.state === 'parsed' || worker.state === 'installing') return;
      worker.removeEventListener('statechange', inspect);
      resolve(worker.state !== 'redundant');
    };
    worker.addEventListener('statechange', inspect);
    inspect();
  });
  installations.set(worker, result);
  void result.then((installed) => {
    if (reg !== registration) return;
    if (installed) {
      reflectWorkers(state.error === slowCheck ? { checking: 'idle', error: null } : {});
      refreshController();
    } else {
      reflectWorkers({ checking: 'failed', error: '新版应用资源下载或校验失败。请联网后重新检查更新。' });
    }
  });
  return result;
}

async function resolveRegistration(container: ServiceWorkerContainer) {
  const match = await container.getRegistration(scope);
  const reg = match && ownRegistration(match)
    ? match
    : await container.register(scriptURL, { scope, updateViaCache: 'none' });
  if (!reg || reg.scope !== scope) throw new Error('Unexpected service worker scope');
  if (registration !== reg) {
    registration?.removeEventListener('updatefound', observeInstall);
    registration = reg;
    reg.addEventListener('updatefound', observeInstall);
  }
  return reg;
}

export function checkAppUpdate(manual = true) {
  if (!workers || checkInProgress) return checkInProgress;
  if (!manual && now().getTime() - lastCheck < checkInterval) return;
  lastCheck = now().getTime();
  if (manual) deferredWorker = null;
  reflectWorkers({ checking: 'checking', error: null });
  const timer = setTimeout(() => {
    if (state.checking === 'checking') reflectWorkers({ checking: 'failed', error: slowCheck });
  }, timeout);
  checkInProgress = (async () => {
    try {
      const reg = await resolveRegistration(workers);
      let installing = observeInstall();
      if (!installing && ownWorker(reg.active) && navigator.onLine) {
        await reg.update();
        installing = observeInstall();
      }
      if (installing && !await installing) throw new Error('Service worker installation failed');
      if (!ownRegistration(reg)) throw new Error('No valid registration');
      const shell = await inspectShell(navigator.onLine && (manual || state.fallbackBuild !== null));
      if (!shell?.ready) {
        if (installing && !ownController()) {
          // The first valid install may be between installed and clients.claim().
          reflectWorkers({ checking: 'idle', error: null });
          return;
        }
        throw new Error('No verified controller shell');
      }
      if (manual && !navigator.onLine && !state.pending) throw new Error('Offline');
      reflectWorkers({ checking: navigator.onLine ? 'current' : 'idle', error: null });
    } catch {
      if (!ownRegistration(registration)) {
        registration?.removeEventListener('updatefound', observeInstall);
        registration = undefined;
      }
      await inspectShell();
      reflectWorkers({
        checking: 'failed',
        error: !state.error || state.error === slowCheck ? failedCheck : state.error,
      });
    }
  })().finally(() => {
    clearTimeout(timer);
    checkInProgress = undefined;
  });
  return checkInProgress;
}

export function startAppUpdates() {
  if (started) return;
  started = true;
  publish({ online: navigator.onLine });
  window.addEventListener('offline', () => publish({ online: false }));
  window.addEventListener('online', () => {
    publish({ online: true });
    lastCheck = -Infinity;
    void checkAppUpdate(false);
  });
  if (!workers) return;
  workers.addEventListener('controllerchange', refreshController);
  const onForeground = () => {
    refreshController();
    void checkAppUpdate(false);
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') onForeground();
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) onForeground();
  });
  onForeground();
}

export function deferAppUpdate() {
  deferredWorker = pendingWorker();
  reflectWorkers();
}

function waitForControl(target: ServiceWorker, container: ServiceWorkerContainer) {
  return new Promise<void>((resolve, reject) => {
    function done(error?: Error) {
      clearTimeout(timer);
      container.removeEventListener('controllerchange', inspect);
      target.removeEventListener('statechange', inspect);
      if (error) reject(error);
      else resolve();
    }
    function inspect() {
      if (container.controller === target) done();
      else if (target.state === 'redundant') done(new Error('Update was superseded'));
    }
    const timer = setTimeout(() => done(new Error('Update activation timed out')), timeout);
    container.addEventListener('controllerchange', inspect);
    target.addEventListener('statechange', inspect);
    try {
      if (container.controller !== target) target.postMessage({ type: activateUpdate });
      inspect();
    } catch (error) {
      done(error instanceof Error ? error : new Error('Update could not be requested'));
    }
  });
}

export async function applyAppUpdate() {
  const target = pendingWorker();
  if (!workers || !target || state.applying) return;
  const settingsUrl = location.href;
  const canReload = () => location.href === settingsUrl && !hasAppWrites();
  const savedWork = '请先完成正在保存或导入的操作，再到设置确认更新。';
  if (!canReload()) {
    publish({ error: savedWork });
    return;
  }
  publish({ applying: true, error: null });
  try {
    const staged = await queryShell(target, navigator.onLine);
    if (!(staged.targetReady ?? staged.ready)) throw new Error('Update shell is incomplete');
    if (!canReload()) {
      publish({ error: savedWork });
      return;
    }
    await waitForControl(target, workers);
    const launched = await queryShell(target);
    if (!launched.ready || launched.build !== (staged.targetBuild ?? staged.build) || ownController() !== target) {
      throw new Error('Updated shell cannot launch');
    }
    if (!canReload()) {
      publish({ error: savedWork });
      return;
    }
    location.reload();
  } catch {
    publish({ error: '未能启用新版。可继续使用当前页面，联网后重新检查更新再试。' });
  } finally {
    publish({ applying: false });
  }
}
