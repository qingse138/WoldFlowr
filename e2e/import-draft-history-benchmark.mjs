// Production PWA benchmark & concurrency probe for P2-1 (historical review scan & cancellation).
// Usage (after `npm run build`):
//   node e2e/import-draft-history-benchmark.mjs --browser webkit --history 0,10500 --runs 3
//   node e2e/import-draft-history-benchmark.mjs --browser webkit --history 10500 --runs 3 --cancel
//   node e2e/import-draft-history-benchmark.mjs --browser chromium --history 0,500,5000,10500,25000 --runs 3
import { chromium, webkit } from '@playwright/test';
import { createServer } from 'node:http';
import { readFileSync, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
};

function parseArgs(argv) {
  const opts = {
    browser: 'webkit',
    historyPerTable: [0, 10500],
    spellingRowsOverride: null, // optional override (e.g. 0 for P-12 1,000 recall-only UI-high)
    distinctWordIds: null, // null = 1 distinct word per row; number = concentrate rows onto N distinct wordIds
    workloads: ['unmatched'], // unmatched | hit10 | hit50 | hit90 | hit100 | astra-hits | same-prefix | unicode | case-variants
    inputCount: 1000,
    runs: 3,
    cancel: true,
    cancelAt: 1, // 1 for P-13 1st key, 10 for P-14 mid-scan
    timeoutMs: 90_000,
    port: 4397,
    distDir: resolve(process.cwd(), 'dist'),
    profilePrefix: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--browser') opts.browser = argv[++i];
    else if (arg === '--history') opts.historyPerTable = argv[++i].split(',').map((s) => Number(s.trim()));
    else if (arg === '--spelling-rows') opts.spellingRowsOverride = Number(argv[++i]);
    else if (arg === '--distinct') opts.distinctWordIds = Number(argv[++i]);
    else if (arg === '--workloads') opts.workloads = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (arg === '--inputs') opts.inputCount = Number(argv[++i]);
    else if (arg === '--runs') opts.runs = Number(argv[++i]);
    else if (arg === '--no-cancel') opts.cancel = false;
    else if (arg === '--cancel-at') opts.cancelAt = Number(argv[++i]);
    else if (arg === '--timeout') opts.timeoutMs = Number(argv[++i]);
    else if (arg === '--port') opts.port = Number(argv[++i]);
    else if (arg === '--dist') opts.distDir = resolve(argv[++i]);
    else if (arg === '--profile-prefix') opts.profilePrefix = argv[++i];
  }
  return opts;
}

function normalizeWordForMatch(word) {
  return word.trim().normalize('NFC').toLowerCase().normalize('NFC');
}

function createWordId(word) {
  return `word:v1:${word.trim().normalize('NFC')}`;
}

