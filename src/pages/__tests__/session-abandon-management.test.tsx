// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../components/Toast';
import { userStore, userTableNames } from '../../db/database';
import { db } from '../../db/instance';
import { DataGenerationProvider } from '../../hooks/useDataGeneration';
import { DictionaryProvider } from '../../hooks/useDictionaryStatus';
import { SettingsProvider } from '../../hooks/useSettings';
import { WordbooksProvider } from '../../hooks/useWordbooks';
import { studyDateAt } from '../../lib/study-day';
import { createWordId } from '../../lib/word-identity';
import {
  rateConsolidation,
  startConsolidationSession,
} from '../../services/consolidation-sessions';
import { readDataGeneration } from '../../services/data-generation';
import { saveCustomWord } from '../../services/dictionary';
import { rateRecall, startSelectedRecallSession } from '../../services/recall-sessions';
import * as sessionAbandonService from '../../services/session-abandon';
import {
  createSpellingRequestId,
  startSpellingSession,
  submitSpellingAnswer,
  updateDailySpellingPlan,
} from '../../services/spelling-sessions';
import { importWords } from '../../services/word-import';
import {
  createWordbook,
  deleteWordbook,
  removeWordbookWords,
  setActiveWordbook,
} from '../../services/wordbooks';
import type { LearningSession } from '../../types';
import { ConsolidationPage } from '../ConsolidationPage';
import { ConsolidationRoundPage } from '../ConsolidationRoundPage';
import { HomePage } from '../HomePage';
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
                  <Route path="/" element={<HomePage />} />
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

function assertOnlySingleTableRowChanged(
  before: Awaited<ReturnType<typeof snapshotDb>>,
  after: Awaited<ReturnType<typeof snapshotDb>>,
  targetTable: 'learningSessions' | 'consolidationSessions',
  sessionId: string,
) {
  expect(after.generation).toBe(before.generation);
  for (const name of userTableNames) {
    if (name !== targetTable) {
      expect(after.tables[name]).toEqual(before.tables[name]);
    } else {
      const beforeOther = (before.tables[name] as Array<{ id: string }>).filter(r => r.id !== sessionId);
      const afterOther = (after.tables[name] as Array<{ id: string }>).filter(r => r.id !== sessionId);
      expect(afterOther).toEqual(beforeOther);
    }
  }
}

