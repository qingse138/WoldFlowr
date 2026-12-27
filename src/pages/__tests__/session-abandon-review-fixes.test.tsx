// @vitest-environment jsdom
import { StrictMode, useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AbandonSessionSheet,
  type AbandonSessionTarget,
} from '../../components/AbandonSessionSheet';
import { ToastProvider } from '../../components/Toast';
import { UnfinishedSessionsSheet } from '../../components/UnfinishedSessionsSheet';
import { userStore, userTableNames } from '../../db/database';
import { db } from '../../db/instance';
import { DataGenerationProvider } from '../../hooks/useDataGeneration';
import { DictionaryProvider } from '../../hooks/useDictionaryStatus';
import { SettingsProvider } from '../../hooks/useSettings';
import { WordbooksProvider } from '../../hooks/useWordbooks';
import { hasAppWrites, trackAppWrite } from '../../lib/app-writes';
import { studyDateAt } from '../../lib/study-day';
import { createWordId } from '../../lib/word-identity';
import { exportBackup, prepareRestore, restoreBackup, validateBackup } from '../../services/backup';
import * as consolidationSessionsService from '../../services/consolidation-sessions';
import {
  startConsolidationSession,
} from '../../services/consolidation-sessions';
import { DataGenerationError, readDataGeneration } from '../../services/data-generation';
import { initializeDictionary } from '../../services/dictionary-init';
import { saveCustomWord } from '../../services/dictionary';
import { rateRecall, startSelectedRecallSession } from '../../services/recall-sessions';
import * as sessionAbandonService from '../../services/session-abandon';
import {
  abandonConsolidationSession,
  abandonSpellingSession,
  previewAbandonSession,
} from '../../services/session-abandon';
import * as spellingSessionsService from '../../services/spelling-sessions';
import {
  createSpellingRequestId,
  startSpellingSession,
} from '../../services/spelling-sessions';
import { importWords } from '../../services/word-import';
import * as wordbooksService from '../../services/wordbooks';
import {
  createWordbook,
  removeWordbookWords,
} from '../../services/wordbooks';
import { ConsolidationPage } from '../ConsolidationPage';
import { ConsolidationRoundPage } from '../ConsolidationRoundPage';
import { SpellingPage } from '../SpellingPage';
import { SpellingRoundPage } from '../SpellingRoundPage';

// DictionaryProvider captures initializeDictionary at module load, before a per-test spy can attach.
// Keep the real initializer and record its promises so unmount cannot leak work into the next case.
vi.mock('../../services/dictionary-init', async importOriginal => {
  const actual = await importOriginal<typeof import('../../services/dictionary-init')>();
  return { ...actual, initializeDictionary: vi.fn(actual.initializeDictionary) };
});

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderApp(initialEntry: string) {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <ToastProvider>
        <DictionaryProvider>
          <DataGenerationProvider restored={false}>
            <SettingsProvider>
              <WordbooksProvider>
                <Routes>
                  <Route path="/spelling" element={<SpellingPage />} />
                  <Route path="/spelling/:sessionId" element={<SpellingRoundPage />} />
                  <Route path="/consolidation" element={<ConsolidationPage />} />
                  <Route path="/consolidation/:sessionId" element={<ConsolidationRoundPage />} />
                </Routes>
              </WordbooksProvider>
            </SettingsProvider>
          </DataGenerationProvider>
        </DictionaryProvider>
      </ToastProvider>
    </MemoryRouter>,
  );
}

async function resetDb() {
  await db.open();
  await db.transaction(
    'rw',
    [...userTableNames.map(name => db.table(userStore(name))), db.runtimeState],
    async () => {
      for (const name of userTableNames) {
        await db.table(userStore(name)).clear();
      }
      await db.runtimeState.put({ id: 'generation', value: 0 });
    },
  );
}

async function snapshotDb() {
  const generation = await readDataGeneration(db);
  const entries = await Promise.all(
    userTableNames.map(async name => [name, await db.table(userStore(name)).toArray()] as const),
  );
  return { generation, tables: Object.fromEntries(entries) as Record<string, unknown[]> };
}

function expectExact13TablesAndGenerationEqual(
  actual: Awaited<ReturnType<typeof snapshotDb>>,
  expected: Awaited<ReturnType<typeof snapshotDb>>,
) {
  expect(actual.generation).toBe(expected.generation);
  expect(Object.keys(actual.tables).sort()).toEqual([...userTableNames].sort());
  expect(userTableNames.length).toBe(13);
  for (const tableName of userTableNames) {
    expect(actual.tables[tableName]).toEqual(expected.tables[tableName]);
  }
}

async function seedTwoBooksWithSpellingAndConsolidation() {
  const bookA = await createWordbook('词本甲', 0);
  const bookB = await createWordbook('词本乙', 0);
  await saveCustomWord(
    { word: 'apple', translation: '苹果', definition: '', phonetic: '', partOfSpeech: '' },
    undefined,
    0,
  );
  await saveCustomWord(
    { word: 'banana', translation: '香蕉', definition: '', phonetic: '', partOfSpeech: '' },
    undefined,
    0,
  );
  await saveCustomWord(
    { word: 'cherry', translation: '樱桃', definition: '', phonetic: '', partOfSpeech: '' },
    undefined,
    0,
  );
  await importWords(bookA.id, ['apple', 'banana'], undefined, 0);
  await importWords(bookB.id, ['cherry'], undefined, 0);

  const apple = createWordId('apple');
  const banana = createWordId('banana');
  const cherry = createWordId('cherry');
  const today = studyDateAt(new Date());

  // Make bookB active, start spelling & consolidation on bookB first
  await wordbooksService.setActiveWordbook(bookB.id, 0);
  const spellingB = (
    await startSpellingSession(
      {
        requestId: createSpellingRequestId(),
        wordbookId: bookB.id,
        studyDate: today,
        prompt: 'dictation',
        selection: 'manual',
        wordIds: [cherry],
      },
      0,
    )
  )!;

  // Create recall history on bookB for consolidation
  const recallB = await startSelectedRecallSession(bookB.id, [cherry], 0);
  if (recallB?.state !== 'ready') throw new Error('expected recallB ready');
  await rateRecall(
    { sessionId: recallB.session.id, operationId: recallB.current.operationId, rating: 'Good' },
    0,
  );
  const consolidationB = await startConsolidationSession(
    { wordbookId: bookB.id, studyDate: today, selection: 'all', order: 'wordbook' },
    0,
  );

  // Switch active book back to bookA and create spelling & consolidation on bookA
  vi.setSystemTime(new Date(2026, 11, 25, 10, 1, 0));
  await wordbooksService.setActiveWordbook(bookA.id, 0);
  const spellingA = (
    await startSpellingSession(
      {
        requestId: createSpellingRequestId(),
        wordbookId: bookA.id,
        studyDate: today,
        prompt: 'translation',
        selection: 'manual',
        wordIds: [apple],
      },
      0,
    )
  )!;

  const recallA = await startSelectedRecallSession(bookA.id, [apple], 0);
  if (recallA?.state !== 'ready') throw new Error('expected recallA ready');
  await rateRecall(
    { sessionId: recallA.session.id, operationId: recallA.current.operationId, rating: 'Good' },
    0,
  );
  const consolidationA = await startConsolidationSession(
    { wordbookId: bookA.id, studyDate: today, selection: 'all', order: 'wordbook' },
    0,
  );

  if (!consolidationA || !consolidationB) {
    throw new Error('expected consolidation sessions');
  }
  return {
    bookA,
    bookB,
    apple,
    banana,
    cherry,
    today,
    spellingA: spellingA.session,
    spellingB: spellingB.session,
    consolidationA: consolidationA.session,
    consolidationB: consolidationB.session,
  };
}

