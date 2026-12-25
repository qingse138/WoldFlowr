import { DatabaseMigrationPending, probeInstalledWorkspace } from '../db/database';
import { openWorkspace } from '../db/instance';
import { nativeDatabaseVersion, workspaceVersion } from '../db/version';
import { requestDataCutover, type DataCutoverStatus } from '../pwa/protocol';
import { appRelease } from '../pwa/release';

function checkCutover(): Promise<DataCutoverStatus> {
  const controller = navigator.serviceWorker?.controller;
  const workerUrl = new URL('sw.js', new URL(import.meta.env.BASE_URL, location.origin));
  if (!controller || controller.scriptURL !== workerUrl.href) return Promise.resolve('unavailable');

  return new Promise(resolve => {
    const channel = new MessageChannel();
    function finish(status: DataCutoverStatus) {
      clearTimeout(timer);
      channel.port1.close();
      resolve(status);
    }
    const timer = setTimeout(() => finish('unavailable'), 4_000);
    channel.port1.onmessage = ({ data }) => finish(data === 'ready' || data === 'waiting' ? data : 'unavailable');
    try {
      controller.postMessage({ type: requestDataCutover, build: appRelease.build }, [channel.port2]);
    } catch {
      channel.port2.close();
      finish('unavailable');
    }
  });
}

export async function initializeData(onBlocked: () => void): Promise<DataCutoverStatus> {
  let version: number | null | undefined;
  try {
    version = await workspaceVersion();
  } catch {
    // Without a reliable probe, opening with a new version requires a permit.
  }
  let allowMigration = false;
  if (version !== null && version !== nativeDatabaseVersion) {
    if (version !== undefined && version > nativeDatabaseVersion) return 'unavailable';
    const cutover = await checkCutover();
    if (cutover !== 'ready') return cutover;
    try {
      version = await probeInstalledWorkspace();
    } catch {
      return 'unavailable';
    }
    if (version !== null && version > nativeDatabaseVersion) return 'unavailable';
    allowMigration = true;
  }
  try {
    await openWorkspace(allowMigration, onBlocked, version);
    return 'ready';
  } catch (error) {
    // A legacy build can create v1 between the probe and the native open.
    if (error instanceof DatabaseMigrationPending) return 'waiting';
    throw error;
  }
}
