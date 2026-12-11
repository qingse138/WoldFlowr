interface CutoverState {
  sealedVersion: number;
  legacyNavigations: string[];
}

const storageName = 'WordFlowSchemaCutover';
const storeName = 'policy';
const stateKey = 'user-data';
export const cutoverLock = 'WordFlow:user-data-schema-cutover';

function openLedger() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(storageName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

async function run<T>(mode: IDBTransactionMode, request: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await openLedger();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(storeName, mode);
      const result = request(transaction.objectStore(storeName));
      transaction.onabort = () => reject(transaction.error);
      transaction.oncomplete = () => resolve(result.result);
    });
  } finally {
    db.close();
  }
}

export async function readCutover(): Promise<CutoverState> {
  const state: unknown = await run('readonly', store => store.get(stateKey));
  if (state === undefined) return { sealedVersion: 0, legacyNavigations: [] };
  if (!state || typeof state !== 'object' || !('sealed' in state) || typeof state.sealed !== 'boolean' ||
      !('legacyNavigations' in state) || !Array.isArray(state.legacyNavigations) ||
      !state.legacyNavigations.every(id => typeof id === 'string' && id.length > 0)) {
    throw new Error('Invalid WordFlow cutover state');
  }
  const sealedVersion = 'sealedVersion' in state ? state.sealedVersion : state.sealed ? 2 : 0;
  if (typeof sealedVersion !== 'number' || !Number.isSafeInteger(sealedVersion) || sealedVersion < 0 ||
      state.sealed !== (sealedVersion >= 2)) throw new Error('Invalid WordFlow cutover version');
  return { sealedVersion, legacyNavigations: state.legacyNavigations };
}

/** Call under the origin-wide cutover lock. Resolves after the policy is durable. */
export async function writeCutover(state: CutoverState) {
  await run('readwrite', store => store.put({ ...state, sealed: state.sealedVersion >= 2 }, stateKey));
}