describe('PR #29 Independent Review Fixes (P1-1 A1–A12, P2-1 B1–B8, P3-1 C1–C4)', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 25, 10, 0, 0));
    await resetDb();
  });

  afterEach(async () => {
    cleanup();
    const initializer = vi.mocked(initializeDictionary);
    try {
      // trackAppWrite registered its continuation first. Await only actual calls from this case.
      await Promise.all(initializer.mock.results.map(result => result.value));
    } finally {
      initializer.mockClear();
      vi.restoreAllMocks();
      vi.useRealTimers();
      Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    }
  });

  // =========================================================================
  // GROUP A: P1-1 — UnfinishedSessionsSheet synchronous foreground guards
  // =========================================================================

  it('A1, A2, A4, A8 (NB-3): focus + same-tick click on switch, spelling resume, and abandon are intercepted with 0 write calls and 0 DB writes; list converges without auto-replay', async () => {
    const { bookA, spellingA, spellingB, apple } = await seedTwoBooksWithSpellingAndConsolidation();

    renderApp('/spelling');
    fireEvent.click(await screen.findByRole('button', { name: '管理未完成练习' }));
    const sheet = await screen.findByRole('dialog', { name: '管理未完成拼写练习' });
    await within(sheet).findByText('共 2 轮未完成练习');

    const switchBtn = within(sheet).getByRole('button', { name: '切换至「词本乙」' });
    const resumeBtn = within(sheet).getByRole('button', { name: '继续练习' });
    const abandonBtns = within(sheet).getAllByRole('button', { name: '放弃此轮' });

    // Simulate another tab abandoning bookB's session AND removing bookA's sole word from bookA
    const prevB = await previewAbandonSession({
      kind: 'spelling',
      sessionId: spellingB.id,
      expectedGeneration: 0,
    });
    await abandonSpellingSession(
      {
        kind: 'spelling',
        sessionId: spellingB.id,
        confirmation: prevB.confirmation,
        confirmed: true,
      },
      0,
    );
    await removeWordbookWords(bookA.id, [apple], 0);
    const baselineAfterOtherTab = await snapshotDb();

    const setActiveSpy = vi.spyOn(wordbooksService, 'setActiveWordbook');
    const resumeSpellingSpy = vi.spyOn(spellingSessionsService, 'resumeSpellingSession');
    const getConsSpy = vi.spyOn(consolidationSessionsService, 'getConsolidationSession');
    const resumeConsSpy = vi.spyOn(consolidationSessionsService, 'resumeConsolidationSession');
    const previewSpy = vi.spyOn(sessionAbandonService, 'previewAbandonSession');
    const abandonSpellingSpy = vi.spyOn(sessionAbandonService, 'abandonSpellingSession');
    const abandonConsSpy = vi.spyOn(sessionAbandonService, 'abandonConsolidationSession');

    // A1 + A2 + A4: Fire focus and synchronously click switch, resume, and abandon in the SAME tick!
    act(() => {
      window.dispatchEvent(new Event('focus'));
      fireEvent.click(switchBtn);
      fireEvent.click(resumeBtn);
      fireEvent.click(abandonBtns[0]);
    });

    // Synchronously intercepted: 0 write/preview calls, AbandonSessionSheet not opened
    expect(setActiveSpy).toHaveBeenCalledTimes(0);
    expect(resumeSpellingSpy).toHaveBeenCalledTimes(0);
    expect(getConsSpy).toHaveBeenCalledTimes(0);
    expect(resumeConsSpy).toHaveBeenCalledTimes(0);
    expect(previewSpy).toHaveBeenCalledTimes(0);
    expect(abandonSpellingSpy).toHaveBeenCalledTimes(0);
    expect(abandonConsSpy).toHaveBeenCalledTimes(0);
    expect(screen.queryByRole('dialog', { name: '放弃这轮拼写练习？' })).toBeNull();

    // Wait for foreground refresh to converge to the real persisted state (1 session left, no-pending-words)
    await within(sheet).findByText('共 1 轮未完成练习');
    await within(sheet).findByText('无可继续单词');
    expect(within(sheet).queryByRole('button', { name: '切换至「词本乙」' })).toBeNull();
    expect(within(sheet).queryByRole('button', { name: '继续练习' })).toBeNull();

    // Verify zero auto-replay after refresh and exact 13-table + generation zero extra writes
    expect(setActiveSpy).toHaveBeenCalledTimes(0);
    expect(resumeSpellingSpy).toHaveBeenCalledTimes(0);
    expect(abandonSpellingSpy).toHaveBeenCalledTimes(0);
    expect(abandonConsSpy).toHaveBeenCalledTimes(0);
    expectExact13TablesAndGenerationEqual(await snapshotDb(), baselineAfterOtherTab);

    // Ensure spellingA is still untouched (not resumed/completed)
    const rowA = await db.table(userStore('learningSessions')).get(spellingA.id);
    expect(rowA?.status).toBe('active');
  });

  it('A3, A4, A5: consolidation resume/abandon + pageshow & visibilitychange same-tick guards block all writes (hidden visibilitychange ignored)', async () => {
    await seedTwoBooksWithSpellingAndConsolidation();

    renderApp('/consolidation');
    fireEvent.click(await screen.findByRole('button', { name: '管理未完成练习' }));
    const sheet = await screen.findByRole('dialog', { name: '管理未完成今日巩固' });
    await within(sheet).findByText('共 2 轮未完成练习');

    const before = await snapshotDb();
    const setActiveSpy = vi.spyOn(wordbooksService, 'setActiveWordbook');
    const resumeSpellingSpy = vi.spyOn(spellingSessionsService, 'resumeSpellingSession');
    const getConsSpy = vi.spyOn(consolidationSessionsService, 'getConsolidationSession');
    const resumeConsSpy = vi.spyOn(consolidationSessionsService, 'resumeConsolidationSession');
    const previewSpy = vi.spyOn(sessionAbandonService, 'previewAbandonSession');
    const abandonSpellingSpy = vi.spyOn(sessionAbandonService, 'abandonSpellingSession');
    const abandonConsSpy = vi.spyOn(sessionAbandonService, 'abandonConsolidationSession');
    const realListCons = sessionAbandonService.listUnfinishedConsolidationSessions;
    const listConsSpy = vi
      .spyOn(sessionAbandonService, 'listUnfinishedConsolidationSessions')
      .mockImplementation(realListCons);

    // A5 (negative): visibilitychange while document.hidden === true must NOT trigger refresh
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });
    expect(listConsSpy).toHaveBeenCalledTimes(0);

    // A3 + A4 + A5: pageshow + same-tick clicks on consolidation resume, switch, and abandon
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    const resumeBtn = within(sheet).getByRole('button', { name: '继续练习' });
    const switchBtn = within(sheet).getByRole('button', { name: '切换至「词本乙」' });
    const abandonBtn = within(sheet).getAllByRole('button', { name: '放弃此轮' })[0];

    act(() => {
      window.dispatchEvent(new Event('pageshow'));
      fireEvent.click(resumeBtn);
      fireEvent.click(switchBtn);
      fireEvent.click(abandonBtn);
    });
    await waitFor(() => expect(listConsSpy).toHaveBeenCalledTimes(1));
    await within(sheet).findByRole('button', { name: '刷新' });
    await waitFor(() => expect((resumeBtn as HTMLButtonElement).disabled).toBe(false));

    // A5: valid visibilitychange (hidden -> false) + same-tick clicks
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      fireEvent.click(resumeBtn);
      fireEvent.click(switchBtn);
      fireEvent.click(abandonBtn);
    });
    await waitFor(() => expect(listConsSpy).toHaveBeenCalledTimes(2));
    await within(sheet).findByRole('button', { name: '刷新' });

    expect(setActiveSpy).toHaveBeenCalledTimes(0);
    expect(resumeSpellingSpy).toHaveBeenCalledTimes(0);
    expect(getConsSpy).toHaveBeenCalledTimes(0);
    expect(resumeConsSpy).toHaveBeenCalledTimes(0);
    expect(previewSpy).toHaveBeenCalledTimes(0);
    expect(abandonSpellingSpy).toHaveBeenCalledTimes(0);
    expect(abandonConsSpy).toHaveBeenCalledTimes(0);
    expect(screen.queryByRole('dialog', { name: '放弃这轮今日巩固？' })).toBeNull();
    expectExact13TablesAndGenerationEqual(await snapshotDb(), before);
  });

  it('A6, A7, A8 (full restore): pending-read blocks buttons; refresh failure hides unverified actions and recovers via read-only retry; restore enters terminal lock', async () => {
    await seedTwoBooksWithSpellingAndConsolidation();
    const backup = await exportBackup();

    renderApp('/spelling');
    fireEvent.click(await screen.findByRole('button', { name: '管理未完成练习' }));
    const sheet = await screen.findByRole('dialog', { name: '管理未完成拼写练习' });
    await within(sheet).findByText('共 2 轮未完成练习');

    const before = await snapshotDb();
    const setActiveSpy = vi.spyOn(wordbooksService, 'setActiveWordbook');
    const resumeSpellingSpy = vi.spyOn(spellingSessionsService, 'resumeSpellingSession');
    const abandonSpellingSpy = vi.spyOn(sessionAbandonService, 'abandonSpellingSession');
    const previewSpy = vi.spyOn(sessionAbandonService, 'previewAbandonSession');
    const realList = sessionAbandonService.listUnfinishedSpellingSessions;

    // A6: While refresh read is genuinely pending, buttons are disabled AND clicks are blocked
    const pendingRead = deferred<Awaited<ReturnType<typeof realList>>>();
    const listSpy = vi
      .spyOn(sessionAbandonService, 'listUnfinishedSpellingSessions')
      .mockImplementationOnce(() => pendingRead.promise);

    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(listSpy).toHaveBeenCalledTimes(1));

    const switchBtn = within(sheet).getByRole('button', { name: '切换至「词本乙」' }) as HTMLButtonElement;
    const resumeBtn = within(sheet).getByRole('button', { name: '继续练习' }) as HTMLButtonElement;
    const abandonBtn = within(sheet).getAllByRole('button', { name: '放弃此轮' })[0] as HTMLButtonElement;
    expect(switchBtn.disabled).toBe(true);
    expect(resumeBtn.disabled).toBe(true);
    expect(abandonBtn.disabled).toBe(true);

    fireEvent.click(switchBtn);
    fireEvent.click(resumeBtn);
    fireEvent.click(abandonBtn);
    expect(setActiveSpy).toHaveBeenCalledTimes(0);
    expect(resumeSpellingSpy).toHaveBeenCalledTimes(0);
    expect(previewSpy).toHaveBeenCalledTimes(0);
    expect(abandonSpellingSpy).toHaveBeenCalledTimes(0);

    // A7: Fail the pending refresh -> unverified stale action buttons must disappear, only read-only retry remains
    await act(async () => {
      pendingRead.reject(new Error('transient-read-failure'));
      await Promise.resolve();
    });
    await within(sheet).findByText(/读取未完成轮次失败/);
    expect(within(sheet).queryByRole('button', { name: '切换至「词本乙」' })).toBeNull();
    expect(within(sheet).queryByRole('button', { name: '继续练习' })).toBeNull();
    expect(within(sheet).queryByRole('button', { name: '放弃此轮' })).toBeNull();

    // Read-only retry succeeds -> legal actions become available again
    listSpy.mockImplementation(realList);
    fireEvent.click(within(sheet).getByRole('button', { name: '重新读取' }));
    await within(sheet).findByText('共 2 轮未完成练习');
    const recoveredAbandonBtn = within(sheet).getAllByRole('button', { name: '放弃此轮' })[0] as HTMLButtonElement;
    expect(recoveredAbandonBtn.disabled).toBe(false);
    expectExact13TablesAndGenerationEqual(await snapshotDb(), before);

    // A8: Cross-tab full restore (generation 0 -> 1) + focus + same-tick click -> intercepted & terminal lock
    const prepared = await prepareRestore(await validateBackup(backup.text));
    expect(await restoreBackup(prepared, true)).toMatchObject({ status: 'restored' });
    const afterRestore = await snapshotDb();
    expect(afterRestore.generation).toBe(1);

    const switchBeforeRestoreFocus = within(sheet).getByRole('button', { name: '切换至「词本乙」' });
    act(() => {
      window.dispatchEvent(new Event('focus'));
      fireEvent.click(switchBeforeRestoreFocus);
    });

    await within(sheet).findByRole('button', { name: '重新打开首页' });
    expect(setActiveSpy).toHaveBeenCalledTimes(0);
    expect(resumeSpellingSpy).toHaveBeenCalledTimes(0);
    expect(abandonSpellingSpy).toHaveBeenCalledTimes(0);
    expectExact13TablesAndGenerationEqual(await snapshotDb(), afterRestore);
  });

  it('A9, A10: overlapping refresh + late finally never releases new refresh lock; close & reopen after queued refresh never sticks in refreshing/disabled (including StrictMode)', async () => {
    await seedTwoBooksWithSpellingAndConsolidation();
    const realList = sessionAbandonService.listUnfinishedSpellingSessions;

    // A9: Overlapping fetches — Fetch 1 pending when Fetch 2 (manual/trailing) supersedes it;
    // Fetch 1 late finally must NOT unlock Fetch 2!
    const fetch1 = deferred<Awaited<ReturnType<typeof realList>>>();
    const fetch2 = deferred<Awaited<ReturnType<typeof realList>>>();
    let armed = false;
    let interceptedCount = 0;
    const listSpy = vi
      .spyOn(sessionAbandonService, 'listUnfinishedSpellingSessions')
      .mockImplementation((gen) => {
        if (armed) {
          interceptedCount += 1;
          if (interceptedCount === 1) return fetch1.promise;
          if (interceptedCount === 2) return fetch2.promise;
        }
        return realList(gen);
      });

    const onResumeSpelling = vi.fn();
    function Harness() {
      const [open, setOpen] = useState(true);
      return (
        <StrictMode>
          <ToastProvider>
            <DataGenerationProvider restored={false}>
              <button type="button" onClick={() => setOpen((v) => !v)}>
                toggle-sheet
              </button>
              <UnfinishedSessionsSheet
                open={open}
                kind="spelling"
                expectedGeneration={0}
                onResumeSpelling={onResumeSpelling}
                onClose={() => setOpen(false)}
              />
            </DataGenerationProvider>
          </ToastProvider>
        </StrictMode>
      );
    }

    render(<Harness />);
    const sheet = await screen.findByRole('dialog', { name: '管理未完成拼写练习' });
    await within(sheet).findByText('共 2 轮未完成练习');
    // Arm interception cleanly AFTER StrictMode initial mount completes
    armed = true;

    // Burst foreground events -> coalesced into 1 pending Fetch 1
    act(() => {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('pageshow'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitFor(() => expect(interceptedCount).toBe(1));

    // Another foreground event while Fetch 1 is in flight -> queues exactly 1 trailing Fetch 2
    act(() => {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('pageshow'));
    });
    expect(interceptedCount).toBe(1);

    // Resolve Fetch 1 -> triggers trailing Fetch 2 continuously without unlocking row actions!
    const realData = await realList(0);
    await act(async () => {
      fetch1.resolve(realData);
      await Promise.resolve();
    });
    await waitFor(() => expect(interceptedCount).toBe(2));
    expect((within(sheet).getByRole('button', { name: '继续练习' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(sheet).getByRole('button', { name: '继续练习' }));
    expect(onResumeSpelling).toHaveBeenCalledTimes(0);

    // Resolve Fetch 2 -> unlocks cleanly
    await act(async () => {
      fetch2.resolve(realData);
      await Promise.resolve();
    });
    await waitFor(() =>
      expect((within(sheet).getByRole('button', { name: '继续练习' }) as HTMLButtonElement).disabled).toBe(false),
    );
    listSpy.mockRestore();

    // A10 + A9 (stale finally across reopen):
    // Queue a foreground refresh, immediately close BEFORE microtask runs, then reopen with a slow Fetch B
    // while an older Fetch A from before close settles late -> Fetch A's finally MUST NOT unlock Fetch B!
    const staleFetchA = deferred<Awaited<ReturnType<typeof realList>>>();
    const freshFetchB = deferred<Awaited<ReturnType<typeof realList>>>();
    let reopenCalls = 0;
    const listSpy2 = vi
      .spyOn(sessionAbandonService, 'listUnfinishedSpellingSessions')
      .mockImplementation(() => {
        reopenCalls += 1;
        if (reopenCalls === 1) return staleFetchA.promise;
        return freshFetchB.promise;
      });

    // Trigger Fetch A, then close while Fetch A is still pending
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(reopenCalls).toBe(1));
    fireEvent.click(screen.getByRole('button', { name: 'toggle-sheet' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '管理未完成拼写练习' })).toBeNull());

    // Reopen -> starts Fetch B (still pending); resolve stale Fetch A late -> must NOT unlock or pollute reopened sheet
    fireEvent.click(screen.getByRole('button', { name: 'toggle-sheet' }));
    const reopened = await screen.findByRole('dialog', { name: '管理未完成拼写练习' });
    await within(reopened).findByText(/正在读取全部未完成轮次/);

    await act(async () => {
      staleFetchA.resolve({ ...realData, sessions: [] });
      await Promise.resolve();
    });
    // Still loading Fetch B (stale empty Fetch A ignored, its finally did NOT clear Fetch B's lock!)
    expect(within(reopened).queryByText('当前没有未完成的练习轮次')).toBeNull();
    expect(within(reopened).getByText(/正在读取全部未完成轮次/)).toBeTruthy();

    // Now resolve Fetch B -> reopened sheet becomes cleanly ready
    await act(async () => {
      freshFetchB.resolve(realData);
      await Promise.resolve();
    });
    await within(reopened).findByText('共 2 轮未完成练习');
    await waitFor(() =>
      expect((within(reopened).getByRole('button', { name: '继续练习' }) as HTMLButtonElement).disabled).toBe(false),
    );
    listSpy2.mockRestore();

    // A10: Queue a foreground refresh, immediately close BEFORE microtask runs, flush microtasks, then reopen -> clean ready state
    act(() => {
      window.dispatchEvent(new Event('focus'));
      fireEvent.click(screen.getByRole('button', { name: 'toggle-sheet' }));
    });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '管理未完成拼写练习' })).toBeNull());

    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(screen.getByRole('button', { name: 'toggle-sheet' }));
    const reopened2 = await screen.findByRole('dialog', { name: '管理未完成拼写练习' });
    await within(reopened2).findByText('共 2 轮未完成练习');
    await waitFor(() =>
      expect((within(reopened2).getByRole('button', { name: '继续练习' }) as HTMLButtonElement).disabled).toBe(false),
    );
    expect(within(reopened2).getByRole('button', { name: '刷新' })).toBeTruthy();
  });

  it('A11, A12: same-tick bidirectional mutex between switch/resume and abandon; foreground refresh arriving after legitimate write starts converges cleanly without canceling or duplicating write', async () => {
    const { bookA, bookB, spellingB } = await seedTwoBooksWithSpellingAndConsolidation();

    const switchDeferred = deferred<void>();
    const onSwitchWordbook = vi.fn().mockImplementation(async (id: string) => {
      await switchDeferred.promise;
      await wordbooksService.setActiveWordbook(id, 0);
    });
    const resumeDeferred = deferred<void>();
    const onResumeSpelling = vi.fn().mockImplementation(async () => {
      await resumeDeferred.promise;
    });

    render(
      <ToastProvider>
        <DataGenerationProvider restored={false}>
          <UnfinishedSessionsSheet
            open={true}
            kind="spelling"
            expectedGeneration={0}
            onSwitchWordbook={onSwitchWordbook}
            onResumeSpelling={onResumeSpelling}
            onClose={() => {}}
          />
        </DataGenerationProvider>
      </ToastProvider>,
    );

    const sheet = await screen.findByRole('dialog', { name: '管理未完成拼写练习' });
    await within(sheet).findByText('共 2 轮未完成练习');

    const previewSpy = vi.spyOn(sessionAbandonService, 'previewAbandonSession');

    // A11 Direction 1: click「放弃此轮」first, then SAME tick click「切换至…」and「继续练习」
    const abandonBtn = within(sheet).getAllByRole('button', { name: '放弃此轮' })[0];
    const switchBtn = within(sheet).getByRole('button', { name: '切换至「词本乙」' });
    const resumeBtn = within(sheet).getByRole('button', { name: '继续练习' });

    act(() => {
      fireEvent.click(abandonBtn);
      fireEvent.click(switchBtn);
      fireEvent.click(resumeBtn);
    });
    const confirmDialog = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    expect(onSwitchWordbook).toHaveBeenCalledTimes(0);
    expect(onResumeSpelling).toHaveBeenCalledTimes(0);

    // Close AbandonSessionSheet cleanly
    fireEvent.click(within(confirmDialog).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '放弃这轮拼写练习？' })).toBeNull());
    previewSpy.mockClear();

    // A11 Direction 2 + A12: Click legitimate「切换至「词本乙」」FIRST, then SAME tick click「放弃此轮」
    // AND dispatch foreground focus while the legitimate switch write is in flight!
    const setActiveSpy = vi.spyOn(wordbooksService, 'setActiveWordbook');
    act(() => {
      fireEvent.click(within(sheet).getByRole('button', { name: '切换至「词本乙」' }));
      fireEvent.click(within(sheet).getAllByRole('button', { name: '放弃此轮' })[0]);
      window.dispatchEvent(new Event('focus'));
    });

    // Abandon dialog MUST NOT open; switch is in progress once
    expect(screen.queryByRole('dialog', { name: '放弃这轮拼写练习？' })).toBeNull();
    expect(previewSpy).toHaveBeenCalledTimes(0);
    expect(onSwitchWordbook).toHaveBeenCalledTimes(1);

    // While switch is still in flight, another tab abandons spellingB
    const prevB = await previewAbandonSession({
      kind: 'spelling',
      sessionId: spellingB.id,
      expectedGeneration: 0,
    });
    await abandonSpellingSession(
      {
        kind: 'spelling',
        sessionId: spellingB.id,
        confirmation: prevB.confirmation,
        confirmed: true,
      },
      0,
    );

    // Now finish the legitimate switch write -> NOT cancelled, called strictly once, and list converges to 1 session (on bookA, now book-changed!)
    await act(async () => {
      switchDeferred.resolve();
      await Promise.resolve();
    });

    await within(sheet).findByText('共 1 轮未完成练习');
    await within(sheet).findByRole('button', { name: `切换至「${bookA.name}」` });
    expect(onSwitchWordbook).toHaveBeenCalledTimes(1);
    expect(setActiveSpy).toHaveBeenCalledTimes(1);
    expect(setActiveSpy).toHaveBeenCalledWith(bookB.id, 0);

    // A11 Direction 3 + A12 (resume): Switch back to bookA, start legitimate resume FIRST,
    // then same-tick click「放弃此轮」AND fire focus -> resume runs once, abandon blocked,
    // and queued foreground refresh runs after resume settles!
    await wordbooksService.setActiveWordbook(bookA.id, 0);
    fireEvent.click(within(sheet).getByRole('button', { name: '刷新' }));
    const resumeAfterSwitch = await within(sheet).findByRole('button', { name: '继续练习' });
    await waitFor(() => expect((resumeAfterSwitch as HTMLButtonElement).disabled).toBe(false));

    const listCountBeforeResume = vi.spyOn(sessionAbandonService, 'listUnfinishedSpellingSessions');
    act(() => {
      fireEvent.click(resumeAfterSwitch);
      fireEvent.click(within(sheet).getByRole('button', { name: '放弃此轮' }));
      window.dispatchEvent(new Event('focus'));
    });
    expect(onResumeSpelling).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog', { name: '放弃这轮拼写练习？' })).toBeNull();

    // Resolve legitimate resume -> pending post-action foreground refresh runs cleanly without duplicate resume!
    await act(async () => {
      resumeDeferred.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(listCountBeforeResume).toHaveBeenCalledTimes(1));
    expect(onResumeSpelling).toHaveBeenCalledTimes(1);
  });

  // =========================================================================
  // GROUP B: P2-1 — AbandonSessionSheet controlled target switching isolation
  // =========================================================================

  it('卸载词典后真实清单请求仍持有写保护，初始化结算才释放', async () => {
    const manifest = deferred<Response>();
    const fetchManifest = vi.spyOn(globalThis, 'fetch').mockReturnValueOnce(manifest.promise);
    const provider = render(<DictionaryProvider><span>词典</span></DictionaryProvider>);
    try {
      await waitFor(() => expect(fetchManifest).toHaveBeenCalledTimes(1));
      expect(String(fetchManifest.mock.calls[0][0])).toContain('manifest.json');
      provider.unmount();
      expect(hasAppWrites()).toBe(true);
      expect(initializeDictionary).toHaveBeenCalledTimes(1);
    } finally {
      manifest.resolve(new Response(null, { status: 404 }));
    }
    await expect(vi.mocked(initializeDictionary).mock.results[0].value).resolves.toMatchObject({ status: 'failed' });
    expect(hasAppWrites()).toBe(false);
  });

  it.each(['A first', 'B first', 'A rejects'] as const)('B1, B2, B4, B7, B8: A→B write isolation (%s)', async order => {
    const { bookA, apple, banana, today } = await seedTwoBooksWithSpellingAndConsolidation();
    vi.setSystemTime(new Date(2026, 11, 25, 10, 2, 0));
    const sA = (
      await startSpellingSession(
        {
          requestId: createSpellingRequestId(),
          wordbookId: bookA.id,
          studyDate: today,
          prompt: 'dictation',
          selection: 'manual',
          wordIds: [apple],
        },
        0,
      )
    )!.session;
    vi.setSystemTime(new Date(2026, 11, 25, 10, 3, 0));
    const sB = (
      await startSpellingSession(
        {
          requestId: createSpellingRequestId(),
          wordbookId: bookA.id,
          studyDate: today,
          prompt: 'translation',
          selection: 'manual',
          wordIds: [banana],
        },
        0,
      )
    )!.session;

    const gateA = deferred<void>();
    const beforeWrites = await snapshotDb();
    expect(hasAppWrites()).toBe(false);
    const submitA = deferred<void>();
    const committedA = deferred<void>();
    const gateB = deferred<void>();
    const realAbandon = sessionAbandonService.abandonSpellingSession;
    const abandonSpy = vi.spyOn(sessionAbandonService, 'abandonSpellingSession')
      .mockImplementation(trackAppWrite(async (input, gen) => {
        if (input.sessionId === sA.id) {
          await submitA.promise;
          const result = await realAbandon(input, gen);
          committedA.resolve();
          await gateA.promise;
          return result;
        }
        await gateB.promise;
        return realAbandon(input, gen);
      }));

    const onAbandoned = vi.fn();
    const onClose = vi.fn();

    function ControlledHarness({
      target,
      tick,
    }: {
      target: AbandonSessionTarget | null;
      tick: number;
    }) {
      return (
        <ToastProvider>
          <DataGenerationProvider restored={false}>
            <span data-testid="tick">{tick}</span>
            <AbandonSessionSheet
              target={target}
              expectedGeneration={0}
              onAbandoned={onAbandoned}
              onClose={onClose}
            />
          </DataGenerationProvider>
        </ToastProvider>
      );
    }

    const { rerender } = render(
      <ControlledHarness target={{ kind: 'spelling', sessionId: sA.id }} tick={0} />,
    );
    const dialog = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    const confirmA = await within(dialog).findByRole('button', { name: '确认放弃' });
    await waitFor(() => expect((confirmA as HTMLButtonElement).disabled).toBe(false));

    // Start submitting A
    fireEvent.click(confirmA);
    await waitFor(() => expect(abandonSpy).toHaveBeenCalledTimes(1));
    expect(hasAppWrites()).toBe(true);

    // B7: Ordinary parent re-render with a fresh object literal of the SAME target (A) must NOT release submit lock!
    rerender(<ControlledHarness target={{ kind: 'spelling', sessionId: sA.id }} tick={1} />);
    expect(screen.getByTestId('tick').textContent).toBe('1');
    const confirmAfterRerender = within(dialog).getByRole('button', { name: '确认放弃' }) as HTMLButtonElement;
    expect(confirmAfterRerender.disabled).toBe(true);
    fireEvent.click(confirmAfterRerender);
    expect(abandonSpy).toHaveBeenCalledTimes(1);

    // B1: Switch target from A -> B while A is still pending -> B must NOT get stuck in loading-preview!
    rerender(<ControlledHarness target={{ kind: 'spelling', sessionId: sB.id }} tick={2} />);
    const confirmB = await within(dialog).findByRole('button', { name: '确认放弃' });
    await waitFor(() => expect((confirmB as HTMLButtonElement).disabled).toBe(false));
    await within(dialog).findByText(/中文释义拼写/);

    // B4: Start submitting B as well (now BOTH A and B are in flight!)
    fireEvent.click(confirmB);
    await waitFor(() => expect(abandonSpy).toHaveBeenCalledTimes(2));
    expect(hasAppWrites()).toBe(true);
    expect((confirmB as HTMLButtonElement).disabled).toBe(true);

    expect(abandonSpy.mock.calls.map(([input]) => input.sessionId)).toEqual([sA.id, sB.id]);
    const [writeA, writeB] = abandonSpy.mock.results.map(result => result.value);
    submitA.resolve();
    await committedA.promise;
    expect((await db.table(userStore('learningSessions')).get(sA.id))?.status).toBe('abandoned');
    expect(hasAppWrites()).toBe(true);

    if (order === 'A first') {
      await act(async () => {
        gateA.resolve();
        await writeA;
      });
      expect(onAbandoned).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
      expect(hasAppWrites()).toBe(true);
      const stillLocked = within(dialog).getByRole('button', { name: '确认放弃' }) as HTMLButtonElement;
      expect(stillLocked.disabled).toBe(true);
      fireEvent.click(stillLocked);
      expect(abandonSpy).toHaveBeenCalledTimes(2);
    }

    await act(async () => {
      gateB.resolve();
      await writeB;
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onAbandoned).toHaveBeenCalledTimes(1);
    if (order !== 'A first') {
      // B has closed and both DB commits are visible, but A still owns a write guard.
      expect(hasAppWrites()).toBe(true);
      await act(async () => {
        if (order === 'A rejects') {
          gateA.reject(new Error('late A'));
          await expect(writeA).rejects.toThrow('late A');
        } else {
          gateA.resolve();
          await writeA;
        }
      });
    }
    expect(onAbandoned).toHaveBeenCalledTimes(1);
    expect(onAbandoned.mock.calls[0][0].sessionId).toBe(sB.id);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(hasAppWrites()).toBe(false);
    const rowB = await db.table(userStore('learningSessions')).get(sB.id);
    expect(rowB?.status).toBe('abandoned');
    const expectedSessions = beforeWrites.tables.learningSessions.map(row => {
      const target = [sA, sB].find(session => session.id === (row as { id: string }).id);
      return target ? {
        ...target, status: 'abandoned', completedAt: null,
        updatedAt: expect.any(Number), abandonedAt: expect.any(Number),
        spelling: { request: target.spelling!.request, hintsUsed: [] },
      } : row;
    });
    expectExact13TablesAndGenerationEqual(await snapshotDb(), {
      ...beforeWrites,
      tables: { ...beforeWrites.tables, learningSessions: expectedSessions },
    });
  });

  it('B3, B5, B6 (NB-4): A late reject does not pollute B; A->B->A isolates first A; target=null then reopen loads cleanly', async () => {
    const { bookA, apple, banana, today } = await seedTwoBooksWithSpellingAndConsolidation();
    vi.setSystemTime(new Date(2026, 11, 25, 10, 4, 0));
    const sA = (
      await startSpellingSession(
        {
          requestId: createSpellingRequestId(),
          wordbookId: bookA.id,
          studyDate: today,
          prompt: 'dictation',
          selection: 'manual',
          wordIds: [apple],
        },
        0,
      )
    )!.session;
    vi.setSystemTime(new Date(2026, 11, 25, 10, 5, 0));
    const sB = (
      await startSpellingSession(
        {
          requestId: createSpellingRequestId(),
          wordbookId: bookA.id,
          studyDate: today,
          prompt: 'translation',
          selection: 'manual',
          wordIds: [banana],
        },
        0,
      )
    )!.session;

    const failGateA = deferred<never>();
    const realAbandon = sessionAbandonService.abandonSpellingSession;
    vi.spyOn(sessionAbandonService, 'abandonSpellingSession').mockImplementation((input, gen) => {
      if (input.sessionId === sA.id) {
        return trackAppWrite(() => failGateA.promise)();
      }
      return realAbandon(input, gen);
    });

    const onAbandoned = vi.fn();
    const onGenerationChanged = vi.fn();
    const onClose = vi.fn();

    function Harness({ target }: { target: AbandonSessionTarget | null }) {
      return (
        <ToastProvider>
          <DataGenerationProvider restored={false}>
            <AbandonSessionSheet
              target={target}
              expectedGeneration={0}
              onAbandoned={onAbandoned}
              onGenerationChanged={onGenerationChanged}
              onClose={onClose}
            />
          </DataGenerationProvider>
        </ToastProvider>
      );
    }

    const { rerender } = render(<Harness target={{ kind: 'spelling', sessionId: sA.id }} />);
    const dialog = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    const confirmA = await within(dialog).findByRole('button', { name: '确认放弃' });
    await waitFor(() => expect((confirmA as HTMLButtonElement).disabled).toBe(false));

    // Start submitting A1 (will reject late with generation-changed)
    fireEvent.click(confirmA);
    await waitFor(() => expect(hasAppWrites()).toBe(true));

    // Switch A -> B -> B loads ready cleanly
    rerender(<Harness target={{ kind: 'spelling', sessionId: sB.id }} />);
    await within(dialog).findByText(/中文释义拼写/);
    const confirmB = await within(dialog).findByRole('button', { name: '确认放弃' });
    await waitFor(() => expect((confirmB as HTMLButtonElement).disabled).toBe(false));

    // B5: Switch B -> A (fresh A2 session!)
    rerender(<Harness target={{ kind: 'spelling', sessionId: sA.id }} />);
    await within(dialog).findByText(/英文听写/);
    const confirmA2 = await within(dialog).findByRole('button', { name: '确认放弃' });
    await waitFor(() => expect((confirmA2 as HTMLButtonElement).disabled).toBe(false));

    // B3 + B5: Now reject first A1 late with DataGenerationError('generation-changed')!
    // Must NOT pollute A2 with error or restored lock, and must NOT call onGenerationChanged!
    await act(async () => {
      failGateA.reject(new DataGenerationError('generation-changed'));
      await Promise.resolve();
    });
    await waitFor(() => expect(hasAppWrites()).toBe(false));
    expect(onGenerationChanged).toHaveBeenCalledTimes(0);
    expect(within(dialog).queryByText(/数据已恢复/)).toBeNull();
    expect(within(dialog).queryByText(/放弃未提交/)).toBeNull();
    expect((within(dialog).getByRole('button', { name: '确认放弃' }) as HTMLButtonElement).disabled).toBe(false);

    // B6: Set target = null while submitting B, then reopen B cleanly
    const holdB = deferred<void>();
    vi.spyOn(sessionAbandonService, 'abandonSpellingSession').mockImplementationOnce((input, gen) =>
      trackAppWrite(async () => {
        await holdB.promise;
        return realAbandon(input, gen);
      })(),
    );
    rerender(<Harness target={{ kind: 'spelling', sessionId: sB.id }} />);
    const confirmB2 = await within(dialog).findByRole('button', { name: '确认放弃' });
    await waitFor(() => expect((confirmB2 as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(confirmB2);
    await waitFor(() => expect(hasAppWrites()).toBe(true));

    // Close via target = null while B is submitting -> then reopen B -> must load preview (not stuck!)
    rerender(<Harness target={null} />);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '放弃这轮拼写练习？' })).toBeNull());

    await act(async () => {
      holdB.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(hasAppWrites()).toBe(false));

    // Reopen B -> fresh preview accurately detects already-abandoned (not stuck in loading-preview!)
    rerender(<Harness target={{ kind: 'spelling', sessionId: sB.id }} />);
    const reopenedDialog = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    await within(reopenedDialog).findByText(/该轮次已被放弃/);
  });

  // =========================================================================
  // GROUP C: P3-1 — SpellingPage parent refresh failure & restore state sync
  // =========================================================================

  it('C1, C3: abandoning sole active spelling session + parent getSpellingCandidates failure hides stale session card; manual retry is strictly read-only with 0 extra writes', async () => {
    const book = await createWordbook('单轮拼写词本', 0);
    await saveCustomWord(
      { word: 'apple', translation: '苹果', definition: '', phonetic: '', partOfSpeech: '' },
      undefined,
      0,
    );
    await importWords(book.id, ['apple'], undefined, 0);
    const apple = createWordId('apple');
    const today = studyDateAt(new Date());

    await startSpellingSession(
      {
        requestId: createSpellingRequestId(),
        wordbookId: book.id,
        studyDate: today,
        prompt: 'dictation',
        selection: 'manual',
        wordIds: [apple],
      },
      0,
    );

    renderApp('/spelling');
    await screen.findByText('未完成的练习');
    await screen.findByRole('button', { name: '继续拼写 第 1 轮' });

    const realGetCandidates = spellingSessionsService.getSpellingCandidates;
    const candidatesSpy = vi
      .spyOn(spellingSessionsService, 'getSpellingCandidates')
      .mockRejectedValueOnce(new Error('parent-refresh-failed'));
    const abandonSpy = vi.spyOn(sessionAbandonService, 'abandonSpellingSession');

    // Open management, abandon the sole active session
    fireEvent.click(screen.getByRole('button', { name: '管理未完成练习' }));
    const manageSheet = await screen.findByRole('dialog', { name: '管理未完成拼写练习' });
    await within(manageSheet).findByText('共 1 轮未完成练习');
    fireEvent.click(within(manageSheet).getByRole('button', { name: '放弃此轮' }));
    const confirmSheet = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    const confirmBtn = await within(confirmSheet).findByRole('button', { name: '确认放弃' });
    await waitFor(() => expect((confirmBtn as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(confirmBtn);

    await waitFor(() => expect(screen.queryByRole('dialog', { name: '放弃这轮拼写练习？' })).toBeNull());
    await within(manageSheet).findByText('当前没有未完成的练习轮次');
    expect(abandonSpy).toHaveBeenCalledTimes(1);

    // Close management sheet -> parent refresh failed, stale card MUST NOT be shown!
    fireEvent.click(within(manageSheet).getAllByRole('button', { name: '关闭' })[0]);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '管理未完成拼写练习' })).toBeNull());

    await screen.findByText(/未完成轮次状态已变更，当前未能重新读取最新拼写断点/);
    expect(screen.queryByText('未完成的练习')).toBeNull();
    expect(screen.queryByRole('button', { name: '继续拼写 第 1 轮' })).toBeNull();
    expect(screen.queryByText(/放弃未提交|放弃失败/)).toBeNull();
    expect(screen.queryByText(/当前没有未完成/)).toBeNull();

    // C3: Manual read-only「重新读取」recovers cleanly with 0 extra abandon calls and 0 DB writes
    const snapshotBeforeRetry = await snapshotDb();
    candidatesSpy.mockImplementation(realGetCandidates);
    fireEvent.click(screen.getByRole('button', { name: '重新读取' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: '重新读取' })).toBeNull());
    await screen.findByText(/当前每日拼写目标为 0/);
    expect(screen.queryByText('未完成的练习')).toBeNull();
    expect(abandonSpy).toHaveBeenCalledTimes(1);
    expectExact13TablesAndGenerationEqual(await snapshotDb(), snapshotBeforeRetry);
  });

  it('C2: with 2 active spelling sessions, abandoning 1 + parent refresh failure hides stale list, and read-only retry restores the remaining valid session', async () => {
    const book = await createWordbook('双轮拼写词本', 0);
    await saveCustomWord(
      { word: 'apple', translation: '苹果', definition: '', phonetic: '', partOfSpeech: '' },
      undefined,
      0,
    );
    await saveCustomWord(
      { word: 'banana', translation: '香蕉', definition: '', phonetic: '', partOfSpeech: '' },
      undefined,
      0,
    );
    await importWords(book.id, ['apple', 'banana'], undefined, 0);
    const apple = createWordId('apple');
    const banana = createWordId('banana');
    const today = studyDateAt(new Date());

    await startSpellingSession(
      {
        requestId: createSpellingRequestId(),
        wordbookId: book.id,
        studyDate: today,
        prompt: 'dictation',
        selection: 'manual',
        wordIds: [apple],
      },
      0,
    );
    vi.setSystemTime(new Date(2026, 11, 25, 10, 1, 0));
    await startSpellingSession(
      {
        requestId: createSpellingRequestId(),
        wordbookId: book.id,
        studyDate: today,
        prompt: 'translation',
        selection: 'manual',
        wordIds: [banana],
      },
      0,
    );

    renderApp('/spelling');
    await screen.findByRole('button', { name: '继续拼写 第 2 轮' });

    const realGetCandidates = spellingSessionsService.getSpellingCandidates;
    const candidatesSpy = vi
      .spyOn(spellingSessionsService, 'getSpellingCandidates')
      .mockRejectedValueOnce(new Error('parent-refresh-failed-multi'));
    const abandonSpy = vi.spyOn(sessionAbandonService, 'abandonSpellingSession');

    // Abandon the first session via management sheet
    fireEvent.click(screen.getByRole('button', { name: '管理未完成练习' }));
    const manageSheet = await screen.findByRole('dialog', { name: '管理未完成拼写练习' });
    await within(manageSheet).findByText('共 2 轮未完成练习');
    fireEvent.click(within(manageSheet).getAllByRole('button', { name: '放弃此轮' })[0]);
    const confirmSheet = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    const confirmBtn = await within(confirmSheet).findByRole('button', { name: '确认放弃' });
    await waitFor(() => expect((confirmBtn as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(confirmBtn);

    await waitFor(() => expect(screen.queryByRole('dialog', { name: '放弃这轮拼写练习？' })).toBeNull());
    await within(manageSheet).findByText('共 1 轮未完成练习');
    fireEvent.click(within(manageSheet).getAllByRole('button', { name: '关闭' })[0]);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '管理未完成拼写练习' })).toBeNull());

    // During read failure, stale 2-session list is hidden (never displays abandoned card)
    await screen.findByRole('button', { name: '重新读取' });
    expect(screen.queryByText('未完成的练习')).toBeNull();

    // Read-only retry succeeds -> remaining valid session reappears cleanly!
    const snapshotBeforeRetry = await snapshotDb();
    candidatesSpy.mockImplementation(realGetCandidates);
    fireEvent.click(screen.getByRole('button', { name: '重新读取' }));
    await screen.findByText('未完成的练习');
    expect(screen.getByRole('button', { name: '继续拼写 第 1 轮' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '继续拼写 第 2 轮' })).toBeNull();
    expect(abandonSpy).toHaveBeenCalledTimes(1);
    expectExact13TablesAndGenerationEqual(await snapshotDb(), snapshotBeforeRetry);
  });

  it('C4: full restore during post-abandon parent refresh clears stale checkpoints and old-generation success state, showing terminal reopen entry', async () => {
    const book = await createWordbook('恢复联动词本', 0);
    await saveCustomWord(
      { word: 'apple', translation: '苹果', definition: '', phonetic: '', partOfSpeech: '' },
      undefined,
      0,
    );
    await importWords(book.id, ['apple'], undefined, 0);
    const apple = createWordId('apple');
    const today = studyDateAt(new Date());

    await startSpellingSession(
      {
        requestId: createSpellingRequestId(),
        wordbookId: book.id,
        studyDate: today,
        prompt: 'dictation',
        selection: 'manual',
        wordIds: [apple],
      },
      0,
    );
    const backup = await exportBackup();

    renderApp('/spelling');
    await screen.findByText('未完成的练习');

    // Defer the post-abandon parent refresh so a full restore happens while parent refresh is in flight!
    const realGetCandidates = spellingSessionsService.getSpellingCandidates;
    const parentRefreshGate = deferred<void>();
    let interceptParentRefresh = false;
    vi.spyOn(spellingSessionsService, 'getSpellingCandidates').mockImplementation(async (opts) => {
      if (interceptParentRefresh) {
        interceptParentRefresh = false;
        await parentRefreshGate.promise;
      }
      return realGetCandidates(opts);
    });

    fireEvent.click(screen.getByRole('button', { name: '管理未完成练习' }));
    const manageSheet = await screen.findByRole('dialog', { name: '管理未完成拼写练习' });
    await within(manageSheet).findByText('共 1 轮未完成练习');
    fireEvent.click(within(manageSheet).getByRole('button', { name: '放弃此轮' }));
    const confirmSheet = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    const confirmBtn = await within(confirmSheet).findByRole('button', { name: '确认放弃' });
    await waitFor(() => expect((confirmBtn as HTMLButtonElement).disabled).toBe(false));

    interceptParentRefresh = true;
    fireEvent.click(confirmBtn);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '放弃这轮拼写练习？' })).toBeNull());
    await within(manageSheet).findByText('当前没有未完成的练习轮次');
    fireEvent.click(within(manageSheet).getAllByRole('button', { name: '关闭' })[0]);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '管理未完成拼写练习' })).toBeNull());

    // Now perform a full restore (advancing generation 0 -> 1) BEFORE parent refresh completes!
    const prepared = await prepareRestore(await validateBackup(backup.text));
    expect(await restoreBackup(prepared, true)).toMatchObject({ status: 'restored' });
    const restoredSnapshot = await snapshotDb();
    expect(restoredSnapshot.generation).toBe(1);

    // Release parent refresh -> sees generation 1 !== 0 -> enters terminal expired state
    await act(async () => {
      parentRefreshGate.resolve();
      await Promise.resolve();
    });

    await screen.findByRole('button', { name: '重新打开首页' });
    expect(screen.queryByText('未完成的练习')).toBeNull();
    expect(screen.queryByText(/未完成轮次状态已变更/)).toBeNull();
    expect(screen.queryByText(/操作已保存/)).toBeNull();
    expect(screen.queryByRole('button', { name: '重新读取' })).toBeNull();
    expectExact13TablesAndGenerationEqual(await snapshotDb(), restoredSnapshot);
  });

  // =========================================================================
  // GROUP D: P1-NEW-1 (NB-13a–NB-13l) — Deferred foreground refresh across
  //          nested AbandonSessionSheet open/cancel/confirm/external-resolve
  // =========================================================================

  it('NB-13a: exact original counterexample — open confirm A, other tab abandons B & removes A1 member, focus, cancel A, immediately click stale switch/resume/abandon -> 0 writes, 13-table zero diff, list converges', async () => {
    const { bookA, banana, today, spellingB } = await seedTwoBooksWithSpellingAndConsolidation();
    // Create second active spelling session A1 on bookA (banana) so we have A, A1, B!
    vi.setSystemTime(new Date(2026, 11, 25, 10, 2, 0));
    await startSpellingSession(
      {
        requestId: createSpellingRequestId(),
        wordbookId: bookA.id,
        studyDate: today,
        prompt: 'dictation',
        selection: 'manual',
        wordIds: [banana],
      },
      0,
    );

    renderApp('/spelling');
    fireEvent.click(await screen.findByRole('button', { name: '管理未完成练习' }));
    const sheet = await screen.findByRole('dialog', { name: '管理未完成拼写练习' });
    await within(sheet).findByText('共 3 轮未完成练习');

    // Open AbandonSessionSheet on A (or A1 — pick the first bookA row)
    const rows = within(sheet).getAllByRole('listitem');
    const rowA = rows.find((li) => li.textContent?.includes('中文释义拼写'))!;
    fireEvent.click(within(rowA).getByRole('button', { name: '放弃此轮' }));
    const confirmDialog = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    await within(confirmDialog).findByRole('button', { name: '确认放弃' });

    // Other tab abandons B (non-active book) AND removes banana (A1's member) from bookA
    const prevB = await previewAbandonSession({
      kind: 'spelling',
      sessionId: spellingB.id,
      expectedGeneration: 0,
    });
    await abandonSpellingSession(
      {
        kind: 'spelling',
        sessionId: spellingB.id,
        confirmation: prevB.confirmation,
        confirmed: true,
      },
      0,
    );
    await removeWordbookWords(bookA.id, [banana], 0);
    const baselineAfterOtherTab = await snapshotDb();

    const setActiveSpy = vi.spyOn(wordbooksService, 'setActiveWordbook');
    const resumeSpellingSpy = vi.spyOn(spellingSessionsService, 'resumeSpellingSession');
    const abandonSpellingSpy = vi.spyOn(sessionAbandonService, 'abandonSpellingSession');
    const abandonConsSpy = vi.spyOn(sessionAbandonService, 'abandonConsolidationSession');
    const listSpy = vi.spyOn(sessionAbandonService, 'listUnfinishedSpellingSessions');

    // Return to page while confirm A is open -> focus fires!
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });

    // Cancel confirm A AND immediately in the same tick click stale switch, resume, and abandon!
    const staleSwitchBtn = within(sheet).getByRole('button', { name: '切换至「词本乙」' });
    const staleResumeBtns = within(sheet).getAllByRole('button', { name: '继续练习' });
    const staleAbandonBtn = within(sheet).getAllByRole('button', { name: '放弃此轮' })[0];
    const cancelBtn = within(confirmDialog).getByRole('button', { name: '取消' });

    act(() => {
      fireEvent.click(cancelBtn);
      fireEvent.click(staleSwitchBtn);
      for (const btn of staleResumeBtns) {
        fireEvent.click(btn);
      }
      fireEvent.click(staleAbandonBtn);
    });

    // Synchronously blocked with ZERO writes and NO reopened confirm dialog
    expect(setActiveSpy).toHaveBeenCalledTimes(0);
    expect(resumeSpellingSpy).toHaveBeenCalledTimes(0);
    expect(abandonSpellingSpy).toHaveBeenCalledTimes(0);
    expect(abandonConsSpy).toHaveBeenCalledTimes(0);
    expect(screen.queryByRole('dialog', { name: '放弃这轮拼写练习？' })).toBeNull();

    // Deferred refresh runs exactly once and converges to 2 sessions (B gone, A1 no-pending-words, A still ready)
    await within(sheet).findByText('共 2 轮未完成练习');
    await within(sheet).findByText('无可继续单词');
    expect(within(sheet).queryByRole('button', { name: '切换至「词本乙」' })).toBeNull();
    expect(within(sheet).getAllByRole('button', { name: '继续练习' })).toHaveLength(1);
    expect(listSpy).toHaveBeenCalledTimes(1);

    // Zero writes across all 13 user logical tables + runtimeState4.generation
    expect(setActiveSpy).toHaveBeenCalledTimes(0);
    expect(resumeSpellingSpy).toHaveBeenCalledTimes(0);
    expect(abandonSpellingSpy).toHaveBeenCalledTimes(0);
    expectExact13TablesAndGenerationEqual(await snapshotDb(), baselineAfterOtherTab);
  });

  it('NB-13b: consolidation counterpart — focus during confirm A then cancel blocks stale switch, resume, and reopen abandon with 0 writes and converges list', async () => {
    const { bookA, apple, consolidationB } = await seedTwoBooksWithSpellingAndConsolidation();

    renderApp('/consolidation');
    fireEvent.click(await screen.findByRole('button', { name: '管理未完成练习' }));
    const sheet = await screen.findByRole('dialog', { name: '管理未完成今日巩固' });
    await within(sheet).findByText('共 2 轮未完成练习');

    // Open confirm on consolidation A (current book)
    const rowA = within(sheet)
      .getAllByRole('listitem')
      .find((li) => li.textContent?.includes('当前词本'))!;
    fireEvent.click(within(rowA).getByRole('button', { name: '放弃此轮' }));
    const confirmDialog = await screen.findByRole('dialog', { name: '放弃这轮今日巩固？' });
    await within(confirmDialog).findByRole('button', { name: '确认放弃' });

    // Other tab abandons consolidation B and removes apple from bookA
    const prevB = await previewAbandonSession({
      kind: 'consolidation',
      sessionId: consolidationB.id,
      expectedGeneration: 0,
    });
    await abandonConsolidationSession(
      {
        kind: 'consolidation',
        sessionId: consolidationB.id,
        confirmation: prevB.confirmation,
        confirmed: true,
      },
      0,
    );
    await removeWordbookWords(bookA.id, [apple], 0);
    const baseline = await snapshotDb();

    const setActiveSpy = vi.spyOn(wordbooksService, 'setActiveWordbook');
    const getConsSpy = vi.spyOn(consolidationSessionsService, 'getConsolidationSession');
    const resumeConsSpy = vi.spyOn(consolidationSessionsService, 'resumeConsolidationSession');
    const abandonConsSpy = vi.spyOn(sessionAbandonService, 'abandonConsolidationSession');
    const listConsSpy = vi.spyOn(sessionAbandonService, 'listUnfinishedConsolidationSessions');

    act(() => {
      window.dispatchEvent(new Event('focus'));
    });

    const staleSwitch = within(sheet).getByRole('button', { name: '切换至「词本乙」' });
    const staleResume = within(sheet).getByRole('button', { name: '继续练习' });
    const staleAbandon = within(sheet).getAllByRole('button', { name: '放弃此轮' })[0];
    const cancelBtn = within(confirmDialog).getByRole('button', { name: '取消' });

    act(() => {
      fireEvent.click(cancelBtn);
      fireEvent.click(staleSwitch);
      fireEvent.click(staleResume);
      fireEvent.click(staleAbandon);
    });

    expect(setActiveSpy).toHaveBeenCalledTimes(0);
    expect(getConsSpy).toHaveBeenCalledTimes(0);
    expect(resumeConsSpy).toHaveBeenCalledTimes(0);
    expect(abandonConsSpy).toHaveBeenCalledTimes(0);
    expect(screen.queryByRole('dialog', { name: '放弃这轮今日巩固？' })).toBeNull();

    await within(sheet).findByText('共 1 轮未完成练习');
    await within(sheet).findByText('无有效待办');
    expect(within(sheet).queryByRole('button', { name: '切换至「词本乙」' })).toBeNull();
    expect(within(sheet).queryByRole('button', { name: '继续练习' })).toBeNull();
    expect(listConsSpy).toHaveBeenCalledTimes(1);
    expectExact13TablesAndGenerationEqual(await snapshotDb(), baseline);
  });

  it('NB-13c, NB-13d, NB-13g: focus/pageshow/visible visibilitychange each trigger 1 coalesced refresh on cancel; hidden visibilitychange & no-event cancel perform 0 extra reads and allow immediate action', async () => {
    await seedTwoBooksWithSpellingAndConsolidation();

    renderApp('/spelling');
    fireEvent.click(await screen.findByRole('button', { name: '管理未完成练习' }));
    const sheet = await screen.findByRole('dialog', { name: '管理未完成拼写练习' });
    await within(sheet).findByText('共 2 轮未完成练习');

    const before = await snapshotDb();
    const listSpy = vi.spyOn(sessionAbandonService, 'listUnfinishedSpellingSessions');
    const setActiveSpy = vi.spyOn(wordbooksService, 'setActiveWordbook');

    // NB-13g: Open confirm -> NO foreground event -> cancel -> 0 extra list reads & immediate reopen works!
    fireEvent.click(within(sheet).getAllByRole('button', { name: '放弃此轮' })[0]);
    let confirm = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    await within(confirm).findByRole('button', { name: '确认放弃' });
    fireEvent.click(within(confirm).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '放弃这轮拼写练习？' })).toBeNull());
    expect(listSpy).toHaveBeenCalledTimes(0);

    // Immediately reopen confirm (zero delay, zero extra read)
    fireEvent.click(within(sheet).getAllByRole('button', { name: '放弃此轮' })[0]);
    confirm = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    await within(confirm).findByRole('button', { name: '确认放弃' });
    expect(listSpy).toHaveBeenCalledTimes(0);

    // NB-13c (hidden): visibilitychange with document.hidden === true must NOT trigger refresh on cancel
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    fireEvent.click(within(confirm).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '放弃这轮拼写练习？' })).toBeNull());
    expect(listSpy).toHaveBeenCalledTimes(0);

    // NB-13c (pageshow): triggers exactly 1 refresh on cancel and blocks same-tick click
    fireEvent.click(within(sheet).getAllByRole('button', { name: '放弃此轮' })[0]);
    confirm = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    await within(confirm).findByRole('button', { name: '确认放弃' });
    act(() => {
      window.dispatchEvent(new Event('pageshow'));
      fireEvent.click(within(confirm).getByRole('button', { name: '取消' }));
      fireEvent.click(within(sheet).getByRole('button', { name: '切换至「词本乙」' }));
    });
    await waitFor(() => expect(listSpy).toHaveBeenCalledTimes(1));
    await within(sheet).findByRole('button', { name: '刷新' });
    await waitFor(() =>
      expect((within(sheet).getAllByRole('button', { name: '放弃此轮' })[0] as HTMLButtonElement).disabled).toBe(false),
    );
    expect(setActiveSpy).toHaveBeenCalledTimes(0);

    // NB-13c (visible visibilitychange): triggers exactly 1 refresh on cancel and blocks same-tick click
    fireEvent.click(within(sheet).getAllByRole('button', { name: '放弃此轮' })[0]);
    confirm = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    await within(confirm).findByRole('button', { name: '确认放弃' });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      fireEvent.click(within(confirm).getByRole('button', { name: '取消' }));
      fireEvent.click(within(sheet).getByRole('button', { name: '切换至「词本乙」' }));
    });
    await waitFor(() => expect(listSpy).toHaveBeenCalledTimes(2));
    await within(sheet).findByRole('button', { name: '刷新' });
    await waitFor(() =>
      expect((within(sheet).getAllByRole('button', { name: '放弃此轮' })[0] as HTMLButtonElement).disabled).toBe(false),
    );
    expect(setActiveSpy).toHaveBeenCalledTimes(0);

    // NB-13d: 5 burst foreground events during confirm -> coalesced into strictly 1 refresh on cancel!
    fireEvent.click(within(sheet).getAllByRole('button', { name: '放弃此轮' })[0]);
    confirm = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    await within(confirm).findByRole('button', { name: '确认放弃' });
    act(() => {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('pageshow'));
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('pageshow'));
    });
    fireEvent.click(within(confirm).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(listSpy).toHaveBeenCalledTimes(3));
    await within(sheet).findByRole('button', { name: '刷新' });
    // Flush microtasks to verify no duplicate 4th read fires
    await act(async () => {
      await Promise.resolve();
    });
    expect(listSpy).toHaveBeenCalledTimes(3);
    expectExact13TablesAndGenerationEqual(await snapshotDb(), before);
  });

  it('NB-13e, NB-13f: pending post-cancel refresh disables & blocks all stale actions until resolved; failed post-cancel refresh hides stale actions and recovers via read-only retry', async () => {
    const { spellingB } = await seedTwoBooksWithSpellingAndConsolidation();

    renderApp('/spelling');
    fireEvent.click(await screen.findByRole('button', { name: '管理未完成练习' }));
    const sheet = await screen.findByRole('dialog', { name: '管理未完成拼写练习' });
    await within(sheet).findByText('共 2 轮未完成练习');

    // Open confirm A
    fireEvent.click(within(sheet).getAllByRole('button', { name: '放弃此轮' })[0]);
    const confirm = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    await within(confirm).findByRole('button', { name: '确认放弃' });

    // Other tab abandons B
    const prevB = await previewAbandonSession({
      kind: 'spelling',
      sessionId: spellingB.id,
      expectedGeneration: 0,
    });
    await abandonSpellingSession(
      { kind: 'spelling', sessionId: spellingB.id, confirmation: prevB.confirmation, confirmed: true },
      0,
    );
    const baseline = await snapshotDb();

    const realList = sessionAbandonService.listUnfinishedSpellingSessions;
    const pendingPostCancel = deferred<Awaited<ReturnType<typeof realList>>>();
    const listSpy = vi
      .spyOn(sessionAbandonService, 'listUnfinishedSpellingSessions')
      .mockImplementationOnce(() => pendingPostCancel.promise);
    const setActiveSpy = vi.spyOn(wordbooksService, 'setActiveWordbook');
    const resumeSpy = vi.spyOn(spellingSessionsService, 'resumeSpellingSession');
    const abandonSpy = vi.spyOn(sessionAbandonService, 'abandonSpellingSession');

    // NB-13e: focus during confirm, then cancel -> refresh hangs pending; all old buttons disabled & blocked
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    fireEvent.click(within(confirm).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '放弃这轮拼写练习？' })).toBeNull());
    await waitFor(() => expect(listSpy).toHaveBeenCalledTimes(1));

    const switchBtn = within(sheet).getByRole('button', { name: '切换至「词本乙」' }) as HTMLButtonElement;
    const resumeBtn = within(sheet).getByRole('button', { name: '继续练习' }) as HTMLButtonElement;
    const abandonBtn = within(sheet).getAllByRole('button', { name: '放弃此轮' })[0] as HTMLButtonElement;
    expect(switchBtn.disabled).toBe(true);
    expect(resumeBtn.disabled).toBe(true);
    expect(abandonBtn.disabled).toBe(true);
    fireEvent.click(switchBtn);
    fireEvent.click(resumeBtn);
    fireEvent.click(abandonBtn);
    expect(setActiveSpy).toHaveBeenCalledTimes(0);
    expect(resumeSpy).toHaveBeenCalledTimes(0);
    expect(abandonSpy).toHaveBeenCalledTimes(0);
    expect(screen.queryByRole('dialog', { name: '放弃这轮拼写练习？' })).toBeNull();

    // NB-13f: Reject pending post-cancel refresh -> stale buttons disappear, only read-only「重新读取」remains
    await act(async () => {
      pendingPostCancel.reject(new Error('post-cancel-refresh-failed'));
      await Promise.resolve();
    });
    await within(sheet).findByText(/读取未完成轮次失败/);
    expect(within(sheet).queryByRole('button', { name: '切换至「词本乙」' })).toBeNull();
    expect(within(sheet).queryByRole('button', { name: '继续练习' })).toBeNull();
    expect(within(sheet).queryByRole('button', { name: '放弃此轮' })).toBeNull();

    // Manual read-only retry succeeds -> converges to latest 1 session and allows legal action
    listSpy.mockImplementation(realList);
    fireEvent.click(within(sheet).getByRole('button', { name: '重新读取' }));
    await within(sheet).findByText('共 1 轮未完成练习');
    expect(within(sheet).queryByRole('button', { name: '切换至「词本乙」' })).toBeNull();
    const legalAbandon = within(sheet).getByRole('button', { name: '放弃此轮' }) as HTMLButtonElement;
    expect(legalAbandon.disabled).toBe(false);
    fireEvent.click(legalAbandon);
    const legalConfirm = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    await within(legalConfirm).findByRole('button', { name: '确认放弃' });
    expectExact13TablesAndGenerationEqual(await snapshotDb(), baseline);
  });

  it('NB-13h, NB-13i: handleAfterAbandon covering prior focus causes 0 duplicate reads on close; new focus + DB change DURING handleAfterAbandon triggers 1 trailing refresh so list converges', async () => {
    const { bookA, banana, today, spellingB } = await seedTwoBooksWithSpellingAndConsolidation();
    vi.setSystemTime(new Date(2026, 11, 25, 10, 2, 0));
    await startSpellingSession(
      {
        requestId: createSpellingRequestId(),
        wordbookId: bookA.id,
        studyDate: today,
        prompt: 'dictation',
        selection: 'manual',
        wordIds: [banana],
      },
      0,
    );

    renderApp('/spelling');
    fireEvent.click(await screen.findByRole('button', { name: '管理未完成练习' }));
    const sheet = await screen.findByRole('dialog', { name: '管理未完成拼写练习' });
    await within(sheet).findByText('共 3 轮未完成练习');

    // NB-13h: Focus during confirm -> user confirms & abandons first session -> handleAfterAbandon covers demand -> 0 duplicate reads on close!
    const realList = sessionAbandonService.listUnfinishedSpellingSessions;
    const listSpy = vi.spyOn(sessionAbandonService, 'listUnfinishedSpellingSessions');
    const rowA1 = within(sheet)
      .getAllByRole('listitem')
      .find((li) => li.textContent?.includes('英文听写') && li.textContent?.includes('当前词本'))!;
    fireEvent.click(within(rowA1).getByRole('button', { name: '放弃此轮' }));
    let confirm = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    const confirmBtn1 = await within(confirm).findByRole('button', { name: '确认放弃' });
    await waitFor(() => expect((confirmBtn1 as HTMLButtonElement).disabled).toBe(false));

    // Focus while confirm is open -> AbandonSessionSheet re-verifies preview, demand seq increments
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() =>
      expect((within(confirm).getByRole('button', { name: '确认放弃' }) as HTMLButtonElement).disabled).toBe(false),
    );
    const beforeAbandon1 = await snapshotDb();

    fireEvent.click(within(confirm).getByRole('button', { name: '确认放弃' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '放弃这轮拼写练习？' })).toBeNull());
    await within(sheet).findByText('共 2 轮未完成练习');
    await act(async () => {
      await Promise.resolve();
    });
    // Strictly 1 list reload (handleAfterAbandon), ZERO duplicate reload on handleCloseAbandon!
    expect(listSpy).toHaveBeenCalledTimes(1);

    // Verify only the single abandoned session row changed across all 13 tables + generation
    const afterAbandon1 = await snapshotDb();
    expect(afterAbandon1.generation).toBe(beforeAbandon1.generation);
    for (const tableName of userTableNames) {
      if (tableName === 'learningSessions') continue;
      expect(afterAbandon1.tables[tableName]).toEqual(beforeAbandon1.tables[tableName]);
    }

    // NB-13i: Defer handleAfterAbandon reload for session A; while that reload is IN FLIGHT,
    // another tab abandons B AND focus fires -> trailing reload MUST run after confirm closes!
    listSpy.mockClear();
    const staleAfterAbandonGate = deferred<Awaited<ReturnType<typeof realList>>>();
    let holdNextList = false;
    listSpy.mockImplementation((gen) => {
      if (holdNextList) {
        holdNextList = false;
        return staleAfterAbandonGate.promise;
      }
      return realList(gen);
    });

    const rowA = within(sheet)
      .getAllByRole('listitem')
      .find((li) => li.textContent?.includes('当前词本'))!;
    fireEvent.click(within(rowA).getByRole('button', { name: '放弃此轮' }));
    confirm = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    const confirmBtn2 = await within(confirm).findByRole('button', { name: '确认放弃' });
    await waitFor(() => expect((confirmBtn2 as HTMLButtonElement).disabled).toBe(false));

    holdNextList = true;
    fireEvent.click(confirmBtn2);
    // Wait until handleAfterAbandon starts its deferred list reload
    await waitFor(() => expect(listSpy).toHaveBeenCalledTimes(1));

    // Capture the pre-B-abandon list snapshot (still includes B!)
    const snapshotStillContainingB = await realList(0);
    expect(snapshotStillContainingB.sessions.some((s) => s.sessionId === spellingB.id)).toBe(true);

    // NOW while handleAfterAbandon's reload is STILL in flight: another tab abandons B AND focus fires!
    const prevB = await previewAbandonSession({
      kind: 'spelling',
      sessionId: spellingB.id,
      expectedGeneration: 0,
    });
    await abandonSpellingSession(
      { kind: 'spelling', sessionId: spellingB.id, confirmation: prevB.confirmation, confirmed: true },
      0,
    );
    const baselineAfterB = await snapshotDb();
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });

    // Resolve stale handleAfterAbandon reload (still containing B) -> confirm closes -> trailing reload MUST run!
    await act(async () => {
      staleAfterAbandonGate.resolve(snapshotStillContainingB);
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '放弃这轮拼写练习？' })).toBeNull());
    // Trailing reload fires (call #2) and converges to 0 unfinished sessions!
    await waitFor(() => expect(listSpy).toHaveBeenCalledTimes(2));
    await within(sheet).findByText('当前没有未完成的练习轮次');
    expectExact13TablesAndGenerationEqual(await snapshotDb(), baselineAfterB);
  });

  it('NB-13j, NB-13k: onSessionResolvedExternally with concurrent other-session changes converges with 0 extra writes & no permanent lock; full restore after confirm-time focus locks terminal state permanently', async () => {
    const { spellingA, spellingB } = await seedTwoBooksWithSpellingAndConsolidation();
    const backup = await exportBackup();

    renderApp('/spelling');
    fireEvent.click(await screen.findByRole('button', { name: '管理未完成练习' }));
    const sheet = await screen.findByRole('dialog', { name: '管理未完成拼写练习' });
    await within(sheet).findByText('共 2 轮未完成练习');

    // NB-13j: Open confirm A; other tab abandons BOTH A and B; trigger focus -> onSessionResolvedExternally!
    const rowA = within(sheet)
      .getAllByRole('listitem')
      .find((li) => li.textContent?.includes('当前词本'))!;
    fireEvent.click(within(rowA).getByRole('button', { name: '放弃此轮' }));
    const confirm = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    await within(confirm).findByRole('button', { name: '确认放弃' });

    const prevA = await previewAbandonSession({ kind: 'spelling', sessionId: spellingA.id, expectedGeneration: 0 });
    await abandonSpellingSession(
      { kind: 'spelling', sessionId: spellingA.id, confirmation: prevA.confirmation, confirmed: true },
      0,
    );
    const prevB = await previewAbandonSession({ kind: 'spelling', sessionId: spellingB.id, expectedGeneration: 0 });
    await abandonSpellingSession(
      { kind: 'spelling', sessionId: spellingB.id, confirmation: prevB.confirmation, confirmed: true },
      0,
    );
    const baselineAfterExternal = await snapshotDb();
    const abandonSpy = vi.spyOn(sessionAbandonService, 'abandonSpellingSession');

    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await within(confirm).findByText(/该轮次已被放弃/);
    fireEvent.click(within(confirm).getAllByRole('button', { name: '关闭' })[1]);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '放弃这轮拼写练习？' })).toBeNull());
    await within(sheet).findByText('当前没有未完成的练习轮次');
    expect(abandonSpy).toHaveBeenCalledTimes(0);
    expectExact13TablesAndGenerationEqual(await snapshotDb(), baselineAfterExternal);

    // Close and reset DB to test NB-13k cleanly (foreground event during confirm + full restore G0->G1)
    cleanup();
    await resetDb();
    await seedTwoBooksWithSpellingAndConsolidation();
    const backup2 = await exportBackup();

    renderApp('/spelling');
    fireEvent.click(await screen.findByRole('button', { name: '管理未完成练习' }));
    const sheet2 = await screen.findByRole('dialog', { name: '管理未完成拼写练习' });
    await within(sheet2).findByText('共 2 轮未完成练习');

    fireEvent.click(within(sheet2).getAllByRole('button', { name: '放弃此轮' })[0]);
    const confirm2 = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    await within(confirm2).findByRole('button', { name: '确认放弃' });

    // Defer AbandonSessionSheet's focus preview so user cancels confirm BEFORE confirm hits generation-changed,
    // exercising UnfinishedSessionsSheet's post-cancel refresh hitting generation-changed directly!
    const holdPreview = deferred<Awaited<ReturnType<typeof previewAbandonSession>>>();
    vi.spyOn(sessionAbandonService, 'previewAbandonSession').mockImplementationOnce(() => holdPreview.promise);

    // Full restore advances DB generation 0 -> 1, then focus fires during confirm
    const prepared = await prepareRestore(await validateBackup(backup2.text));
    expect(await restoreBackup(prepared, true)).toMatchObject({ status: 'restored' });
    const afterRestore = await snapshotDb();
    expect(afterRestore.generation).toBe(1);

    const setActiveSpy = vi.spyOn(wordbooksService, 'setActiveWordbook');
    act(() => {
      window.dispatchEvent(new Event('focus'));
      fireEvent.click(within(confirm2).getByRole('button', { name: '取消' }));
      fireEvent.click(within(sheet2).getByRole('button', { name: '切换至「词本乙」' }));
    });

    await within(sheet2).findByRole('button', { name: '重新打开首页' });
    expect(setActiveSpy).toHaveBeenCalledTimes(0);

    // Subsequent focus events MUST NOT overwrite terminal generation-changed state
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(within(sheet2).getByRole('button', { name: '重新打开首页' })).toBeTruthy();
    expectExact13TablesAndGenerationEqual(await snapshotDb(), afterRestore);
    // Avoid unused variable warning on initial backup snapshot
    expect(backup.text.length).toBeGreaterThan(0);
  });

  it('NB-13l: close/reopen, kind switch, late stale post-cancel refresh & StrictMode lifecycle isolation never stick refreshing/disabled or pollute new session', async () => {
    await seedTwoBooksWithSpellingAndConsolidation();
    const realSpellingList = sessionAbandonService.listUnfinishedSpellingSessions;

    function LifecycleHarness() {
      const [open, setOpen] = useState(true);
      const [kind, setKind] = useState<'spelling' | 'consolidation'>('spelling');
      return (
        <StrictMode>
          <ToastProvider>
            <DataGenerationProvider restored={false}>
              <button type="button" onClick={() => setOpen((v) => !v)}>
                toggle-open
              </button>
              <button
                type="button"
                onClick={() => setKind((k) => (k === 'spelling' ? 'consolidation' : 'spelling'))}
              >
                toggle-kind
              </button>
              <UnfinishedSessionsSheet
                open={open}
                kind={kind}
                expectedGeneration={0}
                onClose={() => setOpen(false)}
              />
            </DataGenerationProvider>
          </ToastProvider>
        </StrictMode>
      );
    }

    render(<LifecycleHarness />);
    const sheet = await screen.findByRole('dialog', { name: '管理未完成拼写练习' });
    await within(sheet).findByText('共 2 轮未完成练习');

    // Open confirm, fire focus, then arm a deferred post-cancel refresh
    fireEvent.click(within(sheet).getAllByRole('button', { name: '放弃此轮' })[0]);
    const confirm = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    await within(confirm).findByRole('button', { name: '确认放弃' });

    const stalePostCancel = deferred<Awaited<ReturnType<typeof realSpellingList>>>();
    const listSpy = vi
      .spyOn(sessionAbandonService, 'listUnfinishedSpellingSessions')
      .mockImplementationOnce(() => stalePostCancel.promise);

    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    fireEvent.click(within(confirm).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(listSpy).toHaveBeenCalledTimes(1));

    // Switch kind to consolidation WHILE stalePostCancel is still pending!
    fireEvent.click(screen.getByRole('button', { name: 'toggle-kind' }));
    const consSheet = await screen.findByRole('dialog', { name: '管理未完成今日巩固' });
    await within(consSheet).findByText('共 2 轮未完成练习');

    // Late reject of stale spelling post-cancel refresh must NOT pollute consolidation sheet!
    await act(async () => {
      stalePostCancel.reject(new Error('stale-spelling-post-cancel-error'));
      await Promise.resolve();
    });
    expect(within(consSheet).queryByText(/读取未完成轮次失败/)).toBeNull();
    expect(within(consSheet).getByText('共 2 轮未完成练习')).toBeTruthy();

    // Close and reopen consolidation sheet cleanly -> no stuck refreshing or disabled buttons
    fireEvent.click(screen.getByRole('button', { name: 'toggle-open' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '管理未完成今日巩固' })).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'toggle-open' }));
    const reopenedCons = await screen.findByRole('dialog', { name: '管理未完成今日巩固' });
    await within(reopenedCons).findByText('共 2 轮未完成练习');
    await waitFor(() =>
      expect(
        (within(reopenedCons).getAllByRole('button', { name: '放弃此轮' })[0] as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    expect(within(reopenedCons).getByRole('button', { name: '刷新' })).toBeTruthy();
  });
});
