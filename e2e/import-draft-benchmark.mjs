// Production PWA benchmark for PERF-1 (import draft membership check).
// Run after `npm run build`, e.g.:
//   node e2e/import-draft-benchmark.mjs --browser chromium --scales 100,1000,5000,10000 --runs 3
//   node e2e/import-draft-benchmark.mjs --browser webkit --scales 100,1000,5000,10000 --runs 3
import { chromium, webkit } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { preview } from 'vite';

function parseArgs(argv) {
  const opts = {
    browser: 'chromium',
    kind: 'mixed',
    scales: [100, 1000, 5000, 10000],
    runs: 3,
    timeoutMs: 90_000,
    port: 4391,
    profile: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--browser') opts.browser = argv[++i];
    else if (arg === '--kind') opts.kind = argv[++i];
    else if (arg === '--scales') opts.scales = argv[++i].split(',').map((s) => Number(s.trim()));
    else if (arg === '--runs') opts.runs = Number(argv[++i]);
    else if (arg === '--timeout') opts.timeoutMs = Number(argv[++i]);
    else if (arg === '--port') opts.port = Number(argv[++i]);
    else if (arg === '--profile') opts.profile = argv[++i];
  }
  return opts;
}

function normalizeWordForMatch(word) {
  return word.trim().normalize('NFC').toLowerCase().normalize('NFC');
}

function createWordId(word) {
  return `word:v1:${word.trim().normalize('NFC')}`;
}