function loadRealEcdictWords(limit) {
  const dictDir = join(process.cwd(), 'public', 'dict');
  const manifest = JSON.parse(readFileSync(join(dictDir, 'manifest.json'), 'utf8'));
  const words = [];
  const seenNorm = new Set();
  for (const shard of manifest.shards) {
    const rows = JSON.parse(readFileSync(join(dictDir, shard.path), 'utf8'));
    for (const row of rows) {
      const norm = normalizeWordForMatch(row.word);
      if (!norm || seenNorm.has(norm)) continue;
      seenNorm.add(norm);
      words.push(row.word);
      if (words.length >= limit) return { words, realEcdictCount: words.length };
    }
  }
  const realEcdictCount = words.length;
  for (let i = 0; words.length < limit; i++) {
    const ch = String.fromCharCode(97 + (i % 26));
    words.push(`${ch}syntheticpool${String(i).padStart(6, '0')}`);
  }
  return { words, realEcdictCount };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function startStaticServer(distDir, port) {
  return new Promise((resolveServer, rejectServer) => {
    const server = createServer((req, res) => {
      const rawUrl = (req.url || '/').split('?')[0];
      // Block builtin dictionary manifest so SW/app never starts background ECDICT import during measurement.
      if (rawUrl.endsWith('/dict/manifest.json') || rawUrl === '/dict/manifest.json') {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end('{"error":"blocked-for-benchmark"}');
        return;
      }
      const relPath = rawUrl === '/' ? 'index.html' : rawUrl.replace(/^\/+/, '');
      let filePath = resolve(distDir, relPath);
      if (!filePath.startsWith(distDir)) {
        res.writeHead(403);
        res.end();
        return;
      }
      try {
        const st = statSync(filePath);
        if (st.isDirectory()) filePath = join(filePath, 'index.html');
        const body = readFileSync(filePath);
        res.writeHead(200, {
          'Content-Type': MIME[extname(filePath)] || 'application/octet-stream',
          'Cache-Control': 'no-store',
        });
        res.end(body);
      } catch {
        try {
          const body = readFileSync(join(distDir, 'index.html'));
          res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
          res.end(body);
        } catch {
          res.writeHead(404);
          res.end();
        }
      }
    });
    server.on('error', rejectServer);
    server.listen(port, '127.0.0.1', () => resolveServer(server));
  });
}

function buildUnmatchedCsv(count, round) {
  const lines = ['Word'];
  for (let j = 0; j < count; j++) {
    const letter = String.fromCharCode(97 + (j % 26));
    lines.push(`${letter}-never-seen-${round}-${j}`);
  }
  return lines.join('\n');
}

function buildWorkloadCsv(workload, count, round, poolSlice) {
  const lines = ['Word'];
  const poolLen = poolSlice.length;
  // Exclude 'apple' and 'banana' which are seeded in book-a/dict so addable count stays clean.
  const hitPool = poolSlice.filter((w) => {
    const n = normalizeWordForMatch(w);
    return n !== 'apple' && n !== 'banana';
  });
  const pickHitUpper = (idx) => hitPool[idx % hitPool.length].toUpperCase();

  if (workload === 'unmatched') {
    return buildUnmatchedCsv(count, round);
  }
  if (workload === 'astra-hits') {
    // Exact Astra P-6 dataset: ecdict[100..100+count) uppercased (all 'a'-prefixed hits in history)
    const start = Math.min(100, Math.max(0, poolLen - count));
    for (let j = 0; j < count; j++) {
      const w = poolSlice[(start + j) % poolLen];
      lines.push(w.toUpperCase());
    }
    return lines.join('\n');
  }
  if (workload === 'hit10' || workload === 'hit50' || workload === 'hit90' || workload === 'hit100') {
    const pct = workload === 'hit10' ? 0.1 : workload === 'hit50' ? 0.5 : workload === 'hit90' ? 0.9 : 1.0;
    const hitCount = Math.round(count * pct);
    const step = Math.max(1, Math.floor(hitPool.length / Math.max(1, hitCount)));
    for (let j = 0; j < hitCount; j++) {
      lines.push(pickHitUpper(j * step));
    }
    for (let j = 0; j < count - hitCount; j++) {
      const letter = String.fromCharCode(97 + (j % 26));
      lines.push(`${letter}-miss-${workload}-${round}-${j}`);
    }
    return lines.join('\n');
  }
  if (workload === 'same-prefix') {
    // P-9: 100% same ASCII prefix ('a...') with 50% hits + 50% dense 'a'-misses
    const half = Math.floor(count / 2);
    for (let j = 0; j < half; j++) {
      lines.push(pickHitUpper(j));
    }
    for (let j = 0; j < count - half; j++) {
      lines.push(`ab-dense-miss-${round}-${String(j).padStart(4, '0')}`);
    }
    return lines.join('\n');
  }
  if (workload === 'case-variants') {
    // P-10: dense mixed case variants hitting history entries (Title, UPPER, alternating)
    for (let j = 0; j < count; j++) {
      const base = hitPool[j % hitPool.length];
      if (j % 3 === 0) lines.push(base.toUpperCase());
      else if (j % 3 === 1) lines.push(base[0].toUpperCase() + base.slice(1).toLowerCase());
      else lines.push([...base].map((ch, k) => (k % 2 === 0 ? ch.toUpperCase() : ch.toLowerCase())).join(''));
    }
    return lines.join('\n');
  }
  if (workload === 'unicode') {
    // P-11: Unicode & non-ASCII prefixes (café, naïve, résumé, U+FFFF boundary, Emoji) mixed with ASCII hits
    const half = Math.floor(count / 2);
    const prefixes = ['café', 'naïve', 'résumé', 'über', 'αβγ', 'ab\uffffz', '😀word'];
    for (let j = 0; j < half; j++) {
      lines.push(`${prefixes[j % prefixes.length]}-${round}-${j}`);
    }
    for (let j = 0; j < count - half; j++) {
      lines.push(pickHitUpper(j * 3));
    }
    return lines.join('\n');
  }
  return buildUnmatchedCsv(count, round);
}

const opts = parseArgs(process.argv.slice(2));
const maxNeededWords = Math.max(
  1,
  ...opts.historyPerTable.map((n) => (opts.distinctWordIds ? Math.min(n, opts.distinctWordIds) : n)),
);
const { words: ecdictPool, realEcdictCount } = loadRealEcdictWords(maxNeededWords);
console.error(`[pool] requested=${maxNeededWords}, realEcdict=${Math.min(maxNeededWords, realEcdictCount)}, synthetic=${Math.max(0, maxNeededWords - realEcdictCount)}`);
const server = await startStaticServer(opts.distDir, opts.port);
const baseUrl = `http://127.0.0.1:${opts.port}/`;
const browserType = opts.browser === 'webkit' ? webkit : chromium;

const allSummaries = [];

try {
  for (const historyPerTable of opts.historyPerTable) {
    const distinctTarget = opts.distinctWordIds ? Math.min(historyPerTable, opts.distinctWordIds) : historyPerTable;
    const browser = opts.profilePrefix ? null : await browserType.launch();
    const context = opts.profilePrefix
      ? await browserType.launchPersistentContext(`${opts.profilePrefix}-${opts.browser}-${historyPerTable}`, {
          viewport: { width: 1280, height: 800 },
          locale: 'zh-CN',
        })
      : await browser.newContext({
          viewport: { width: 1280, height: 800 },
          locale: 'zh-CN',
        });

    try {
      await context.addInitScript(() => {
        const origTx = IDBDatabase.prototype.transaction;
        const origStoreMethods = ['get', 'getAll', 'getAllKeys', 'openCursor', 'openKeyCursor', 'count'];
        const origIndexMethods = ['get', 'getAll', 'getAllKeys', 'openCursor', 'openKeyCursor', 'count'];
        const savedStore = Object.fromEntries(origStoreMethods.map((m) => [m, IDBObjectStore.prototype[m]]));
        const savedIndex = Object.fromEntries(origIndexMethods.map((m) => [m, IDBIndex.prototype[m]]));
        const savedCursorContinue = IDBCursor.prototype.continue;
        const origAbort = AbortController.prototype.abort;

        window.__histProbe = {
          enabled: false,
          mode: 'normal', // 'normal' | 'trigger-on-review' | 'trigger-on-preview-tx'
          txCount: 0,
          previewTxCount: 0,
          requests: 0,
          reviewCursorOpenCount: 0,
          reviewKeyCallbacks: 0,
          reviewGetAllCalls: 0,
          reviewGetAllRows: 0,
          reviewKeysBeforeAbort: null,
          reviewKeysAfterAbort: 0,
          triggerThreshold: 1,
          abortTriggeredAt: null,
          firstReviewKeyAt: null,
          lastReviewKeyAt: null,
          previewTxStartAt: null,
          previewTxEndAt: null,
          previewTxAborted: false,
          unhandled: [],
          triggerFired: false,
          onTrigger: null,
          delayBookRead: false,
          heldBookContinue: null,
          bookReadHoldCount: 0,
          createdBookId: null,
          reset(mode = 'normal', triggerThreshold = 1) {
            this.enabled = true;
            this.mode = mode;
            this.triggerThreshold = triggerThreshold;
            this.txCount = 0;
            this.previewTxCount = 0;
            this.requests = 0;
            this.reviewCursorOpenCount = 0;
            this.reviewKeyCallbacks = 0;
            this.reviewGetAllCalls = 0;
            this.reviewGetAllRows = 0;
            this.reviewKeysBeforeAbort = null;
            this.reviewKeysAfterAbort = 0;
            this.abortTriggeredAt = null;
            this.firstReviewKeyAt = null;
            this.lastReviewKeyAt = null;
            this.previewTxStartAt = null;
            this.previewTxEndAt = null;
            this.previewTxAborted = false;
            this.triggerFired = false;
          },
          markAbort() {
            if (this.abortTriggeredAt === null) {
              this.abortTriggeredAt = performance.now();
              this.reviewKeysBeforeAbort = this.reviewKeyCallbacks;
            }
          },
        };

        AbortController.prototype.abort = function (...args) {
          const p = window.__histProbe;
          if (p.enabled && p.triggerFired && p.abortTriggeredAt === null) {
            p.abortTriggeredAt = performance.now();
            p.reviewKeysBeforeAbort = p.reviewKeyCallbacks;
          }
          return origAbort.apply(this, args);
        };

        window.addEventListener('unhandledrejection', (e) => {
          window.__histProbe.unhandled.push(String(e.reason));
        });

        const txMeta = new WeakMap();
        IDBDatabase.prototype.transaction = function (storeNames, mode, options) {
          const tx = origTx.call(this, storeNames, mode, options);
          const names = Array.isArray(storeNames) ? storeNames : [storeNames];
          const isPreviewTx =
            (mode === 'readonly' || mode === undefined) &&
            names.includes('user4_recallReviews') &&
            names.includes('user4_spellingReviews') &&
            names.includes('user4_wordbookMembers');
          const probe = window.__histProbe;
          if (probe.enabled) {
            probe.txCount++;
            if (isPreviewTx) {
              probe.previewTxCount++;
              const startAt = performance.now();
              if (probe.previewTxStartAt === null) probe.previewTxStartAt = startAt;
              txMeta.set(tx, { isPreviewTx: true, startAt });
              tx.addEventListener('complete', () => {
                if (probe.enabled && probe.previewTxEndAt === null) {
                  probe.previewTxEndAt = performance.now();
                }
              });
              tx.addEventListener('abort', () => {
                if (probe.enabled && probe.previewTxEndAt === null) {
                  probe.previewTxEndAt = performance.now();
                  probe.previewTxAborted = true;
                }
              });
              if (probe.mode === 'trigger-on-preview-tx' && !probe.triggerFired) {
                probe.triggerFired = true;
                if (typeof probe.onTrigger === 'function') {
                  queueMicrotask(() => probe.onTrigger({ at: performance.now(), kind: 'preview-tx' }));
                }
              }
            }
          }
          return tx;
        };

        // Also capture newly created wordbook ID during setup
        const origAdd = IDBObjectStore.prototype.add;
        IDBObjectStore.prototype.add = function (value, ...rest) {
          if (this.name === 'user4_wordbooks' && value && typeof value.id === 'string') {
            window.__histProbe.createdBookId = value.id;
          }
          return origAdd.call(this, value, ...rest);
        };

        function wrapReqMethod(proto, name, origFn, isIndex) {
          proto[name] = function (...args) {
            const req = origFn.apply(this, args);
            const probe = window.__histProbe;
            const storeName = isIndex ? this.objectStore?.name : this.name;
            const tx = isIndex ? this.objectStore?.transaction : this.transaction;
            const meta = tx ? txMeta.get(tx) : null;

            // Optional hold for recovered-draft setup (hold 2nd readonly runtimeState4.get('generation') after create)
            if (
              probe.delayBookRead &&
              probe.createdBookId &&
              !isIndex &&
              name === 'get' &&
              storeName === 'runtimeState4' &&
              args[0] === 'generation' &&
              tx &&
              tx.mode === 'readonly' &&
              tx.objectStoreNames.length === 1
            ) {
              probe.bookReadHoldCount++;
              if (probe.bookReadHoldCount === 2) {
                probe.delayBookRead = false;
                const listeners = [];
                let savedOnSuccess = null;
                let readyEvent = null;
                const origAddListener = req.addEventListener.bind(req);
                req.addEventListener = function (type, fn, opts) {
                  if (type === 'success') {
                    listeners.push(fn);
                    return;
                  }
                  return origAddListener(type, fn, opts);
                };
                Object.defineProperty(req, 'onsuccess', {
                  configurable: true,
                  get() { return savedOnSuccess; },
                  set(fn) { savedOnSuccess = fn; },
                });
                origAddListener('success', (ev) => {
                  readyEvent = ev;
                });
                probe.heldBookContinue = () => {
                  if (readyEvent) {
                    if (savedOnSuccess) savedOnSuccess.call(req, readyEvent);
                    for (const fn of listeners) fn.call(req, readyEvent);
                  } else {
                    origAddListener('success', (ev) => {
                      if (savedOnSuccess) savedOnSuccess.call(req, ev);
                      for (const fn of listeners) fn.call(req, ev);
                    });
                  }
                };
              }
            }

            if (probe.enabled && meta?.isPreviewTx) {
              probe.requests++;
              const isReviewStore =
                storeName === 'user4_recallReviews' || storeName === 'user4_spellingReviews';
              if (isReviewStore && name === 'getAll') {
                probe.reviewGetAllCalls++;
                req.addEventListener('success', () => {
                  if (probe.enabled && Array.isArray(req.result)) {
                    probe.reviewGetAllRows += req.result.length;
                  }
                });
              }
              if (isReviewStore && (name === 'openKeyCursor' || name === 'openCursor')) {
                probe.reviewCursorOpenCount++;
                req.addEventListener('success', () => {
                  if (!probe.enabled) return;
                  if (req.result) {
                    const now = performance.now();
                    probe.reviewKeyCallbacks++;
                    if (probe.firstReviewKeyAt === null) probe.firstReviewKeyAt = now;
                    probe.lastReviewKeyAt = now;
                    if (probe.abortTriggeredAt !== null) {
                      probe.reviewKeysAfterAbort++;
                    }
                    if (
                      probe.mode === 'trigger-on-review' &&
                      !probe.triggerFired &&
                      probe.reviewKeyCallbacks >= probe.triggerThreshold
                    ) {
                      probe.triggerFired = true;
                      if (typeof probe.onTrigger === 'function') {
                        probe.onTrigger({ at: now, kind: 'review-key', keys: probe.reviewKeyCallbacks });
                      }
                    }
                  }
                });
              }
            }
            return req;
          };
        }

        for (const m of origStoreMethods) wrapReqMethod(IDBObjectStore.prototype, m, savedStore[m], false);
        for (const m of origIndexMethods) wrapReqMethod(IDBIndex.prototype, m, savedIndex[m], true);
        void savedCursorContinue;
      });

      const page = await context.newPage();
      const peerPage = await context.newPage();

      // Open initial #/settings?panel=about page to initialize Dexie v4 DB cleanly.
      await page.goto(`${baseUrl}#/settings?panel=about`, { waitUntil: 'domcontentloaded' });
      await page.getByRole('heading', { name: '设置' }).waitFor({ timeout: 15_000 });

      // Seed baseline non-review stores (always reset cleanly) and check if reviews can be reused from profile.
      const expectedFirstId = historyPerTable > 0 ? createWordId(ecdictPool[0]) : null;
      const expectedLastId =
        historyPerTable > 0 ? createWordId(ecdictPool[(historyPerTable - 1) % distinctTarget]) : null;

      const spellingTarget = opts.spellingRowsOverride !== null ? opts.spellingRowsOverride : historyPerTable;
      const baseSeed = await page.evaluate(
        async ({ historyPerTable, spellingTarget, expectedFirstId, expectedLastId }) => {
          const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open('WordFlow');
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          });
          const nonReviewStores = [
            'dictionary', 'dictionaryImports', 'runtimeState4',
            'user4_wordbooks', 'user4_wordbookMembers', 'user4_settings',
            'user4_customWords', 'user4_wordNotes', 'user4_recallCards',
            'user4_spellingCards', 'user4_dailyPlans', 'user4_learningSessions',
            'user4_consolidationSessions', 'user4_consolidationRatings',
          ];
          const reviewStores = ['user4_recallReviews', 'user4_spellingReviews'];
          const allStores = [...nonReviewStores, ...reviewStores];
          const missing = allStores.filter((s) => !db.objectStoreNames.contains(s));
          if (missing.length) {
            const names = Array.from(db.objectStoreNames);
            const v = db.version;
            db.close();
            throw new Error(`DB version=${v}, missing=${missing.join(',')}, existing=${names.join(',')}`);
          }

          // Check whether existing review tables already match exact requested distribution
          let reuseReviews = false;
          if (historyPerTable > 0) {
            const checkTx = db.transaction(reviewStores, 'readonly');
            const [rc, sc, rFirst, rLast] = await Promise.all([
              new Promise((res, rej) => { const r = checkTx.objectStore('user4_recallReviews').count(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }),
              new Promise((res, rej) => { const r = checkTx.objectStore('user4_spellingReviews').count(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }),
              new Promise((res, rej) => { const r = checkTx.objectStore('user4_recallReviews').get('rr-0'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }),
              new Promise((res, rej) => { const r = checkTx.objectStore('user4_recallReviews').get(`rr-${historyPerTable - 1}`); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }),
            ]);
            reuseReviews =
              rc === historyPerTable &&
              sc === spellingTarget &&
              rFirst?.wordId === expectedFirstId &&
              rLast?.wordId === expectedLastId;
          }

          const toClear = reuseReviews ? nonReviewStores : allStores;
          const tx = db.transaction(toClear, 'readwrite');
          for (const s of toClear) tx.objectStore(s).clear();
          const now = Date.now();
          tx.objectStore('runtimeState4').put({ id: 'generation', value: 0 });
          tx.objectStore('dictionaryImports').put({
            id: 'builtin',
            activeVersion: 'small-dict',
            pending: null,
          });
          for (const w of ['apple', 'banana', 'cherry']) {
            tx.objectStore('dictionary').put({
              version: 'small-dict',
              id: `word:v1:${w}`,
              word: w,
              normalizedWord: w,
              phonetic: '',
              translation: `n. ${w}`,
              definition: '',
              partOfSpeech: '',
              inflections: [],
              tags: [],
              collins: 0,
              oxford: false,
            });
          }
          tx.objectStore('user4_wordbooks').put({ id: 'book-a', name: 'A', createdAt: now - 3000 });
          tx.objectStore('user4_wordbooks').put({ id: 'book-b', name: 'B', createdAt: now - 2000 });
          tx.objectStore('user4_wordbooks').put({ id: 'book-c', name: 'C', createdAt: now - 1000 });
          tx.objectStore('user4_wordbookMembers').put({
            wordbookId: 'book-a',
            wordId: 'word:v1:apple',
            position: 1,
          });
          tx.objectStore('user4_settings').put({
            id: 'app',
            activeWordbookId: 'book-a',
            reviewAcrossWordbooks: false,
            defaultDailyTargets: null,
            desiredRetention: 0.9,
            dayBoundaryMinutes: 240,
            pronunciation: 'en-GB',
            theme: 'system',
            backupReminderDays: 7,
            lastBackupAt: null,
          });
          await new Promise((resolve, reject) => {
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
            tx.onabort = () => reject(tx.error || new Error('seed abort'));
          });
          const ver = db.version;
          db.close();
          return { version: ver, reuseReviews };
        },
        { historyPerTable, spellingTarget, expectedFirstId, expectedLastId },
      );

      // Open peerPage on #/settings?panel=about (keeps a second tab connected without triggering wordbook stats reads).
      await peerPage.goto(`${baseUrl}#/settings?panel=about`, { waitUntil: 'domcontentloaded' });
      await peerPage.getByRole('heading', { name: '设置' }).waitFor({ timeout: 15_000 });

      // Navigate page to A's import page and enter recovered-draft mode (upload tiny CSV -> create temp -> delete temp -> return).
      await page.goto(`${baseUrl}#/books/book-a/import`, { waitUntil: 'domcontentloaded' });
      await page.getByRole('button', { name: /选择目标单词本，当前为 A/ }).waitFor({ timeout: 15_000 });
      await page.getByRole('radio', { name: '文件' }).click();
      await page.getByLabel('选择导入文件').setInputFiles({
        name: 'same.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from('Word\nbanana\n', 'utf8'),
      });
      await page.getByText('识别到 1 个单词').waitFor({ timeout: 15_000 });

      // Trigger recovered draft state by creating a temp wordbook, holding 2nd read, deleting temp book, returning to A.
      await page.getByRole('button', { name: /选择目标单词本，当前为 A/ }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('新建单词本', { exact: true }).fill('临时目标');
      await page.evaluate(() => {
        window.__histProbe.delayBookRead = true;
        window.__histProbe.bookReadHoldCount = 0;
        window.__histProbe.createdBookId = null;
      });
      await dialog.getByRole('button', { name: '创建', exact: true }).click();
      await page.waitForFunction(() => Boolean(window.__histProbe.heldBookContinue), { timeout: 15_000 });
      const tempId = await page.evaluate(() => window.__histProbe.createdBookId);

      // Delete temp book in peerPage via native IDB (simulating external deletion).
      await peerPage.evaluate(async (id) => {
        const db = await new Promise((resolve, reject) => {
          const req = indexedDB.open('WordFlow');
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        const tx = db.transaction(['user4_wordbooks'], 'readwrite');
        tx.objectStore('user4_wordbooks').delete(id);
        await new Promise((res, rej) => {
          tx.oncomplete = () => res();
          tx.onerror = () => rej(tx.error);
        });
        db.close();
      }, tempId);

      await page.evaluate(() => window.__histProbe.heldBookContinue());
      await page.getByText('目标词本已不可用').waitFor({ timeout: 15_000 });
      await page.getByRole('button', { name: '返回原目标并保留草稿' }).click();
      await page.getByText(/可新增 1 个单词，目标已有 0 个/).waitFor({ timeout: 15_000 });

      // Now seed the historical recallReviews + spellingReviews in batches if not reused from profile.
      if (historyPerTable > 0 && !baseSeed.reuseReviews) {
        const poolSlice = ecdictPool.slice(0, distinctTarget);
        const batchSize = 2500;
        for (let start = 0; start < historyPerTable; start += batchSize) {
          const t0 = performance.now();
          const end = Math.min(historyPerTable, start + batchSize);
          const chunkWords = [];
          for (let idx = start; idx < end; idx++) {
            chunkWords.push(poolSlice[idx % poolSlice.length]);
          }
          await peerPage.evaluate(
            async ({ words, offset, spellingTarget }) => {
              const db = await new Promise((resolve, reject) => {
                const req = indexedDB.open('WordFlow');
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
              });
              const tx = db.transaction(['user4_recallReviews', 'user4_spellingReviews'], 'readwrite');
              const rStore = tx.objectStore('user4_recallReviews');
              const sStore = tx.objectStore('user4_spellingReviews');
              const baseTs = 1700000000000;
              for (let i = 0; i < words.length; i++) {
                const seq = offset + i;
                const wid = `word:v1:${words[i]}`;
                const ts = baseTs + seq * 1000;
                rStore.put({
                  id: `rr-${seq}`,
                  wordId: wid,
                  sessionId: 'hist-sess-r',
                  studyDate: '2025-01-01',
                  reviewedAt: ts,
                  task: 'review',
                  rating: 'Good',
                });
                if (seq < spellingTarget) {
                  sStore.put({
                    id: `sr-${seq}`,
                    wordId: wid,
                    sessionId: 'hist-sess-s',
                    studyDate: '2025-01-01',
                    reviewedAt: ts + 500,
                    rating: 'Good',
                  });
                }
              }
              await new Promise((res, rej) => {
                tx.oncomplete = () => res();
                tx.onerror = () => rej(tx.error);
                tx.onabort = () => rej(tx.error || new Error('history seed abort'));
              });
              db.close();
            },
            { words: chunkWords, offset: start, spellingTarget },
          );
          console.error(`[seed] ${opts.browser} reviews ${end}/${historyPerTable} recall (${Math.min(end, spellingTarget)}/${spellingTarget} spelling) (${(performance.now() - t0).toFixed(0)}ms)`);
        }
        // Let any post-seed flushing settle before measurement
        await peerPage.waitForTimeout(500);
      } else if (baseSeed.reuseReviews) {
        console.error(`[seed] ${opts.browser} reused ${historyPerTable}x2 reviews from profile`);
      }

      // Helper: snapshot all 16 stores (counts + deterministic JSON digest for small stores)
      async function takeSnapshot() {
        return peerPage.evaluate(async () => {
          const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open('WordFlow');
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          });
          const smallStores = [
            'runtimeState4', 'dictionaryImports', 'dictionary',
            'user4_wordbooks', 'user4_wordbookMembers', 'user4_settings',
            'user4_customWords', 'user4_wordNotes', 'user4_recallCards',
            'user4_spellingCards', 'user4_dailyPlans', 'user4_learningSessions',
            'user4_consolidationSessions', 'user4_consolidationRatings',
          ];
          const bigStores = ['user4_recallReviews', 'user4_spellingReviews'];
          const tx = db.transaction([...smallStores, ...bigStores], 'readonly');
          const out = {};
          await Promise.all([
            ...smallStores.map(
              (s) =>
                new Promise((res, rej) => {
                  const r = tx.objectStore(s).getAll();
                  r.onsuccess = () => { out[s] = JSON.stringify(r.result); res(); };
                  r.onerror = () => rej(r.error);
                }),
            ),
            ...bigStores.map(
              (s) =>
                new Promise((res, rej) => {
                  const r = tx.objectStore(s).count();
                  r.onsuccess = () => { out[s] = r.result; res(); };
                  r.onerror = () => rej(r.error);
                }),
            ),
          ]);
          db.close();
          return out;
        });
      }

      // Helper: execute a real renameWordbook-equivalent readwrite transaction on peerPage
      // (same stores & ops as src/services/wordbooks.ts renameWordbook: runtimeState4 + user4_wordbooks).
      async function runPeerRename(bookId, newName) {
        return peerPage.evaluate(
          async ({ id, name }) => {
            const db = await new Promise((resolve, reject) => {
              const req = indexedDB.open('WordFlow');
              req.onsuccess = () => resolve(req.result);
              req.onerror = () => reject(req.error);
            });
            const start = performance.now();
            let firstGetDone = null;
            const tx = db.transaction(['runtimeState4', 'user4_wordbooks'], 'readwrite');
            const genReq = tx.objectStore('runtimeState4').get('generation');
            const bookReq = tx.objectStore('user4_wordbooks').get(id);
            genReq.onsuccess = () => {
              if (firstGetDone === null) firstGetDone = performance.now();
            };
            bookReq.onsuccess = () => {
              if (firstGetDone === null) firstGetDone = performance.now();
              const existing = bookReq.result;
              if (existing) {
                tx.objectStore('user4_wordbooks').put({ ...existing, name });
              }
            };
            await new Promise((res, rej) => {
              tx.oncomplete = () => res();
              tx.onerror = () => rej(tx.error);
              tx.onabort = () => rej(tx.error || new Error('rename abort'));
            });
            const end = performance.now();
            db.close();
            return {
              totalMs: +(end - start).toFixed(1),
              waitMs: firstGetDone !== null ? +(firstGetDone - start).toFixed(1) : null,
              execMs: firstGetDone !== null ? +(end - firstGetDone).toFixed(1) : null,
            };
          },
          { id: bookId, name: newName },
        );
      }

      // Expose trigger bridge from page -> Node so peerPage starts rename immediately on 1st review key (or preview tx).
      let currentTriggerResolve = null;
      await page.exposeFunction('__notifyBenchmarkTrigger', (info) => {
        if (currentTriggerResolve) {
          const fn = currentTriggerResolve;
          currentTriggerResolve = null;
          fn(info);
        }
      });
      await page.evaluate(() => {
        window.__histProbe.onTrigger = (info) => {
          void window.__notifyBenchmarkTrigger(info);
        };
      });

      console.error('[step] taking baseline snapshot...');
      const baselineSnap = await takeSnapshot();
      console.error('[step] baseline snapshot done');
      const activePoolSlice = ecdictPool.slice(0, Math.max(1, distinctTarget));

      for (const workload of opts.workloads) {
        const idleRuns = [];
        const concurrentRuns = [];
        const cancelRuns = [];

        // 1. Concurrent (uncancelled) runs + idle control before each
        for (let r = 0; r < opts.runs; r++) {
          console.error(`[step] [${workload}] run ${r + 1}: clearing file & running idle rename...`);
          const clearBtn = page.getByRole('button', { name: '清除文件' });
          if (await clearBtn.isVisible().catch(() => false)) {
            await clearBtn.click();
            await page.getByText(/可新增 \d+ 个单词/).waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {});
          }
          const idle = await runPeerRename('book-b', 'B');
          idleRuns.push(idle);

          const triggerMode = historyPerTable > 0 ? 'trigger-on-review' : 'trigger-on-preview-tx';
          await page.evaluate((m) => window.__histProbe.reset(m, 1), triggerMode);

          // Start rAF frame-gap monitor
          await page.evaluate(() => {
            window.__rafRunning = true;
            window.__rafMaxGap = 0;
            let last = performance.now();
            const tick = (now) => {
              const gap = now - last;
              if (gap > window.__rafMaxGap) window.__rafMaxGap = gap;
              last = now;
              if (window.__rafRunning) requestAnimationFrame(tick);
            };
            requestAnimationFrame(tick);
          });

          const triggerPromise = new Promise((resolveTrigger, rejectTrigger) => {
            const timer = setTimeout(() => rejectTrigger(new Error(`Timed out waiting for ${triggerMode}`)), 30_000);
            currentTriggerResolve = (info) => {
              clearTimeout(timer);
              resolveTrigger(info);
            };
          });

          const csvText = buildWorkloadCsv(workload, opts.inputCount, r, activePoolSlice);
          const uiStart = performance.now();
          const setFilesPromise = page.getByLabel('选择导入文件').setInputFiles({
            name: `${workload}-${r}.csv`,
            mimeType: 'text/csv',
            buffer: Buffer.from(csvText, 'utf8'),
          });

          const trig = await triggerPromise;
          console.error(`[step] [${workload}] run ${r + 1}: triggered (${JSON.stringify(trig)}), starting peer rename...`);
          const writePromise = runPeerRename('book-b', 'B');

          let writeRes;
          let uiTotalMs;
          let summaryText;
          try {
            await setFilesPromise;
            const summaryLoc = page.getByText(/可新增 \d+ 个单词，目标已有 \d+ 个/);
            await summaryLoc.waitFor({ timeout: opts.timeoutMs });
            uiTotalMs = +(performance.now() - uiStart).toFixed(1);
            summaryText = (await summaryLoc.textContent())?.trim() ?? '';
            writeRes = await writePromise;
          } catch (err) {
            const diag = await page.evaluate(() => ({
              p: {
                requests: window.__histProbe.requests,
                reviewCursorOpenCount: window.__histProbe.reviewCursorOpenCount,
                reviewKeyCallbacks: window.__histProbe.reviewKeyCallbacks,
                reviewGetAllCalls: window.__histProbe.reviewGetAllCalls,
                reviewGetAllRows: window.__histProbe.reviewGetAllRows,
                previewTxStartAt: window.__histProbe.previewTxStartAt,
                previewTxEndAt: window.__histProbe.previewTxEndAt,
                unhandled: window.__histProbe.unhandled,
              },
              text: document.body.innerText.slice(0, 600),
            })).catch((e) => ({ evalErr: e.message }));
            console.error(`[step] [${workload}] run ${r + 1}: caught error:`, err.message, 'diag=', JSON.stringify(diag));
            await Promise.race([writePromise.catch(() => {}), new Promise((res) => setTimeout(res, 2000))]);
            throw err;
          }

          const metrics = await page.evaluate(() => {
            window.__rafRunning = false;
            const p = window.__histProbe;
            p.enabled = false;
            return {
              previewTxMs:
                p.previewTxStartAt !== null && p.previewTxEndAt !== null
                  ? +(p.previewTxEndAt - p.previewTxStartAt).toFixed(1)
                  : null,
              txCount: p.txCount,
              previewTxCount: p.previewTxCount,
              requests: p.requests,
              reviewCursorOpenCount: p.reviewCursorOpenCount,
              reviewKeyCallbacks: p.reviewKeyCallbacks,
              reviewGetAllCalls: p.reviewGetAllCalls,
              reviewGetAllRows: p.reviewGetAllRows,
              maxFrameGapMs: +window.__rafMaxGap.toFixed(1),
              unhandled: [...p.unhandled],
            };
          });

          const afterSnap = await takeSnapshot();
          const diffs = Object.keys(baselineSnap).filter((k) => baselineSnap[k] !== afterSnap[k]);
          concurrentRuns.push({
            run: r + 1,
            idleMs: idle.totalMs,
            uiTotalMs,
            summaryText,
            writeTotalMs: writeRes.totalMs,
            writeWaitMs: writeRes.waitMs,
            writeExecMs: writeRes.execMs,
            ...metrics,
            snapshotDiffs: diffs,
          });
        }

        // 2. Cancel runs (when historyPerTable > 0 and --cancel enabled, only on first workload or explicit cancel)
        if (opts.cancel && historyPerTable > 0 && workload === opts.workloads[0]) {
          for (let r = 0; r < opts.runs; r++) {
            const clearBtn = page.getByRole('button', { name: '清除文件' });
            if (await clearBtn.isVisible().catch(() => false)) {
              await clearBtn.click();
              await page.getByText(/可新增 \d+ 个单词/).waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {});
            }
            const idle = await runPeerRename('book-b', 'B');
            await page.evaluate((th) => window.__histProbe.reset('trigger-on-review', th), opts.cancelAt);

            const triggerPromise = new Promise((resolveTrigger, rejectTrigger) => {
              const timer = setTimeout(() => rejectTrigger(new Error('Timed out waiting for trigger-on-review')), 30_000);
              currentTriggerResolve = (info) => {
                clearTimeout(timer);
                resolveTrigger(info);
              };
            });

            const csvText = buildWorkloadCsv(workload, opts.inputCount, 100 + r, activePoolSlice);
            const firstUpload = page.getByLabel('选择导入文件').setInputFiles({
              name: `cancel-${workload}-${r}.csv`,
              mimeType: 'text/csv',
              buffer: Buffer.from(csvText, 'utf8'),
            });

            const triggerInfo = await triggerPromise;

            const replaceStart = performance.now();
            const replacePromise = page.getByLabel('选择导入文件').setInputFiles({
              name: `apple-only-${r}.csv`,
              mimeType: 'text/csv',
              buffer: Buffer.from('Word\napple\n', 'utf8'),
            });
            const writePromise = runPeerRename('book-b', 'B');

            let newPreviewDoneMs;
            let writeRes;
            try {
              await firstUpload;
              await replacePromise;
              await page.getByText('可新增 0 个单词，目标已有 1 个').waitFor({ timeout: opts.timeoutMs });
              newPreviewDoneMs = +(performance.now() - replaceStart).toFixed(1);
              writeRes = await writePromise;
            } catch (err) {
              await writePromise.catch(() => {});
              throw err;
            }

            const metrics = await page.evaluate(() => {
              const p = window.__histProbe;
              p.enabled = false;
              return {
                oldTxMs:
                  p.previewTxStartAt !== null && p.previewTxEndAt !== null
                    ? +(p.previewTxEndAt - p.previewTxStartAt).toFixed(1)
                    : null,
                cancelToTxEndMs:
                  p.abortTriggeredAt !== null && p.previewTxEndAt !== null
                    ? +(p.previewTxEndAt - p.abortTriggeredAt).toFixed(1)
                    : null,
                oldTxAborted: p.previewTxAborted,
                requests: p.requests,
                reviewCursorOpenCount: p.reviewCursorOpenCount,
                reviewKeyCallbacks: p.reviewKeyCallbacks,
                reviewGetAllCalls: p.reviewGetAllCalls,
                reviewKeysBeforeAbort: p.reviewKeysBeforeAbort,
                reviewKeysAfterAbort: p.reviewKeysAfterAbort,
                unhandled: [...p.unhandled],
              };
            });

            const afterSnap = await takeSnapshot();
            const diffs = Object.keys(baselineSnap).filter((k) => baselineSnap[k] !== afterSnap[k]);
            cancelRuns.push({
              run: r + 1,
              cancelAt: opts.cancelAt,
              triggerKind: triggerInfo?.kind ?? 'unknown',
              idleMs: idle.totalMs,
              writeTotalMs: writeRes.totalMs,
              writeWaitMs: writeRes.waitMs,
              writeExecMs: writeRes.execMs,
              newPreviewDoneMs,
              ...metrics,
              snapshotDiffs: diffs,
            });
          }
        }

        const summary = {
          browser: opts.browser,
          workload,
          dbVersion: baseSeed.version,
          recallRows: historyPerTable,
          spellingRows: spellingTarget,
          totalHistoryRows: historyPerTable + spellingTarget,
          distinctHistoryWordIds: distinctTarget,
          inputCount: opts.inputCount,
          idleMedianMs: median(idleRuns.map((x) => x.totalMs)),
          previewUiMedianMs: median(concurrentRuns.map((x) => x.uiTotalMs)),
          concurrentWriteMedianMs: median(concurrentRuns.map((x) => x.writeTotalMs)),
          concurrentRuns,
          cancelWriteMedianMs: cancelRuns.length ? median(cancelRuns.map((x) => x.writeTotalMs)) : null,
          cancelRuns,
        };
        allSummaries.push(summary);
        console.log(JSON.stringify(summary, null, 2));
      }
    } finally {
      await context.close();
      if (browser) await browser.close();
    }
  }
} finally {
  server.close();
}
