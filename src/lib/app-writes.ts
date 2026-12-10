let pending = 0;
const listeners = new Set<() => void>();

function changePending(by: number) {
  pending += by;
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // Write state observers cannot change the outcome of the operation.
    }
  }
}

export function hasAppWrites() {
  return pending > 0;
}

export function subscribeAppWrites(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

// Keep running operations visible even if the initiating page is unmounted.
export function trackAppWrite<Args extends unknown[], Result>(operation: (...args: Args) => Promise<Result>) {
  return async (...args: Args): Promise<Result> => {
    changePending(1);
    try {
      return await operation(...args);
    } finally {
      changePending(-1);
    }
  };
}