describe('8C-2b Management Lists, Availability, Read-Only Browsing & Foregrounds (CE-1..CE-6, CE-22..CE-25, CE-43)', () => {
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
  });

  it('CE-1, CE-2, CE-4, CE-6: spelling management lists active, non-active, past, deleted, no-pending, quota-reached, allWordbooks & legacy sessions; open/cancel/Escape are strictly zero-write', async () => {
    const day1 = '2026-12-24';
    const day2 = '2026-12-25';
    vi.setSystemTime(new Date(2026, 11, 24, 10, 0, 0));

    const bookA = await createWordbook('主词本A', 0);
    const bookB = await createWordbook('副词本B', 0);
    const bookDel = await createWordbook('待删除词本C', 0);
    await saveCustomWord({ word: 'apple', translation: '苹果', definition: '', phonetic: '', partOfSpeech: '' }, undefined, 0);
    await saveCustomWord({ word: 'banana', translation: '香蕉', definition: '', phonetic: '', partOfSpeech: '' }, undefined, 0);
    await saveCustomWord({ word: 'cherry', translation: '樱桃', definition: '', phonetic: '', partOfSpeech: '' }, undefined, 0);
    await saveCustomWord({ word: 'date', translation: '枣子', definition: '', phonetic: '', partOfSpeech: '' }, undefined, 0);
    await importWords(bookA.id, ['apple', 'banana', 'cherry', 'date'], undefined, 0);
    await importWords(bookB.id, ['apple', 'banana'], undefined, 0);
    await importWords(bookDel.id, ['apple'], undefined, 0);

    const apple = createWordId('apple');
    const banana = createWordId('banana');
    const cherry = createWordId('cherry');
    const date = createWordId('date');

    // Past-day manual session in bookA (scored 1, 1 remaining)
    const pastManual = await startSpellingSession(
      { requestId: createSpellingRequestId(), wordbookId: bookA.id, studyDate: day1, prompt: 'translation', selection: 'manual', wordIds: [apple, banana] },
      0,
    );
    if (pastManual?.state !== 'ready') throw new Error('expected pastManual ready');
    await submitSpellingAnswer(
      { sessionId: pastManual.session.id, operationId: pastManual.current.operationId, answer: 'apple', activeDurationMs: 500 },
      0,
    );

    // Session in bookB (will be non-active when active is bookA)
    await setActiveWordbook(bookB.id, 0);
    const otherBookSession = await startSpellingSession(
      { requestId: createSpellingRequestId(), wordbookId: bookB.id, studyDate: day1, prompt: 'dictation', selection: 'manual', wordIds: [apple, banana] },
      0,
    );
    if (otherBookSession?.state !== 'ready') throw new Error('expected otherBookSession ready');

    // Session in bookDel then delete bookDel
    await setActiveWordbook(bookDel.id, 0);
    const deletedBookSession = await startSpellingSession(
      { requestId: createSpellingRequestId(), wordbookId: bookDel.id, studyDate: day1, prompt: 'translation', selection: 'manual', wordIds: [apple] },
      0,
    );
    if (deletedBookSession?.state !== 'ready') throw new Error('expected deletedBookSession ready');
    await deleteWordbook(bookDel.id, 0);

    // Advance to day2 on bookA
    vi.setSystemTime(new Date(2026, 11, 25, 10, 0, 0));
    await setActiveWordbook(bookA.id, 0);

    // Quota-reached daily session (target=1, complete 1 word via another daily session or score 1 of 2)
    await updateDailySpellingPlan(1, day2, 0);
    const dailySession = await startSpellingSession(
      { requestId: createSpellingRequestId(), wordbookId: bookA.id, studyDate: day2, prompt: 'translation', selection: 'daily' },
      0,
    );
    // Re-insert a second word into dailySession queue via an active daily session with 2 words where 1 is scored -> quota reached
    if (dailySession?.state !== 'ready') throw new Error('expected daily ready');
    await updateDailySpellingPlan(2, day2, 0);
    const dailyTwo = await startSpellingSession(
      { requestId: createSpellingRequestId(), wordbookId: bookA.id, studyDate: day2, prompt: 'translation', selection: 'daily' },
      0,
    );
    if (dailyTwo?.state !== 'ready') throw new Error('expected dailyTwo ready');
    await submitSpellingAnswer(
      { sessionId: dailyTwo.session.id, operationId: dailyTwo.current.operationId, answer: 'cherry', activeDurationMs: 400 },
      0,
    );
    await updateDailySpellingPlan(1, day2, 0); // Now quota 1/1 is exhausted!

    // Session with all remaining members removed -> no-pending-words (still active in DB, NOT completed!)
    const noPendingSession = await startSpellingSession(
      { requestId: createSpellingRequestId(), wordbookId: bookA.id, studyDate: day2, prompt: 'translation', selection: 'manual', wordIds: [date] },
      0,
    );
    if (noPendingSession?.state !== 'ready') throw new Error('expected noPending ready');
    await removeWordbookWords(bookA.id, [date], 0);

    // Legacy allWordbooks session without `spelling` field (inserted directly as historical fixture)
    const legacySession: LearningSession = {
      id: 'legacy-all-books-spelling',
      wordbookId: bookA.id,
      studyDate: day1,
      scope: 'allWordbooks',
      mode: 'spelling',
      spellingMode: 'translation',
      queue: [apple, banana],
      position: 1, // position=1 with 0 spellingReviews -> MUST show 0 real scored, NOT 1!
      status: 'active',
      completedAt: null,
      startedAt: +new Date(2026, 11, 24, 9, 0, 0),
      updatedAt: +new Date(2026, 11, 24, 9, 5, 0),
      activeDurationMs: 0,
    };
    await db.learningSessions.add(legacySession);

    const before = await snapshotDb();

    renderApp('/spelling');
    const manageBtn = await screen.findByRole('button', { name: '管理未完成练习' });
    fireEvent.click(manageBtn);

    const sheet = await screen.findByRole('dialog', { name: '管理未完成拼写练习' });
    await within(sheet).findByText(/共 7 轮未完成练习/);

    // Verify all distinct states are accurately shown without fake counts or hiding deleted/non-active books
    expect(within(sheet).getByText('原单词本已删除')).toBeTruthy();
    expect(within(sheet).getByText('副词本B')).toBeTruthy();
    expect(within(sheet).getByText('其他词本')).toBeTruthy();
    expect(within(sheet).getByText('跨词本')).toBeTruthy();
    expect(within(sheet).getByText(/原轮次未记录范围/)).toBeTruthy();
    expect(within(sheet).getAllByText('无可继续单词').length).toBeGreaterThanOrEqual(1);
    expect(within(sheet).getAllByText('今日额度已用完').length).toBeGreaterThanOrEqual(1);
    // Legacy session has position=1 but 0 persisted reviews -> must display 已真实答 0 次, NOT 1!
    expect(within(sheet).getAllByText(/已真实答 0 次/).length).toBeGreaterThanOrEqual(1);
    // Non-active book shows explicit switch button instead of auto-switching or invalid continue
    expect(within(sheet).getByRole('button', { name: '切换至「副词本B」' })).toBeTruthy();

    // Open abandon preview on deleted-book session -> cancel -> zero writes (CE-6)
    const abandonButtons = within(sheet).getAllByRole('button', { name: '放弃此轮' });
    fireEvent.click(abandonButtons[abandonButtons.length - 1]);
    const confirmSheet = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    await within(confirmSheet).findByText('来源词本：原单词本已删除');
    // Default focus is on safe Cancel button, NOT danger confirm button
    expect(document.activeElement).toBe(within(confirmSheet).getByRole('button', { name: '取消' }));
    fireEvent.click(within(confirmSheet).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '放弃这轮拼写练习？' })).toBeNull());

    // Open again and press Escape -> zero writes (CE-6)
    fireEvent.click(abandonButtons[0]);
    const confirmSheet2 = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    await within(confirmSheet2).findByRole('button', { name: '确认放弃' });
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '放弃这轮拼写练习？' })).toBeNull());

    // Close management sheet with Escape -> strictly zero writes across all 13 tables + generation
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '管理未完成拼写练习' })).toBeNull());
    expect(await snapshotDb()).toEqual(before);

    // Actually abandon the deleted-book session and verify ONLY its single row in learningSessions changes
    fireEvent.click(manageBtn);
    const sheet2 = await screen.findByRole('dialog', { name: '管理未完成拼写练习' });
    await within(sheet2).findByText(/共 7 轮未完成练习/);
    const rows = within(sheet2).getAllByRole('listitem');
    const deletedRow = rows.find(li => li.textContent?.includes('原单词本已删除'));
    expect(deletedRow).toBeTruthy();
    expect(within(deletedRow!).queryByRole('button', { name: '继续练习' })).toBeNull();
    fireEvent.click(within(deletedRow!).getByRole('button', { name: '放弃此轮' }));

    const confirmDel = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    const confirmBtn = await within(confirmDel).findByRole('button', { name: '确认放弃' });
    await waitFor(() => expect((confirmBtn as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(confirmBtn);

    await waitFor(() => expect(screen.queryByRole('dialog', { name: '放弃这轮拼写练习？' })).toBeNull());
    await within(sheet2).findByText(/共 6 轮未完成练习/);

    const after = await snapshotDb();
    assertOnlySingleTableRowChanged(before, after, 'learningSessions', deletedBookSession.session.id);
    const updatedRow = (after.tables.learningSessions as LearningSession[]).find(
      r => r.id === deletedBookSession.session.id,
    );
    expect(updatedRow?.mode).toBe('spelling');
    expect(updatedRow?.status).toBe('abandoned');
    if (updatedRow?.mode === 'spelling' && updatedRow.status === 'abandoned') {
      expect(updatedRow.completedAt).toBeNull();
      expect(updatedRow.abandonedAt).toBeTypeOf('number');
    }
  });

  it('CE-3: management entry stays reachable on SpellingPage and ConsolidationPage even with NO active wordbook', async () => {
    const book = await createWordbook('临时词本', 0);
    await saveCustomWord({ word: 'apple', translation: '苹果', definition: '', phonetic: '', partOfSpeech: '' }, undefined, 0);
    await importWords(book.id, ['apple'], undefined, 0);
    const apple = createWordId('apple');
    const today = studyDateAt(new Date());

    const recall = await startSelectedRecallSession(book.id, [apple], 0);
    if (recall?.state === 'ready') {
      await rateRecall({ sessionId: recall.session.id, operationId: recall.current.operationId, rating: 'Good' }, 0);
    }
    await startSpellingSession(
      { requestId: createSpellingRequestId(), wordbookId: book.id, studyDate: today, prompt: 'dictation', selection: 'manual', wordIds: [apple] },
      0,
    );
    await startConsolidationSession({ wordbookId: book.id, studyDate: today }, 0);

    // Delete the only wordbook -> activeWordbookId is now null!
    await deleteWordbook(book.id, 0);
    const before = await snapshotDb();

    // SpellingPage: no active book, yet management sheet opens and lists the deleted-book session
    const sp = renderApp('/spelling');
    const spManage = await screen.findByRole('button', { name: '管理未完成练习' });
    fireEvent.click(spManage);
    const spSheet = await screen.findByRole('dialog', { name: '管理未完成拼写练习' });
    await within(spSheet).findByText('原单词本已删除');
    sp.unmount();

    // ConsolidationPage: no active book, yet management sheet opens and lists the deleted-book session
    const cs = renderApp('/consolidation');
    const csManage = await screen.findByRole('button', { name: '管理未完成练习' });
    fireEvent.click(csManage);
    const csSheet = await screen.findByRole('dialog', { name: '管理未完成今日巩固' });
    await within(csSheet).findByText('原单词本已删除');
    cs.unmount();

    expect(await snapshotDb()).toEqual(before);
  });

  it('CE-5: consolidation management distinguishes scoredCount vs uniqueScoredWordCount and shows repeating & awaiting-continuation accurately', async () => {
    const book = await createWordbook('巩固区分词本', 0);
    await saveCustomWord({ word: 'apple', translation: '苹果', definition: '', phonetic: '', partOfSpeech: '' }, undefined, 0);
    await importWords(book.id, ['apple'], undefined, 0);
    const apple = createWordId('apple');
    const today = studyDateAt(new Date());

    const recall = await startSelectedRecallSession(book.id, [apple], 0);
    if (recall?.state === 'ready') {
      await rateRecall({ sessionId: recall.session.id, operationId: recall.current.operationId, rating: 'Good' }, 0);
    }

    const cs = await startConsolidationSession({ wordbookId: book.id, studyDate: today }, 0);
    if (cs?.state !== 'ready') throw new Error('expected consolidation ready');
    // Rate the single word Again -> scoredCount=1, uniqueScoredWordCount=1, remainingCount=1, repeatingCount=1, awaitingContinuation=true!
    await rateConsolidation(
      { sessionId: cs.session.id, operationId: cs.current.operationId, rating: 'Again', activeDurationMs: 500 },
      0,
    );

    const before = await snapshotDb();

    renderApp('/consolidation');
    fireEvent.click(await screen.findByRole('button', { name: '管理未完成练习' }));
    const sheet = await screen.findByRole('dialog', { name: '管理未完成今日巩固' });
    await within(sheet).findByText('共 1 轮未完成练习');
    // Must show 实际评分 1 次（已练 1 词）, NOT snapshotCount - remainingCount = 0!
    expect(within(sheet).getByText(/实际评分 1 次（已练 1 词）/)).toBeTruthy();
    expect(within(sheet).getByText(/剩余待办 1 词/)).toBeTruthy();
    expect(within(sheet).getByText(/当前有效待办 1 词/)).toBeTruthy();
    expect(within(sheet).getByText(/重复待办 1 词/)).toBeTruthy();
    expect(within(sheet).getByText('待确认继续')).toBeTruthy();
    // Directly resumable (navigates to round page where user confirms continuation)
    expect(within(sheet).getByRole('button', { name: '继续练习' })).toBeTruthy();

    expect(await snapshotDb()).toEqual(before);
  });

  it('CE-22, CE-23, CE-24, CE-25: focus + confirm same-tick race blocked, A->B->A late isolation, stale finally does not unlock new request, bounded foreground refresh', async () => {
    const book = await createWordbook('并发竞态词本', 0);
    await saveCustomWord({ word: 'apple', translation: '苹果', definition: '', phonetic: '', partOfSpeech: '' }, undefined, 0);
    await saveCustomWord({ word: 'banana', translation: '香蕉', definition: '', phonetic: '', partOfSpeech: '' }, undefined, 0);
    await importWords(book.id, ['apple', 'banana'], undefined, 0);
    const apple = createWordId('apple');
    const banana = createWordId('banana');
    const today = studyDateAt(new Date());

    const sA = await startSpellingSession(
      { requestId: createSpellingRequestId(), wordbookId: book.id, studyDate: today, prompt: 'dictation', selection: 'manual', wordIds: [apple] },
      0,
    );
    const sB = await startSpellingSession(
      { requestId: createSpellingRequestId(), wordbookId: book.id, studyDate: today, prompt: 'translation', selection: 'manual', wordIds: [banana] },
      0,
    );
    if (sA?.state !== 'ready' || sB?.state !== 'ready') throw new Error('expected ready');

    const before = await snapshotDb();

    // CE-25: Burst of focus + pageshow + visibilitychange in same tick coalesces to bounded list queries
    const realList = sessionAbandonService.listUnfinishedSpellingSessions;
    const listSpy = vi.spyOn(sessionAbandonService, 'listUnfinishedSpellingSessions').mockImplementation(realList);

    renderApp('/spelling');
    fireEvent.click(await screen.findByRole('button', { name: '管理未完成练习' }));
    const sheet = await screen.findByRole('dialog', { name: '管理未完成拼写练习' });
    await within(sheet).findByText('共 2 轮未完成练习');
    const countAfterOpen = listSpy.mock.calls.length;
    expect(countAfterOpen).toBe(1);

    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('pageshow'));
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(listSpy.mock.calls.length).toBe(countAfterOpen + 1));
    // Must stay bounded (1 coalesced refresh, NOT 4!)
    expect(listSpy.mock.calls.length).toBe(countAfterOpen + 1);
    // Wait for the coalesced foreground refresh to finish before starting the CE-22 confirmation flow
    // (P1-1 intentionally blocks row actions while a foreground refresh is still in flight).
    await within(sheet).findByRole('button', { name: '刷新' });
    await waitFor(() =>
      expect((within(sheet).getAllByRole('button', { name: '放弃此轮' })[0] as HTMLButtonElement).disabled).toBe(false),
    );
    listSpy.mockRestore();

    // CE-22: focus + confirm click in SAME event loop tick -> 0 abandon writes!
    const realPreview = sessionAbandonService.previewAbandonSession;
    const abandonSpy = vi.spyOn(sessionAbandonService, 'abandonSpellingSession');
    let previewCallIndex = 0;
    const slowRefresh = deferred<Awaited<ReturnType<typeof realPreview>>>();
    const previewSpy = vi.spyOn(sessionAbandonService, 'previewAbandonSession').mockImplementation((req) => {
      previewCallIndex += 1;
      if (previewCallIndex === 2) return slowRefresh.promise;
      return realPreview(req);
    });

    const abandonBtns = within(sheet).getAllByRole('button', { name: '放弃此轮' });
    fireEvent.click(abandonBtns[0]);
    const confirmSheet = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    const confirmBtn = await within(confirmSheet).findByRole('button', { name: '确认放弃' });
    await waitFor(() => expect((confirmBtn as HTMLButtonElement).disabled).toBe(false));

    // Fire focus and click confirm synchronously in the same tick!
    act(() => {
      window.dispatchEvent(new Event('focus'));
      fireEvent.click(confirmBtn);
    });
    expect(abandonSpy).not.toHaveBeenCalled();

    // CE-23 & CE-24: Close A (leaving slowRefresh unresolved), open B, then resolve late A -> must NOT pollute B or release B's lock!
    fireEvent.click(within(confirmSheet).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '放弃这轮拼写练习？' })).toBeNull());
    // P1-NEW-1 (NB-13): the focus event dispatched while confirmSheet was open now triggers a
    // deferred post-cancel list refresh that intentionally blocks row actions until settled.
    await within(sheet).findByRole('button', { name: '刷新' });
    await waitFor(() =>
      expect((within(sheet).getAllByRole('button', { name: '放弃此轮' })[1] as HTMLButtonElement).disabled).toBe(false),
    );

    const slowB = deferred<Awaited<ReturnType<typeof realPreview>>>();
    previewSpy.mockImplementationOnce(() => slowB.promise);
    fireEvent.click(within(sheet).getAllByRole('button', { name: '放弃此轮' })[1]);
    const confirmB = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    await within(confirmB).findByText(/正在核对轮次进度/);

    // Late resolve of A's preview must NOT populate B or enable B's confirm button!
    const realPreviewA = await realPreview({ kind: 'spelling', sessionId: sA.session.id, expectedGeneration: 0 });
    await act(async () => {
      slowRefresh.resolve(realPreviewA);
      await Promise.resolve();
    });
    expect(within(confirmB).queryByRole('button', { name: '确认放弃' })).toBeNull();

    // Now resolve B -> B becomes cleanly ready!
    const realPreviewB = await realPreview({ kind: 'spelling', sessionId: sB.session.id, expectedGeneration: 0 });
    await act(async () => {
      slowB.resolve(realPreviewB);
    });
    await within(confirmB).findByRole('button', { name: '确认放弃' });
    fireEvent.click(within(confirmB).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '放弃这轮拼写练习？' })).toBeNull());

    expect(abandonSpy).not.toHaveBeenCalled();
    expect(await snapshotDb()).toEqual(before);
  });

  it('CE-43: large unfinished list (45 sessions) has zero silent truncation and batches client-side without re-querying DB', async () => {
    const book = await createWordbook('大量轮次词本', 0);
    await saveCustomWord({ word: 'apple', translation: '苹果', definition: '', phonetic: '', partOfSpeech: '' }, undefined, 0);
    await importWords(book.id, ['apple'], undefined, 0);
    const apple = createWordId('apple');
    const today = studyDateAt(new Date());

    const bulkSessions: LearningSession[] = [];
    for (let i = 0; i < 45; i++) {
      bulkSessions.push({
        id: `spelling:bulk-${String(i).padStart(3, '0')}`,
        wordbookId: book.id,
        studyDate: today,
        scope: 'wordbook',
        mode: 'spelling',
        spellingMode: 'dictation',
        queue: [apple],
        position: 0,
        status: 'active',
        completedAt: null,
        startedAt: 1_700_000_000_000 + i * 1000,
        updatedAt: 1_700_000_000_000 + i * 1000,
        activeDurationMs: 0,
        spelling: {
          request: { prompt: 'dictation', selection: 'manual', limit: null, wordIds: [apple] },
          hintsUsed: [],
        },
      });
    }
    await db.learningSessions.bulkAdd(bulkSessions);

    const realList = sessionAbandonService.listUnfinishedSpellingSessions;
    const listSpy = vi.spyOn(sessionAbandonService, 'listUnfinishedSpellingSessions').mockImplementation(realList);

    renderApp('/spelling');
    fireEvent.click(await screen.findByRole('button', { name: '管理未完成练习' }));
    const sheet = await screen.findByRole('dialog', { name: '管理未完成拼写练习' });

    await within(sheet).findByText('共 45 轮未完成练习');
    expect(within(sheet).getAllByRole('listitem')).toHaveLength(20);
    expect(listSpy).toHaveBeenCalledTimes(1);

    // Load next batch purely in memory (0 additional DB queries!)
    fireEvent.click(within(sheet).getByRole('button', { name: /显示更多（已显示 20 \/ 共 45 轮）/ }));
    expect(within(sheet).getAllByRole('listitem')).toHaveLength(40);
    expect(listSpy).toHaveBeenCalledTimes(1);

    fireEvent.click(within(sheet).getByRole('button', { name: /显示更多（已显示 40 \/ 共 45 轮）/ }));
    expect(within(sheet).getAllByRole('listitem')).toHaveLength(45);
    expect(listSpy).toHaveBeenCalledTimes(1);
  });
});