function loadRealDictEntries(limit) {
  const dictDir = join(process.cwd(), 'public', 'dict');
  const manifest = JSON.parse(readFileSync(join(dictDir, 'manifest.json'), 'utf8'));
  const out = [];
  const seenNorm = new Set();
  for (const shard of manifest.shards) {
    const rows = JSON.parse(readFileSync(join(dictDir, shard.path), 'utf8'));
    for (const row of rows) {
      const norm = normalizeWordForMatch(row.word);
      if (!norm || seenNorm.has(norm)) continue;
      seenNorm.add(norm);
      out.push(row);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

function buildDataset(dictEntries, customWordsList, kind, size) {
  if (kind === 'exact') {
    return dictEntries.slice(0, size).map((e) => e.word);
  }
  const list = [];
  const exactCount = Math.floor(size * 0.6);
  const dupCount = Math.floor(size * 0.2);
  const customCount = Math.floor(size * 0.08);
  const unmatchedCount = Math.floor(size * 0.08);
  const ambCount = size - exactCount - dupCount - customCount - unmatchedCount;

  for (let i = 0; i < exactCount; i++) {
    const idx = i % 2 === 0 ? (i / 2) % 2500 : 2500 + (i - 1) / 2;
    list.push(dictEntries[idx].word);
  }
  for (let i = 0; i < dupCount; i++) {
    list.push(list[i % exactCount]);
  }
  for (let i = 0; i < customCount; i++) {
    list.push(customWordsList[i % customWordsList.length]);
  }
  for (let i = 0; i < unmatchedCount; i++) {
    list.push(`novelunmatched_${i}`);
  }
  const ambInputs = ['Us', 'Abc', 'Ram', 'Led'];
  for (let i = 0; i < ambCount; i++) {
    list.push(ambInputs[i % ambInputs.length]);
  }
  return list;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

const opts = parseArgs(process.argv.slice(2));
const dictEntries = loadRealDictEntries(10_500);
const customWordsList = Array.from({ length: 200 }, (_, i) => `mycustomword${i}`);
const version = 'bench-ecdict';

const server = await preview({ preview: { host: '127.0.0.1', port: opts.port, strictPort: true } });
const browserType = opts.browser === 'webkit' ? webkit : chromium;
let browser = null;
let context;
if (opts.profile) {
  context = await browserType.launchPersistentContext(opts.profile, {
    viewport: { width: 1280, height: 800 },
    locale: 'zh-CN',
  });
} else {
  browser = await browserType.launch();
  context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    locale: 'zh-CN',
  });
}

try {
  const baseUrl = server.resolvedUrls.local[0];
  await context.addInitScript(() => {
    const origTx = IDBDatabase.prototype.transaction;
    window.__wfBenchTxHook = null;
    IDBDatabase.prototype.transaction = function (stores, mode, options) {
      if (typeof window.__wfBenchTxHook === 'function') {
        window.__wfBenchTxHook(mode || 'readonly');
      }
      return origTx.call(this, stores, mode, options);
    };
  });
  // Block only manifest.json so app auto-import doesn't race with our deterministic 12k ECDICT seed,
  // while the page can fetch real shard JSONs directly over HTTP without Playwright IPC bloat.
  await context.route('**/dict/manifest.json', (route) => route.abort());
  const page = await context.newPage();
  page.on('console', (m) => { if (m.text().startsWith('[seed]')) console.error(m.text()); });
  page.on('pageerror', (e) => console.error('[pageerror]', e.message));
  page.setDefaultTimeout(30_000);

  console.error(`[bench] opening ${baseUrl}#/settings?panel=about on ${opts.browser}`);
  await page.goto(baseUrl + '#/settings?panel=about');
  await page.evaluate(async () => {
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      for (const reg of regs) await reg.unregister();
    }
    if ('caches' in window) {
      for (const key of await caches.keys()) await caches.delete(key);
    }
  });
  await page.reload();
  await page.getByRole('heading', { name: '设置', exact: true }).waitFor();
  console.error(`[bench] settings heading visible, seeding...`);

  const shardPaths = JSON.parse(readFileSync(join(process.cwd(), 'public', 'dict', 'manifest.json'), 'utf8'))
    .shards.slice(0, 3)
    .map((s) => `dict/${s.path}`);
  const targetBookId = 'bench-target-book';
  const sharedBook1Id = 'bench-shared-book-1';
  const sharedBook2Id = 'bench-shared-book-2';

  const seededCount = await page.evaluate(
    async ({ version, shardPaths, customWordsList, targetBookId, sharedBook1Id, sharedBook2Id }) => {
      const openDb = () =>
        new Promise((resolve, reject) => {
          const req = indexedDB.open('WordFlow');
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
      const db = await openDb();
      // Skip seeding if persistent benchmark profile already contains the exact dataset
      const alreadySeeded = await new Promise((resolve, reject) => {
        const tx = db.transaction(['dictionary', 'user4_wordbooks', 'user4_wordbookMembers'], 'readonly');
        const cDict = tx.objectStore('dictionary').count();
        const cBook = tx.objectStore('user4_wordbooks').get(targetBookId);
        const cMem = tx.objectStore('user4_wordbookMembers').count();
        tx.oncomplete = () => resolve(cDict.result >= 10500 && Boolean(cBook.result) && cMem.result === 7550 ? cDict.result : 0);
        tx.onerror = () => reject(tx.error);
      });
      if (alreadySeeded) {
        db.close();
        console.log(`[seed] reused existing profile dict=${alreadySeeded} members=7550`);
        return alreadySeeded;
      }

      const normalize = (w) => w.trim().normalize('NFC').toLowerCase().normalize('NFC');
      const makeId = (w) => `word:v1:${w.trim().normalize('NFC')}`;
      const dictPayload = [];
      const seenNorm = new Set();
      for (const path of shardPaths) {
        const rows = await (await fetch(path)).json();
        for (const row of rows) {
          const norm = normalize(row.word);
          if (!norm || seenNorm.has(norm)) continue;
          seenNorm.add(norm);
          dictPayload.push({
            version,
            id: makeId(row.word),
            normalizedWord: norm,
            ...row,
          });
          if (dictPayload.length >= 10_500) break;
        }
        if (dictPayload.length >= 10_500) break;
      }
      const existingDictIds = new Set(dictPayload.map((r) => r.id));
      for (const [upper, lower] of [
        ['US', 'us'],
        ['ABC', 'abc'],
        ['RAM', 'ram'],
        ['LED', 'led'],
      ]) {
        for (const w of [upper, lower]) {
          const id = makeId(w);
          if (!existingDictIds.has(id)) {
            existingDictIds.add(id);
            dictPayload.push({
              version,
              id,
              normalizedWord: normalize(w),
              word: w,
              phonetic: '',
              translation: `def ${w}`,
              definition: '',
              partOfSpeech: '',
              inflections: [],
              tags: [],
              collins: 0,
              oxford: false,
            });
          }
        }
      }

      const txPut = (storeNames, fn) =>
        new Promise((resolve, reject) => {
          const tx = db.transaction(storeNames, 'readwrite');
          fn(tx);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error);
        });

      await txPut(['dictionaryImports'], (tx) => {
        tx.objectStore('dictionaryImports').put({ id: 'builtin', activeVersion: version, pending: null });
      });
      for (let i = 0; i < dictPayload.length; i += 2000) {
        const t0 = performance.now();
        const chunk = dictPayload.slice(i, i + 2000);
        await txPut(['dictionary'], (tx) => {
          const store = tx.objectStore('dictionary');
          for (const row of chunk) store.put(row);
        });
        console.log(`[seed] dict ${i + chunk.length}/${dictPayload.length} in ${(performance.now() - t0).toFixed(0)}ms`);
      }
      await txPut(['user4_customWords', 'user4_wordbooks', 'user4_settings', 'runtimeState4'], (tx) => {
        const cw = tx.objectStore('user4_customWords');
        for (const w of customWordsList) {
          cw.put({ id: `word:v1:${w}`, word: w, normalizedWord: w.toLowerCase(), translation: `自定义 ${w}` });
        }
        const wb = tx.objectStore('user4_wordbooks');
        wb.put({ id: targetBookId, name: '基准目标词本', createdAt: 1000 });
        wb.put({ id: sharedBook1Id, name: '共享词本甲', createdAt: 2000 });
        wb.put({ id: sharedBook2Id, name: '共享词本乙', createdAt: 3000 });
        const settings = tx.objectStore('user4_settings');
        settings.put({
          id: 'app',
          activeWordbookId: targetBookId,
          reviewAcrossWordbooks: false,
          defaultDailyTargets: null,
          desiredRetention: 0.9,
          dayBoundaryMinutes: 240,
          pronunciation: 'en-GB',
          theme: 'system',
          backupReminderDays: 7,
          lastBackupAt: null,
        });
        tx.objectStore('runtimeState4').put({ id: 'generation', value: 0 });
      });
      // Seed members in chunks (2,550 target + 2,500 shared1 + 2,500 shared2 = 7,550 members)
      const targetMembers = [
        ...dictPayload.slice(0, 2500).map((e, idx) => ({ wordbookId: targetBookId, wordId: e.id, position: idx })),
        ...customWordsList.slice(0, 50).map((w, idx) => ({
          wordbookId: targetBookId,
          wordId: `word:v1:${w}`,
          position: 2500 + idx,
        })),
      ];
      const shared1Members = dictPayload.slice(0, 2500).map((e, idx) => ({
        wordbookId: sharedBook1Id,
        wordId: e.id,
        position: idx,
      }));
      const shared2Members = dictPayload.slice(2500, 5000).map((e, idx) => ({
        wordbookId: sharedBook2Id,
        wordId: e.id,
        position: idx,
      }));
      const allMembers = [...targetMembers, ...shared1Members, ...shared2Members];
      for (let i = 0; i < allMembers.length; i += 2500) {
        const t0 = performance.now();
        const chunk = allMembers.slice(i, i + 2500);
        await txPut(['user4_wordbookMembers'], (tx) => {
          const store = tx.objectStore('user4_wordbookMembers');
          for (const row of chunk) store.put(row);
        });
        console.log(`[seed] members ${i + chunk.length}/${allMembers.length} in ${(performance.now() - t0).toFixed(0)}ms`);
      }
      db.close();
      return dictPayload.length;
    },
    { version, shardPaths, customWordsList, targetBookId, sharedBook1Id, sharedBook2Id },
  );
  console.log(`SEEDED [${opts.browser}] dict=${seededCount} members=7550`);

  // Install persistent IDB metrics instrumentation on the page
  async function readDbCounts(p) {
    return p.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('WordFlow');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const stores = [
        'user4_customWords', 'user4_wordNotes', 'user4_wordbooks', 'user4_wordbookMembers',
        'user4_recallCards', 'user4_recallReviews', 'user4_spellingCards', 'user4_spellingReviews',
        'user4_dailyPlans', 'user4_learningSessions', 'user4_settings',
        'user4_consolidationSessions', 'user4_consolidationRatings',
        'dictionary', 'dictionaryImports', 'runtimeState4',
      ];
      const tx = db.transaction(stores, 'readonly');
      const reqs = stores.map((name) => [name, tx.objectStore(name).count()]);
      const genReq = tx.objectStore('runtimeState4').get('generation');
      await new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
      return {
        counts: Object.fromEntries(reqs.map(([name, req]) => [name, req.result])),
        generation: genReq.result?.value ?? null,
      };
    });
  }

  for (const size of opts.scales) {
    const words = buildDataset(dictEntries, customWordsList, opts.kind, size);
    const csvBuffer = Buffer.from('Word\n' + words.join('\n'), 'utf8');
    const times = [];
    let lastMetrics = null;
    let timedOut = false;

    for (let run = 0; run < opts.runs; run++) {
      // Fresh page per run to avoid accumulated memory or cached instrumentation
      const runPage = await context.newPage();
      runPage.setDefaultTimeout(30_000);
      await runPage.goto(baseUrl + `#/books/${targetBookId}/import`);
      await runPage.getByRole('button', { name: /选择目标单词本，当前为 基准目标词本/ }).waitFor();

      await runPage.getByRole('radio', { name: '文件' }).click();
      await runPage.getByLabel('选择导入文件').setInputFiles({
        name: `bench-${opts.kind}-${size}.csv`,
        mimeType: 'text/csv',
        buffer: csvBuffer,
      });
      await runPage.getByText(new RegExp(`共 ${size.toLocaleString('en-US')} 行数据|共 ${size} 行数据`)).waitFor({ timeout: 30_000 });

      // Trigger real draft recovery path via temporary wordbook deletion
      await runPage.getByRole('button', { name: /选择目标单词本，当前为 基准目标词本/ }).click();
      const dialog = runPage.getByRole('dialog');
      await dialog.getByLabel('新建单词本', { exact: true }).fill(`临时基准本_${size}_${run}`);

      const gate = await runPage.evaluateHandle(() => {
        const origAdd = IDBObjectStore.prototype.add;
        const origGet = IDBObjectStore.prototype.get;
        const state = { creates: 0, reads: 0, held: false, release: () => {}, origAdd, origGet };
        IDBObjectStore.prototype.add = function (value, key) {
          if (this.name === 'user4_wordbooks') state.creates++;
          return origAdd.call(this, value, key);
        };
        IDBObjectStore.prototype.get = function (key) {
          if (
            state.creates &&
            this.name === 'runtimeState4' &&
            key === 'generation' &&
            this.transaction.mode === 'readonly' &&
            this.transaction.objectStoreNames.length === 1
          ) {
            state.reads++;
            if (state.reads === 2) {
              const req = origGet.call(this, key);
              Object.defineProperty(req, 'onsuccess', {
                set(handler) {
                  req.addEventListener(
                    'success',
                    (event) => {
                      state.held = true;
                      state.release = () => handler.call(req, event);
                    },
                    { once: true },
                  );
                },
              });
              return req;
            }
          }
          return origGet.call(this, key);
        };
        return state;
      });

      await dialog.getByRole('button', { name: '创建', exact: true }).click();
      // Poll until held
      const pollStart = Date.now();
      while (!(await gate.evaluate((s) => s.held))) {
        if (Date.now() - pollStart > 25_000) {
          const st = await gate.evaluate((s) => ({ creates: s.creates, reads: s.reads, held: s.held }));
          throw new Error('Timed out waiting for gen read hold: ' + JSON.stringify(st));
        }
        await runPage.waitForTimeout(20);
      }

      // Delete the newly created temp wordbook directly via peer page IDB (keeping exact clean state)
      await runPage.evaluate(async (tempName) => {
        const db = await new Promise((resolve, reject) => {
          const req = indexedDB.open('WordFlow');
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        const tx = db.transaction(['user4_wordbooks'], 'readwrite');
        const store = tx.objectStore('user4_wordbooks');
        const all = await new Promise((resolve, reject) => {
          const r = store.getAll();
          r.onsuccess = () => resolve(r.result);
          r.onerror = () => reject(r.error);
        });
        for (const b of all) {
          if (b.name === tempName) store.delete(b.id);
        }
        await new Promise((resolve, reject) => {
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
        db.close();
      }, `临时基准本_${size}_${run}`);

      // Restore prototype before releasing
      await gate.evaluate((s) => {
        IDBObjectStore.prototype.add = s.origAdd;
        IDBObjectStore.prototype.get = s.origGet;
        s.release();
      });

      await runPage.getByText('目标词本已不可用').waitFor({ timeout: 15_000 });
      const beforeDb = await readDbCounts(runPage);

      // Install clean IDB metrics spy for the actual draft member check!
      const spy = await runPage.evaluateHandle(() => {
        const metrics = {
          readonlyTx: 0,
          readwriteTx: 0,
          storeRequests: 0,
          indexRequests: 0,
          byStore: {},
          maxFrameGapMs: 0,
          measuring: true,
        };
        let lastFrame = performance.now();
        function tick() {
          const now = performance.now();
          const gap = now - lastFrame;
          if (gap > metrics.maxFrameGapMs) metrics.maxFrameGapMs = gap;
          lastFrame = now;
          if (metrics.measuring) requestAnimationFrame(tick);
        }
        requestAnimationFrame(tick);

        window.__wfBenchTxHook = (mode) => {
          if (mode === 'readwrite') metrics.readwriteTx++;
          else metrics.readonlyTx++;
        };
        const origStoreGet = IDBObjectStore.prototype.get;
        const origStoreGetKey = IDBObjectStore.prototype.getKey;
        const origStoreGetAll = IDBObjectStore.prototype.getAll;
        const origStoreGetAllKeys = IDBObjectStore.prototype.getAllKeys;
        const origStoreOpenCursor = IDBObjectStore.prototype.openCursor;
        const origStoreOpenKeyCursor = IDBObjectStore.prototype.openKeyCursor;
        const origIdxGet = IDBIndex.prototype.get;
        const origIdxGetKey = IDBIndex.prototype.getKey;
        const origIdxGetAll = IDBIndex.prototype.getAll;
        const origIdxGetAllKeys = IDBIndex.prototype.getAllKeys;
        const origIdxOpenCursor = IDBIndex.prototype.openCursor;
        const origIdxOpenKeyCursor = IDBIndex.prototype.openKeyCursor;

        function bumpStore(name) {
          metrics.storeRequests++;
          metrics.byStore[name] = (metrics.byStore[name] || 0) + 1;
        }
        function bumpIndex(storeName, idxName) {
          metrics.indexRequests++;
          const key = `${storeName}.${idxName}`;
          metrics.byStore[key] = (metrics.byStore[key] || 0) + 1;
        }

        IDBObjectStore.prototype.get = function (...a) { bumpStore(this.name); return origStoreGet.apply(this, a); };
        IDBObjectStore.prototype.getKey = function (...a) { bumpStore(this.name); return origStoreGetKey.apply(this, a); };
        IDBObjectStore.prototype.getAll = function (...a) { bumpStore(this.name); return origStoreGetAll.apply(this, a); };
        IDBObjectStore.prototype.getAllKeys = function (...a) { bumpStore(this.name); return origStoreGetAllKeys.apply(this, a); };
        IDBObjectStore.prototype.openCursor = function (...a) { bumpStore(this.name); return origStoreOpenCursor.apply(this, a); };
        IDBObjectStore.prototype.openKeyCursor = function (...a) { bumpStore(this.name); return origStoreOpenKeyCursor.apply(this, a); };
        IDBIndex.prototype.get = function (...a) { bumpIndex(this.objectStore.name, this.name); return origIdxGet.apply(this, a); };
        IDBIndex.prototype.getKey = function (...a) { bumpIndex(this.objectStore.name, this.name); return origIdxGetKey.apply(this, a); };
        IDBIndex.prototype.getAll = function (...a) { bumpIndex(this.objectStore.name, this.name); return origIdxGetAll.apply(this, a); };
        IDBIndex.prototype.getAllKeys = function (...a) { bumpIndex(this.objectStore.name, this.name); return origIdxGetAllKeys.apply(this, a); };
        IDBIndex.prototype.openCursor = function (...a) { bumpIndex(this.objectStore.name, this.name); return origIdxOpenCursor.apply(this, a); };
        IDBIndex.prototype.openKeyCursor = function (...a) { bumpIndex(this.objectStore.name, this.name); return origIdxOpenKeyCursor.apply(this, a); };

        return {
          stop() {
            metrics.measuring = false;
            window.__wfBenchTxHook = null;
            IDBObjectStore.prototype.get = origStoreGet;
            IDBObjectStore.prototype.getKey = origStoreGetKey;
            IDBObjectStore.prototype.getAll = origStoreGetAll;
            IDBObjectStore.prototype.getAllKeys = origStoreGetAllKeys;
            IDBObjectStore.prototype.openCursor = origStoreOpenCursor;
            IDBObjectStore.prototype.openKeyCursor = origStoreOpenKeyCursor;
            IDBIndex.prototype.get = origIdxGet;
            IDBIndex.prototype.getKey = origIdxGetKey;
            IDBIndex.prototype.getAll = origIdxGetAll;
            IDBIndex.prototype.getAllKeys = origIdxGetAllKeys;
            IDBIndex.prototype.openCursor = origIdxOpenCursor;
            IDBIndex.prototype.openKeyCursor = origIdxOpenKeyCursor;
            return { ...metrics, maxFrameGapMs: Number(metrics.maxFrameGapMs.toFixed(1)) };
          },
        };
      });

      const startMs = performance.now();
      await runPage.getByRole('button', { name: '返回原目标并保留草稿' }).click();
      let summaryText = null;
      let elapsedMs = null;
      try {
        const status = runPage.getByText(/可新增 \d+ 个单词，目标已有 \d+ 个/);
        await status.waitFor({ timeout: opts.timeoutMs });
        elapsedMs = Number((performance.now() - startMs).toFixed(1));
        summaryText = await status.innerText();
      } catch {
        elapsedMs = Number((performance.now() - startMs).toFixed(1));
        timedOut = true;
      }

      const idbMetrics = await spy.evaluate((s) => s.stop());
      await runPage.close();
      const afterDb = await readDbCounts(page);
      const zeroWrites = JSON.stringify(beforeDb) === JSON.stringify(afterDb);

      if (timedOut) {
        console.log(
          `BENCH [${opts.browser}][${opts.kind}][${size}] TIMEOUT after ${elapsedMs}ms:`,
          JSON.stringify({ idbMetrics, zeroWrites }),
        );
        break;
      }
      times.push(elapsedMs);
      lastMetrics = { summaryText, idbMetrics, zeroWrites };
    }

    if (!timedOut && times.length > 0) {
      console.log(
        `BENCH [${opts.browser}][${opts.kind}][${size}]:`,
        JSON.stringify({
          runs: times,
          medianMs: median(times),
          rangeMs: [Math.min(...times), Math.max(...times)],
          ...lastMetrics,
        }),
      );
    }
  }
} finally {
  if (browser) await browser.close();
  else await context.close();
  server.httpServer.closeAllConnections?.();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
