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
import { saveCustomWord } from '../../services/dictionary';
import { rateRecall, startSelectedRecallSession } from '../../services/recall-sessions';
import * as sessionAbandonService from '../../services/session-abandon';
import {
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

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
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

  it('B1, B2, B4, B7, B8: switching target A->B while A is submitting loads B cleanly; A late resolve does not pollute B or unlock B submission; parent re-render preserves lock; hasAppWrites accurate', async () => {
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
    const gateB = deferred<void>();
    const realAbandon = sessionAbandonService.abandonSpellingSession;
    const abandonSpy = vi
      .spyOn(sessionAbandonService, 'abandonSpellingSession')
      .mockImplementation((input, gen) => {
        if (input.sessionId === sA.id) {
          return trackAppWrite(async () => {
            await gateA.promise;
            return realAbandon(input, gen);
          })();
        }
        if (input.sessionId === sB.id) {
          return trackAppWrite(async () => {
            await gateB.promise;
            return realAbandon(input, gen);
          })();
        }
        return realAbandon(input, gen);
      });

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

    // B2 + B4 + B8: Now resolve A late!
    // Must NOT close B, must NOT call onAbandoned for A, must NOT release B's submit lock,
    // and hasAppWrites() MUST remain true because B is still in flight!
    await act(async () => {
      gateA.resolve();
      await Promise.resolve();
    });
    // Wait until A's DB row is genuinely abandoned
    await waitFor(async () => {
      const rowA = await db.table(userStore('learningSessions')).get(sA.id);
      expect(rowA?.status).toBe('abandoned');
    });
    expect(onAbandoned).toHaveBeenCalledTimes(0);
    expect(onClose).toHaveBeenCalledTimes(0);
    expect(hasAppWrites()).toBe(true);
    expect((within(dialog).getByRole('button', { name: '确认放弃' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: '确认放弃' }));
    expect(abandonSpy).toHaveBeenCalledTimes(2);

    // Now resolve B -> B commits, onAbandoned called once for B, onClose called once, hasAppWrites() becomes false!
    await act(async () => {
      gateB.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(onAbandoned).toHaveBeenCalledTimes(1));
    expect(onAbandoned.mock.calls[0][0].sessionId).toBe(sB.id);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(hasAppWrites()).toBe(false);
    const rowB = await db.table(userStore('learningSessions')).get(sB.id);
    expect(rowB?.status).toBe('abandoned');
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
});
