import { hasAppWrites } from '../lib/app-writes';
import { now } from '../lib/clock';
import { activateUpdate, readShellStatus, type ShellStatus } from '../pwa/protocol';
import { appRelease } from '../pwa/release';

const workers = import.meta.env.PROD && typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
const scope = import.meta.env.BASE_URL;
const checkInterval = 5 * 60_000;
const timeout = 20_000;

type CheckState = 'idle' | 'checking' | 'current' | 'failed';
interface AppUpdateState {
  supported: boolean;
  online: boolean;
  shellReady: boolean;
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
  pending: false,
  deferred: false,
  checking: 'idle',
  applying: false,
  error: null,
};
const listeners = new Set<() => void>();
const observed = new WeakSet<ServiceWorker>();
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

function pendingWorker() {
  if (registration?.waiting?.state === 'installed') return registration.waiting;
  if (controllerStatusFor === workers?.controller && controllerStatus && controllerStatus.build !== appRelease.build) {
    return workers?.controller ?? null;
  }
  return null;
}

function reflectWorkers() {
  const pending = pendingWorker();
  publish({
    shellReady: controllerStatusFor === workers?.controller && controllerStatus?.ready === true,
    pending: pending !== null,
    deferred: pending !== null && pending === deferredWorker,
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
      worker.postMessage({ type: readShellStatus, repair }, [channel.port2]);
    } catch (error) {
      finish();
      reject(error);
    }
  });
}

let shellQuery = 0;
async function inspectShell(repair = false) {
  const worker = workers?.controller;
  const query = ++shellQuery;
  const status = worker ? await queryShell(worker, repair).catch(() => undefined) : undefined;
  if (worker === workers?.controller && query === shellQuery) {
    controllerStatusFor = worker;
    controllerStatus = status;
    reflectWorkers();
  }
  return status;
}

function waitForInstall(worker: ServiceWorker): Promise<void> {
  return new Promise((resolve, reject) => {
    function done(error?: Error) {
      clearTimeout(timer);
      worker.removeEventListener('statechange', inspect);
      if (error) reject(error);
      else resolve();
    }
    function inspect() {
      if (worker.state === 'redundant') done(new Error('Service worker installation failed'));
      if (['installed', 'activating', 'activated'].includes(worker.state)) done();
    }
    const timer = setTimeout(() => done(new Error('Service worker installation timed out')), timeout);
    worker.addEventListener('statechange', inspect);
    inspect();
  });
}

function observeInstall() {
  const worker = registration?.installing;
  if (!worker || observed.has(worker)) return;
  observed.add(worker);
  void waitForInstall(worker).then(
    reflectWorkers,
    () => publish({ checking: 'failed', error: '新版应用资源下载或校验失败。请联网后重新检查更新。' }),
  );
}

export function checkAppUpdate(manual = true) {
  if (!workers || checkInProgress) return checkInProgress;
  if (!manual && now().getTime() - lastCheck < checkInterval) return;
  lastCheck = now().getTime();
  publish({ checking: 'checking', error: null });
  checkInProgress = (async () => {
    try {
      if (!registration) {
        registration = await workers.getRegistration(scope) ??
          await workers.register(`${scope}sw.js`, { scope, updateViaCache: 'none' });
        registration.addEventListener('updatefound', observeInstall);
        observeInstall();
      }
      const initialInstall = registration.installing;
      if (initialInstall) await waitForInstall(initialInstall);
      if (registration.active && navigator.onLine) {
        await registration.update();
        if (registration.installing) await waitForInstall(registration.installing);
      }
      const shell = await inspectShell(manual && navigator.onLine);
      reflectWorkers();
      if (workers.controller && !shell?.ready) throw new Error('Shell cache is unavailable');
      if (manual && !navigator.onLine && !state.pending) throw new Error('Offline');
      if (manual) {
        deferredWorker = null;
        reflectWorkers();
      }
      publish({ checking: navigator.onLine ? 'current' : 'idle' });
    } catch {
      await inspectShell();
      publish({
        checking: 'failed',
        error: '无法完成软件更新检查。请确认网络连接后重新检查。',
      });
    }
  })().finally(() => { checkInProgress = undefined; });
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
  workers.addEventListener('controllerchange', () => {
    reflectWorkers();
    void inspectShell();
  });
  const onForeground = () => {
    reflectWorkers();
    void inspectShell();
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
    if (!(await queryShell(target, navigator.onLine)).ready) throw new Error('Update shell is incomplete');
    if (!canReload()) {
      publish({ error: savedWork });
      return;
    }
    await waitForControl(target, workers);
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
