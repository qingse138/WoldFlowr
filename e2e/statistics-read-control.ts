import { expect, type Page } from '@playwright/test';

type Fault = 'abort' | 'unknown' | 'hold-abort' | 'hold-complete';
type Read = { id: number; range: string; outcome?: 'complete' | 'abort' | 'unknown'; generation?: number; scores?: number };

declare global {
  interface Window {
    statisticsReadControl: {
      arm: (fault: Fault, repeat: boolean) => void;
      clear: () => void;
      reads: Read[];
      release: (id: number) => void;
    };
  }
}

/** Delay delivery after native completion, so the original snapshot releases its database locks. */
export async function installStatisticsReadControl(page: Page) {
  await page.addInitScript(() => {
    const transaction = IDBDatabase.prototype.transaction;
    let fault: Fault | undefined;
    let repeat = false;
    const reads: Read[] = [];
    const held = new Map<number, Array<() => void>>();
    window.statisticsReadControl = {
      arm(next, persistent) { fault = next; repeat = persistent; },
      clear() { fault = undefined; },
      reads,
      release(id) {
        const deliver = held.get(id);
        if (!deliver) throw new Error(`Read ${id} is not held`);
        held.delete(id);
        deliver.forEach(callback => callback());
      },
    };
    IDBDatabase.prototype.transaction = function (names, mode, options) {
      const stores = new Set(typeof names === 'string' ? [names] : names);
      if (mode !== 'readonly' || !stores.has('user3_recallReviews') || !stores.has('user3_consolidationRatings') || stores.size !== 10) {
        return transaction.call(this, names, mode, options);
      }
      const read: Read = {
        id: reads.length + 1,
        range:
          document.querySelector('[data-statistics-range]')?.getAttribute('data-statistics-range') ??
          document.querySelector('select')?.value ??
          '',
      };
      reads.push(read);
      const injected = fault;
      if (!repeat) fault = undefined;
      if (injected === 'unknown') {
        read.outcome = 'unknown';
        throw new DOMException('Injected statistics transaction failure', 'UnknownError');
      }
      const tx = transaction.call(this, names, mode, options);
      function defer(deliver: () => void) {
        const queue = held.get(read.id) ?? [];
        queue.push(deliver);
        held.set(read.id, queue);
      }
      const holdEvent = injected === 'hold-complete' ? 'complete' : injected === 'hold-abort' ? 'abort' : undefined;
      const generation = holdEvent === 'complete' ? tx.objectStore('runtimeState3').get('generation') : undefined;
      const scoreCount = holdEvent === 'complete' ? tx.objectStore('user3_recallReviews').count() : undefined;
      tx.addEventListener('complete', () => {
        read.outcome = 'complete';
        read.generation = generation?.result?.value;
        read.scores = scoreCount?.result;
      });
      tx.addEventListener('abort', () => { read.outcome = 'abort'; });
      if (holdEvent) {
        Object.defineProperty(tx, `on${holdEvent}`, {
          set(handler: (event: Event) => void) {
            tx.addEventListener(holdEvent, event => { defer(() => handler.call(tx, event)); }, { once: true });
          },
        });
      }
      if (injected === 'hold-abort') {
        const objectStore = tx.objectStore.bind(tx);
        Object.defineProperty(tx, 'objectStore', { value(name: string) {
          const store = objectStore(name);
          const get = store.get.bind(store);
          Object.defineProperty(store, 'get', { configurable: true, value(key: IDBValidKey | IDBKeyRange) {
            const request = get(key);
            Object.defineProperty(request, 'onerror', { set(handler: (event: Event) => void) {
              request.addEventListener('error', event => {
                event.stopPropagation();
                defer(() => handler.call(request, event));
              }, { once: true });
            } });
            return request;
          } });
          return store;
        } });
      }
      if (injected === 'abort' || injected === 'hold-abort') queueMicrotask(() => tx.abort());
      return tx;
    };
  });
}

export const armStatisticsRead = (page: Page, fault: Fault, repeat = false) =>
  page.evaluate(({ fault, repeat }) => window.statisticsReadControl.arm(fault, repeat), { fault, repeat });
export const clearStatisticsFault = (page: Page) => page.evaluate(() => window.statisticsReadControl.clear());
export const readStatisticsTrace = (page: Page) => page.evaluate(() => window.statisticsReadControl.reads);
export const releaseStatisticsRead = (page: Page, id: number) => page.evaluate(async id => {
  window.statisticsReadControl.release(id);
  await new Promise<void>(resolve => setTimeout(resolve, 0));
}, id);

export async function waitForStatisticsRead(page: Page, after: number, expected: Partial<Read>) {
  const match = (row: Read) => row.id > after && Object.entries(expected).every(([key, value]) => row[key as keyof Read] === value);
  await expect.poll(async () => (await readStatisticsTrace(page)).some(match)).toBe(true);
  return (await readStatisticsTrace(page)).filter(match).at(-1)!;
}
