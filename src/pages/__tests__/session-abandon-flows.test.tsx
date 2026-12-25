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
import { exportBackup, prepareRestore, restoreBackup, validateBackup } from '../../services/backup';
import {
  rateConsolidation,
  startConsolidationSession,
} from '../../services/consolidation-sessions';
import { readDataGeneration } from '../../services/data-generation';
import { saveCustomWord } from '../../services/dictionary';
import { rateRecall, startSelectedRecallSession } from '../../services/recall-sessions';
import * as sessionAbandonService from '../../services/session-abandon';
import {
  abandonConsolidationSession,
  abandonSpellingSession,
  previewAbandonSession,
} from '../../services/session-abandon';
import * as spellingResetService from '../../services/spelling-reset';
import * as spellingSessionsService from '../../services/spelling-sessions';
import {
  createSpellingRequestId,
  getSpellingHint,
  startSpellingSession,
  submitSpellingAnswer,
} from '../../services/spelling-sessions';
import { importWords } from '../../services/word-import';
import {
  createWordbook,
  deleteWordbook,
  removeWordbookWords,
  setActiveWordbook,
} from '../../services/wordbooks';
import { ConsolidationPage } from '../ConsolidationPage';
import { ConsolidationRoundPage } from '../ConsolidationRoundPage';
import { HomePage } from '../HomePage';
import { RecallStudyPage } from '../RecallStudyPage';
import { SpellingPage } from '../SpellingPage';
import { SpellingRoundPage } from '../SpellingRoundPage';
import { WordDetailPage } from '../WordDetailPage';
import { WordbookDetailPage } from '../WordbookDetailPage';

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
                  <Route path="/study/:sessionId" element={<RecallStudyPage />} />
                  <Route path="/spelling" element={<SpellingPage />} />
                  <Route path="/spelling/:sessionId" element={<SpellingRoundPage />} />
                  <Route path="/consolidation" element={<ConsolidationPage />} />
                  <Route path="/consolidation/:sessionId" element={<ConsolidationRoundPage />} />
                  <Route path="/word/:wordId" element={<WordDetailPage />} />
                  <Route path="/books/:bookId" element={<WordbookDetailPage />} />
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

describe('8C-2b Practice Abandon, 8C-1 Reset Linkage, Abandoned History & Nested Modals (CE-26..CE-42, CE-44)', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-25T10:00:00+08:00'));
    await resetDb();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('CE-26, CE-28, CE-29: spelling round preserves draft, hints & operationId on cancel; normal exit preserves checkpoint; confirm abandon blocks further scoring', async () => {
    const book = await createWordbook('拼写练习放弃本', 0);
    await saveCustomWord({ word: 'apple', translation: '苹果', definition: '', phonetic: '', partOfSpeech: '' }, undefined, 0);
    await saveCustomWord({ word: 'banana', translation: '香蕉', definition: '', phonetic: '', partOfSpeech: '' }, undefined, 0);
    await importWords(book.id, ['apple', 'banana'], undefined, 0);
    const apple = createWordId('apple');
    const banana = createWordId('banana');
    const today = studyDateAt(new Date('2026-12-25T10:00:00+08:00'));

    const sp = await startSpellingSession(
      { requestId: createSpellingRequestId(), wordbookId: book.id, studyDate: today, prompt: 'translation', selection: 'manual', wordIds: [apple, banana] },
      0,
    );
    if (sp?.state !== 'ready') throw new Error('expected spelling ready');
    // Request a hint first so hint state must be preserved
    await getSpellingHint({ sessionId: sp.session.id, operationId: sp.current.operationId }, 'first-letter', 0);

    const app = renderApp(`/spelling/${encodeURIComponent(sp.session.id)}`);
    const input = await screen.findByRole('textbox', { name: '拼写答案' });
    expect(screen.getByText(/首字母：a/)).toBeTruthy();
    fireEvent.change(input, { target: { value: 'app' } });
    const beforeOpen = await snapshotDb();

    // Open answered panel -> click abandon -> cancel -> draft, hint & DB untouched (CE-26)
    fireEvent.click(screen.getByRole('button', { name: '已答' }));
    const panel = await screen.findByLabelText('本轮已答词表');
    fireEvent.click(within(panel).getByRole('button', { name: '放弃此轮练习' }));
    const confirmSheet = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    await within(confirmSheet).findByRole('button', { name: '确认放弃' });
    fireEvent.click(within(confirmSheet).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '放弃这轮拼写练习？' })).toBeNull());

    expect((screen.getByRole('textbox', { name: '拼写答案' }) as HTMLInputElement).value).toBe('app');
    expect(screen.getByText(/首字母：a/)).toBeTruthy();
    expect(await snapshotDb()).toEqual(beforeOpen);

    // Normal exit preserves active checkpoint (CE-28)
    fireEvent.click(screen.getByRole('button', { name: '退出练习' }));
    await screen.findByText('单词拼写');
    const savedAfterExit = await db.learningSessions.get(sp.session.id);
    expect(savedAfterExit?.status).toBe('active');
    app.unmount();

    // Reopen round and actually confirm abandon -> transitions to abandoned read-only view, no textbox, old operationId rejected (CE-29)
    renderApp(`/spelling/${encodeURIComponent(sp.session.id)}`);
    await screen.findByRole('textbox', { name: '拼写答案' });
    fireEvent.click(screen.getByRole('button', { name: '已答' }));
    const panel2 = await screen.findByLabelText('本轮已答词表');
    fireEvent.click(within(panel2).getByRole('button', { name: '放弃此轮练习' }));
    const confirmSheet2 = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    const confirmBtn = await within(confirmSheet2).findByRole('button', { name: '确认放弃' });
    await waitFor(() => expect((confirmBtn as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(confirmBtn);

    await waitFor(() => expect(screen.queryByRole('dialog', { name: '放弃这轮拼写练习？' })).toBeNull());
    await screen.findByText('本轮拼写已放弃');
    // Zero-rating abandon: clean empty state, no fake 0% accuracy, no textbox
    expect(screen.getByText('本轮在放弃前尚未提交任何评分记录。')).toBeTruthy();
    expect(screen.queryByText(/0%/)).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: '放弃此轮练习' })).toBeNull();

    // Submitting with the old operationId directly against service is strictly rejected
    await expect(
      submitSpellingAnswer(
        { sessionId: sp.session.id, operationId: sp.current.operationId, answer: 'apple', activeDurationMs: 100 },
        0,
      ),
    ).rejects.toThrow();
  });

  it('CE-27, CE-37: consolidation round preserves revealed card on cancel; abandoning eliminates pending/repeating tags while keeping real history', async () => {
    const book = await createWordbook('巩固放弃本', 0);
    await saveCustomWord({ word: 'apple', translation: '苹果', definition: '', phonetic: '', partOfSpeech: '' }, undefined, 0);
    await saveCustomWord({ word: 'banana', translation: '香蕉', definition: '', phonetic: '', partOfSpeech: '' }, undefined, 0);
    await importWords(book.id, ['apple', 'banana'], undefined, 0);
    const apple = createWordId('apple');
    const banana = createWordId('banana');
    const today = studyDateAt(new Date('2026-12-25T10:00:00+08:00'));

    const recall = await startSelectedRecallSession(book.id, [apple, banana], 0);
    if (recall?.state === 'ready') {
      await rateRecall({ sessionId: recall.session.id, operationId: recall.current.operationId, rating: 'Good' }, 0);
    }
    const recall2 = await startSelectedRecallSession(book.id, [banana], 0);
    if (recall2?.state === 'ready') {
      await rateRecall({ sessionId: recall2.session.id, operationId: recall2.current.operationId, rating: 'Good' }, 0);
    }

    const cs = await startConsolidationSession({ wordbookId: book.id, studyDate: today, order: 'wordbook' }, 0);
    if (cs?.state !== 'ready') throw new Error('expected consolidation ready');
    // Rate apple Again (so it's repeating & scored 1 time), now on banana
    await rateConsolidation(
      { sessionId: cs.session.id, operationId: cs.current.operationId, rating: 'Again', activeDurationMs: 600 },
      0,
    );

    renderApp(`/consolidation/${encodeURIComponent(cs.session.id)}`);
    await screen.findByText('banana');
    // Reveal banana
    fireEvent.click(await screen.findByRole('button', { name: '显示释义' }));
    await screen.findByText('香蕉');
    const beforeCancel = await snapshotDb();

    // Open round list -> open abandon -> cancel -> reveal state & ratings buttons preserved (CE-27)
    fireEvent.click(screen.getByRole('button', { name: '词表' }));
    const panel = await screen.findByLabelText('本轮巩固词表');
    await within(panel).findByText('已练过 · 仍需重复');
    fireEvent.click(within(panel).getByRole('button', { name: '放弃此轮练习' }));
    const confirmSheet = await screen.findByRole('dialog', { name: '放弃这轮今日巩固？' });
    await within(confirmSheet).findByRole('button', { name: '确认放弃' });
    fireEvent.click(within(confirmSheet).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '放弃这轮今日巩固？' })).toBeNull());

    // Revealed state still preserved!
    expect(screen.getByText('香蕉')).toBeTruthy();
    expect(await snapshotDb()).toEqual(beforeCancel);

    // Now confirm abandon -> transitions to abandoned consolidation history without repeating tag or "开始新一轮" (CE-37)
    fireEvent.click(within(panel).getByRole('button', { name: '放弃此轮练习' }));
    const confirmSheet2 = await screen.findByRole('dialog', { name: '放弃这轮今日巩固？' });
    const confirmBtn = await within(confirmSheet2).findByRole('button', { name: '确认放弃' });
    await waitFor(() => expect((confirmBtn as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(confirmBtn);

    await waitFor(() => expect(screen.queryByRole('dialog', { name: '放弃这轮今日巩固？' })).toBeNull());
    await screen.findByText('本轮巩固已放弃');
    await screen.findByText('apple');
    expect(screen.queryByText('已练过 · 仍需重复')).toBeNull();
    expect(screen.queryByText('重复练习')).toBeNull();
    expect(screen.queryByRole('button', { name: '开始新一轮' })).toBeNull();
    expect(screen.queryByRole('button', { name: '放弃此轮练习' })).toBeNull();
    expect(screen.getByRole('button', { name: '返回今日巩固' })).toBeTruthy();

    // Check 13-table isolation: only consolidationSessions single row changed; recallCards/ratings untouched
    const afterAbandon = await snapshotDb();
    expect(afterAbandon.tables.recallCards).toEqual(beforeCancel.tables.recallCards);
    expect(afterAbandon.tables.consolidationRatings).toEqual(beforeCancel.tables.consolidationRatings);
  });

  it('CE-30..CE-35: 8C-1 spelling reset blocked by multiple sessions (including removed member) -> step-by-step abandon, post-abandon preview fail recovery, reconfirm required, cancel reset preserves abandon', async () => {
    const bookA = await createWordbook('重置主本A', 0);
    const bookB = await createWordbook('重置共享本B', 0);
    await saveCustomWord({ word: 'apple', translation: '苹果', definition: '', phonetic: '', partOfSpeech: '' }, undefined, 0);
    await saveCustomWord({ word: 'banana', translation: '香蕉', definition: '', phonetic: '', partOfSpeech: '' }, undefined, 0);
    await importWords(bookA.id, ['apple', 'banana'], undefined, 0);
    await importWords(bookB.id, ['apple'], undefined, 0);
    const apple = createWordId('apple');
    const banana = createWordId('banana');
    const today = studyDateAt(new Date('2026-12-25T10:00:00+08:00'));

    // Give apple a spelling card first
    const init = await startSpellingSession(
      { requestId: createSpellingRequestId(), wordbookId: bookA.id, studyDate: today, prompt: 'dictation', selection: 'manual', wordIds: [apple] },
      0,
    );
    if (init?.state !== 'ready') throw new Error('expected init ready');
    await submitSpellingAnswer(
      { sessionId: init.session.id, operationId: init.current.operationId, answer: 'apple', activeDurationMs: 500 },
      0,
    );

    // Create TWO active blocking sessions referencing apple: one in bookA (where apple will be temporarily removed -> CE-35!), one in bookB (non-active book!)
    await startSpellingSession(
      { requestId: createSpellingRequestId(), wordbookId: bookA.id, studyDate: today, prompt: 'dictation', selection: 'manual', wordIds: [apple, banana] },
      0,
    );
    await setActiveWordbook(bookB.id, 0);
    await startSpellingSession(
      { requestId: createSpellingRequestId(), wordbookId: bookB.id, studyDate: today, prompt: 'translation', selection: 'manual', wordIds: [apple] },
      0,
    );
    await setActiveWordbook(bookA.id, 0);
    // CE-35: Temporarily remove apple from bookA without advancing cursor -> still conservatively blocked!
    await removeWordbookWords(bookA.id, [apple], 0);

    const app = renderApp(`/word/${encodeURIComponent(apple)}`);
    const resetTrigger = await screen.findByRole('button', { name: '重置拼写状态' });
    fireEvent.click(resetTrigger);

    const resetDialog = await screen.findByRole('dialog', { name: '重置拼写状态' });
    await within(resetDialog).findByText('存在进行中的拼写轮次，暂不能重置');
    // CE-30: Both blocking sessions shown independently; confirm reset strictly forbidden
    const abandonBtns = within(resetDialog).getAllByRole('button', { name: /放弃此轮/ });
    expect(abandonBtns).toHaveLength(2);
    expect(within(resetDialog).queryByRole('button', { name: '确认重置拼写状态' })).toBeNull();
    // CE-35: Removed-member conservative warning shown
    expect(within(resetDialog).getByText(/即使该单词已经移出原词本，也需要先处理该轮次/)).toBeTruthy();

    // CE-34: Abandon 1st blocking session, inject transient failure on post-abandon previewSpellingReset reload -> read-only recheck ONLY, 0 repeat abandon!
    const realPreviewReset = spellingResetService.previewSpellingReset;
    const realAbandon = sessionAbandonService.abandonSpellingSession;
    const abandonSpy = vi.spyOn(sessionAbandonService, 'abandonSpellingSession').mockImplementation(realAbandon);
    const previewResetSpy = vi.spyOn(spellingResetService, 'previewSpellingReset');
    previewResetSpy.mockRejectedValueOnce(new Error('模拟重置预览重读失败'));
    previewResetSpy.mockImplementation(realPreviewReset);

    fireEvent.click(abandonBtns[0]);
    const abandonSheet1 = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    const confirmAbandon1 = await within(abandonSheet1).findByRole('button', { name: '确认放弃' });
    await waitFor(() => expect((confirmAbandon1 as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(confirmAbandon1);

    await within(abandonSheet1).findByText(/本轮已放弃，但当前状态暂时无法重新读取/);
    expect(abandonSpy).toHaveBeenCalledTimes(1);

    // Click read-only recheck -> succeeds with ZERO repeat abandon and ZERO auto-reset!
    fireEvent.click(within(abandonSheet1).getByRole('button', { name: '重新核对状态' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '放弃这轮拼写练习？' })).toBeNull());
    expect(abandonSpy).toHaveBeenCalledTimes(1);

    // CE-31: 1 blocking session still remains -> reset STILL forbidden!
    await within(resetDialog).findByText(/仍有其他未完成的拼写轮次/);
    expect(within(resetDialog).getAllByRole('button', { name: /放弃此轮/ })).toHaveLength(1);
    expect(within(resetDialog).queryByRole('button', { name: '确认重置拼写状态' })).toBeNull();

    // CE-32: Abandon the 2nd (last) blocking session -> does NOT auto-reset; requires explicit user confirmation!
    fireEvent.click(within(resetDialog).getByRole('button', { name: /放弃此轮/ }));
    const abandonSheet2 = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    const confirmAbandon2 = await within(abandonSheet2).findByRole('button', { name: '确认放弃' });
    await waitFor(() => expect((confirmAbandon2 as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(confirmAbandon2);

    await waitFor(() => expect(screen.queryByRole('dialog', { name: '放弃这轮拼写练习？' })).toBeNull());
    await within(resetDialog).findByText('确定重置「apple」的拼写状态？');
    expect(within(resetDialog).getByRole('button', { name: '确认重置拼写状态' })).toBeTruthy();

    // CE-33: User cancels spelling reset -> spellingCards NOT deleted, BOTH abandoned sessions stay abandoned!
    const beforeCancelReset = await snapshotDb();
    expect(beforeCancelReset.tables.spellingCards).toHaveLength(1);
    fireEvent.click(within(resetDialog).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '重置拼写状态' })).toBeNull());

    const afterCancelReset = await snapshotDb();
    expect(afterCancelReset).toEqual(beforeCancelReset);
    expect(afterCancelReset.tables.spellingCards).toHaveLength(1);
    const abandonedSessions = (afterCancelReset.tables.learningSessions as Array<{ status: string }>).filter(
      s => s.status === 'abandoned',
    );
    expect(abandonedSessions).toHaveLength(2);
    app.unmount();
  });

  it('CE-36, CE-38, CE-39, CE-40: abandoned spelling history & mistake retry (only Again, no wrong input, partial exclusion, idempotent launch retry, deleted/switched book, Backup v5 deep link)', async () => {
    const bookA = await createWordbook('错词重练本A', 0);
    const bookB = await createWordbook('切换目标本B', 0);
    await saveCustomWord({ word: 'apple', translation: '苹果', definition: '', phonetic: '', partOfSpeech: '' }, undefined, 0);
    await saveCustomWord({ word: 'banana', translation: '', definition: '', phonetic: '', partOfSpeech: '' }, undefined, 0); // missing translation!
    await saveCustomWord({ word: 'cherry', translation: '樱桃', definition: '', phonetic: '', partOfSpeech: '' }, undefined, 0);
    await saveCustomWord({ word: 'date', translation: '枣子', definition: '', phonetic: '', partOfSpeech: '' }, undefined, 0);
    await importWords(bookA.id, ['apple', 'banana', 'cherry', 'date'], undefined, 0);
    await importWords(bookB.id, ['apple'], undefined, 0);

    const apple = createWordId('apple');
    const banana = createWordId('banana');
    const cherry = createWordId('cherry');
    const date = createWordId('date');
    const today = studyDateAt(new Date('2026-12-25T10:00:00+08:00'));

    // Start translation spelling with [apple, banana, cherry, date]
    // Note: banana has no translation so let's start dictation or add translation first then clear it
    await saveCustomWord({ word: 'banana', translation: '临时释义', definition: '', phonetic: '', partOfSpeech: '' }, undefined, 0);
    const sp = await startSpellingSession(
      { requestId: createSpellingRequestId(), wordbookId: bookA.id, studyDate: today, prompt: 'translation', selection: 'manual', wordIds: [apple, banana, cherry, date] },
      0,
    );
    if (sp?.state !== 'ready') throw new Error('expected ready');

    // Q1 apple: wrong answer 'apxle' (Again) -> mistake #1
    await submitSpellingAnswer(
      { sessionId: sp.session.id, operationId: sp.current.operationId, answer: 'apxle', activeDurationMs: 500 },
      0,
    );
    const view2 = await spellingSessionsService.getSpellingSession(sp.session.id);
    if (view2.state !== 'ready') throw new Error('expected Q2 ready');
    // Q2 banana: wrong answer 'banxna' (Again) -> mistake #2
    await submitSpellingAnswer(
      { sessionId: sp.session.id, operationId: view2.current.operationId, answer: 'banxna', activeDurationMs: 500 },
      0,
    );
    const view3 = await spellingSessionsService.getSpellingSession(sp.session.id);
    if (view3.state !== 'ready') throw new Error('expected Q3 ready');
    // Q3 cherry: hint + correct -> Hard (NOT a mistake!)
    await getSpellingHint({ sessionId: sp.session.id, operationId: view3.current.operationId }, 'first-letter', 0);
    await submitSpellingAnswer(
      { sessionId: sp.session.id, operationId: view3.current.operationId, answer: 'cherry', activeDurationMs: 500 },
      0,
    );

    // Abandon before answering Q4 date
    const prev = await previewAbandonSession({ kind: 'spelling', sessionId: sp.session.id, expectedGeneration: 0 });
    await abandonSpellingSession(
      { kind: 'spelling', sessionId: sp.session.id, confirmation: prev.confirmation, confirmed: true },
      0,
    );

    // Remove banana's translation so banana is excluded from translation retry (can only retry with dictation!)
    await saveCustomWord({ word: 'banana', translation: '', definition: '', phonetic: '', partOfSpeech: '' }, undefined, 0);

    // CE-40: Export v5 backup and restore (generation becomes 1)
    const backup = await exportBackup();
    const prep = await prepareRestore(await validateBackup(backup.text));
    expect(await restoreBackup(prep, true)).toMatchObject({ status: 'restored' });

    // Render abandoned deep link at generation 1
    const app1 = renderApp(`/spelling/${encodeURIComponent(sp.session.id)}`);
    await screen.findByText('本轮拼写已放弃');
    await screen.findByText(/本轮拼错 2 个单词/);
    // Never leaks wrong input 'apxle' or 'banxna'
    expect(screen.queryByText(/apxle|banxna/)).toBeNull();
    // CE-38: Partial exclusion clearly explained (1 missing translation -> 1 practiceable with translation, 2 with dictation)
    expect(screen.getByText(/1 个缺少中文释义/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '重练本轮错词（1 词）' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '改用英文听写重练（2 词）' })).toBeTruthy();

    // Open answered words sheet -> 3 answered, zero wrong input leaked
    fireEvent.click(screen.getByRole('button', { name: '查看已答单词（3）' }));
    const ansSheet = await screen.findByRole('dialog', { name: '本轮已答单词' });
    expect(within(ansSheet).getByText('apple')).toBeTruthy();
    expect(within(ansSheet).getByText('cherry')).toBeTruthy();
    expect(within(ansSheet).queryByText(/apxle|banxna/)).toBeNull();
    fireEvent.click(within(ansSheet).getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '本轮已答单词' })).toBeNull());

    // CE-39: First retry launch fails -> retains same requestId for idempotent retry, then succeeds and creates a NEW independent round!
    const realStart = spellingSessionsService.startSpellingSession;
    const capturedRequestIds: string[] = [];
    const startSpy = vi.spyOn(spellingSessionsService, 'startSpellingSession').mockImplementation((input, gen) => {
      capturedRequestIds.push(input.requestId);
      if (capturedRequestIds.length === 1) {
        return Promise.reject(new Error('模拟启动失败'));
      }
      return realStart(input, gen);
    });

    fireEvent.click(screen.getByRole('button', { name: '改用英文听写重练（2 词）' }));
    await screen.findByText(/启动错词重练失败，可重试/);
    // Click retry (second call MUST reuse the exact same requestId!)
    fireEvent.click(screen.getByRole('button', { name: '改用英文听写重练（2 词）' }));
    await screen.findByText('听发音拼写');
    expect(capturedRequestIds).toHaveLength(2);
    expect(capturedRequestIds[0]).toBe(capturedRequestIds[1]);
    // Original abandoned session remains permanently abandoned!
    const origAfter = await db.learningSessions.get(sp.session.id);
    expect(origAfter?.status).toBe('abandoned');
    startSpy.mockRestore();
    app1.unmount();

    // CE-38: Switched book -> view history allowed, mistake retry disabled/hidden
    await setActiveWordbook(bookB.id, 1);
    const app2 = renderApp(`/spelling/${encodeURIComponent(sp.session.id)}`);
    await screen.findByText('本轮拼写已放弃');
    await screen.findByText(/当前学习词本已切换/);
    expect(screen.queryByRole('button', { name: /重练本轮错词/ })).toBeNull();
    expect(screen.getByRole('button', { name: '查看本轮错词（2）' })).toBeTruthy();
    app2.unmount();

    // CE-38: Deleted book -> view history allowed, mistake retry disabled/hidden
    await deleteWordbook(bookA.id, 1);
    const app3 = renderApp(`/spelling/${encodeURIComponent(sp.session.id)}`);
    await screen.findByText('本轮拼写已放弃');
    await screen.findByText(/原单词本已删除，可继续查看本轮历史记录/);
    expect(screen.queryByRole('button', { name: /重练本轮错词/ })).toBeNull();
    app3.unmount();
  });

  it('CE-41, CE-42: multi-layer modal (RecallStudy -> WordDetail -> SpellingResetSheet -> AbandonSessionSheet) isolates Escape, focus, shortcuts & preserves 8A note draft', async () => {
    const book = await createWordbook('多层模态词本', 0);
    await saveCustomWord({ word: 'apple', translation: '苹果', definition: '', phonetic: '', partOfSpeech: '' }, undefined, 0);
    await saveCustomWord({ word: 'banana', translation: '香蕉', definition: '', phonetic: '', partOfSpeech: '' }, undefined, 0);
    await importWords(book.id, ['apple', 'banana'], undefined, 0);
    const apple = createWordId('apple');
    const banana = createWordId('banana');
    const today = studyDateAt(new Date('2026-12-25T10:00:00+08:00'));

    // Give apple a spelling card and an active blocking spelling session
    const init = await startSpellingSession(
      { requestId: createSpellingRequestId(), wordbookId: book.id, studyDate: today, prompt: 'dictation', selection: 'manual', wordIds: [apple] },
      0,
    );
    if (init?.state !== 'ready') throw new Error('expected init ready');
    await submitSpellingAnswer(
      { sessionId: init.session.id, operationId: init.current.operationId, answer: 'apple', activeDurationMs: 400 },
      0,
    );
    await startSpellingSession(
      { requestId: createSpellingRequestId(), wordbookId: book.id, studyDate: today, prompt: 'dictation', selection: 'manual', wordIds: [apple, banana] },
      0,
    );

    // Start a recall session on apple
    const recall = await startSelectedRecallSession(book.id, [apple, banana], 0);
    if (recall?.state !== 'ready') throw new Error('expected recall ready');

    renderApp(`/study/${encodeURIComponent(recall.session.id)}`);
    await screen.findByRole('heading', { name: 'apple' });
    fireEvent.click(screen.getByRole('button', { name: '显示释义' }));
    await screen.findByText('苹果');

    // Open WordDetail Sheet from RecallStudyPage
    fireEvent.click(screen.getByRole('button', { name: '查看完整词条与历史' }));
    const detailDialog = await screen.findByRole('dialog', { name: /词条详情/ });

    // CE-42: Start editing a note draft in WordDetail (8A) BEFORE opening SpellingResetSheet -> AbandonSessionSheet!
    fireEvent.click(await within(detailDialog).findByRole('button', { name: '添加笔记' }));
    const noteInput = within(detailDialog).getByLabelText('笔记');
    fireEvent.change(noteInput, { target: { value: '未保存的8A草稿内容' } });

    // Open SpellingResetSheet -> open AbandonSessionSheet (3 stacked modal Sheets!)
    fireEvent.click(await within(detailDialog).findByRole('button', { name: '重置拼写状态' }));
    const resetDialog = await screen.findByRole('dialog', { name: '重置拼写状态' });
    fireEvent.click(await within(resetDialog).findByRole('button', { name: /放弃此轮/ }));
    const abandonDialog = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    await within(abandonDialog).findByRole('button', { name: '确认放弃' });

    const beforeKeys = await snapshotDb();

    // CE-41: Background rating shortcuts (1-4, Space) MUST NOT penetrate to RecallStudyPage!
    fireEvent.keyDown(document, { key: '1' });
    fireEvent.keyDown(document, { key: '3' });
    fireEvent.keyDown(document, { key: ' ' });
    expect(await snapshotDb()).toEqual(beforeKeys);

    // Default focus is on Cancel (NOT Confirm Abandon)
    expect(document.activeElement).toBe(within(abandonDialog).getByRole('button', { name: '取消' }));

    // Escape closes ONLY the topmost AbandonSessionSheet!
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '放弃这轮拼写练习？' })).toBeNull());
    expect(screen.getByRole('dialog', { name: '重置拼写状态' })).toBeTruthy();

    // Second Escape closes ONLY SpellingResetSheet!
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '重置拼写状态' })).toBeNull());
    expect(screen.getByRole('dialog', { name: /词条详情/ })).toBeTruthy();

    // CE-42: 8A note draft is 100% preserved untouched!
    expect((within(detailDialog).getByLabelText('笔记') as HTMLTextAreaElement).value).toBe('未保存的8A草稿内容');
    expect(await snapshotDb()).toEqual(beforeKeys);
  });

  it('CE-44: abandoning the CURRENT active spelling round in-place via nested WordDetail -> SpellingResetSheet immediately stops background SpellingRoundPage from continuing or scoring', async () => {
    const book = await createWordbook('原地嵌套放弃本', 0);
    await saveCustomWord({ word: 'apple', translation: '苹果', definition: '', phonetic: '', partOfSpeech: '' }, undefined, 0);
    await saveCustomWord({ word: 'banana', translation: '香蕉', definition: '', phonetic: '', partOfSpeech: '' }, undefined, 0);
    await importWords(book.id, ['apple', 'banana'], undefined, 0);
    const apple = createWordId('apple');
    const banana = createWordId('banana');
    const today = studyDateAt(new Date('2026-12-25T10:00:00+08:00'));

    // Start an active spelling round with [apple, banana, apple] (or answer apple once so it's in 已答 AND still appears later in queue!)
    // Actually: create a session with queue [apple, apple] directly or [apple, banana] where we also verify apple in queue
    const sp = await startSpellingSession(
      { requestId: createSpellingRequestId(), wordbookId: book.id, studyDate: today, prompt: 'translation', selection: 'manual', wordIds: [apple, banana] },
      0,
    );
    if (sp?.state !== 'ready') throw new Error('expected ready');
    // Append apple again at queue[2] so after answering position=0 (apple), apple is BOTH in 已答 AND still pending in queue!
    const saved = await db.learningSessions.get(sp.session.id);
    if (!saved) throw new Error('missing session');
    await db.learningSessions.put({ ...saved, queue: [apple, banana, apple] });

    // Answer Q1 (apple) -> apple now has a spellingCard, appears in 已答, AND is still pending at queue[2]!
    await submitSpellingAnswer(
      { sessionId: sp.session.id, operationId: sp.current.operationId, answer: 'apple', activeDurationMs: 400 },
      0,
    );

    renderApp(`/spelling/${encodeURIComponent(sp.session.id)}`);
    // Background round page is currently on Q2 (banana)
    await screen.findByText('香蕉');

    // Open 已答 panel -> open apple WordDetail -> click 重置拼写状态 -> blocked by THIS current active session -> abandon in-place!
    fireEvent.click(screen.getByRole('button', { name: '已答' }));
    const answeredPanel = await screen.findByLabelText('本轮已答词表');
    fireEvent.click(await within(answeredPanel).findByRole('button', { name: '查看词条' }));
    const detailDialog = await screen.findByRole('dialog', { name: '词条详情' });

    fireEvent.click(await within(detailDialog).findByRole('button', { name: '重置拼写状态' }));
    const resetDialog = await screen.findByRole('dialog', { name: '重置拼写状态' });
    fireEvent.click(await within(resetDialog).findByRole('button', { name: /放弃此轮/ }));
    const abandonDialog = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    const confirmBtn = await within(abandonDialog).findByRole('button', { name: '确认放弃' });
    await waitFor(() => expect((confirmBtn as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(confirmBtn);

    await waitFor(() => expect(screen.queryByRole('dialog', { name: '放弃这轮拼写练习？' })).toBeNull());
    // Close SpellingResetSheet and WordDetail
    fireEvent.click(within(resetDialog).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '重置拼写状态' })).toBeNull());
    fireEvent.click(within(detailDialog).getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '词条详情' })).toBeNull());

    // Background SpellingRoundPage MUST ALREADY be in read-only abandoned state with NO active question or textbox!
    await screen.findByText('本轮拼写已放弃');
    expect(screen.queryByRole('textbox', { name: '拼写答案' })).toBeNull();
    expect(screen.queryByText('香蕉')).toBeNull();
  });

  it('CE-30..CE-33 (Wordbook batch reset): batch spelling reset blocked by multiple sessions -> step-by-step abandon -> explicit reset confirmation deletes only target spellingCards', async () => {
    const book = await createWordbook('批量重置联动词本', 0);
    await saveCustomWord({ word: 'apple', translation: '苹果', definition: '', phonetic: '', partOfSpeech: '' }, undefined, 0);
    await saveCustomWord({ word: 'banana', translation: '香蕉', definition: '', phonetic: '', partOfSpeech: '' }, undefined, 0);
    await importWords(book.id, ['apple', 'banana'], undefined, 0);
    const apple = createWordId('apple');
    const banana = createWordId('banana');
    const today = studyDateAt(new Date('2026-12-25T10:00:00+08:00'));

    // Build spelling cards for both words
    const init = await startSpellingSession(
      { requestId: createSpellingRequestId(), wordbookId: book.id, studyDate: today, prompt: 'dictation', selection: 'manual', wordIds: [apple, banana] },
      0,
    );
    if (init?.state !== 'ready') throw new Error('expected ready');
    await submitSpellingAnswer({ sessionId: init.session.id, operationId: init.current.operationId, answer: 'apple', activeDurationMs: 300 }, 0);
    const init2 = await spellingSessionsService.getSpellingSession(init.session.id);
    if (init2.state !== 'ready') throw new Error('expected Q2');
    await submitSpellingAnswer({ sessionId: init.session.id, operationId: init2.current.operationId, answer: 'banana', activeDurationMs: 300 }, 0);

    // Create two blocking sessions (one with apple, one with banana)
    const blk1 = await startSpellingSession(
      { requestId: createSpellingRequestId(), wordbookId: book.id, studyDate: today, prompt: 'dictation', selection: 'manual', wordIds: [apple] },
      0,
    );
    const blk2 = await startSpellingSession(
      { requestId: createSpellingRequestId(), wordbookId: book.id, studyDate: today, prompt: 'translation', selection: 'manual', wordIds: [banana] },
      0,
    );
    if (blk1?.state !== 'ready' || blk2?.state !== 'ready') throw new Error('expected blockers ready');

    renderApp(`/books/${encodeURIComponent(book.id)}`);
    await screen.findByText('apple');
    fireEvent.click(screen.getByRole('button', { name: '选择' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /apple/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /banana/ }));
    fireEvent.click(screen.getByRole('button', { name: '重置拼写' }));

    const resetDialog = await screen.findByRole('dialog', { name: '批量重置拼写状态' });
    await within(resetDialog).findByText('存在进行中的拼写轮次，暂不能重置');
    expect(within(resetDialog).getAllByRole('button', { name: /放弃此轮/ })).toHaveLength(2);

    // Abandon blocker 1
    fireEvent.click(within(resetDialog).getAllByRole('button', { name: /放弃此轮/ })[0]);
    const ab1 = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    const c1 = await within(ab1).findByRole('button', { name: '确认放弃' });
    await waitFor(() => expect((c1 as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(c1);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '放弃这轮拼写练习？' })).toBeNull());

    // Still 1 blocker -> reset still disabled
    await within(resetDialog).findByText(/仍有其他未完成的拼写轮次/);
    expect(within(resetDialog).getAllByRole('button', { name: /放弃此轮/ })).toHaveLength(1);
    expect(within(resetDialog).queryByRole('button', { name: '确认重置拼写状态' })).toBeNull();

    // Abandon blocker 2 -> now requires explicit confirm reset
    fireEvent.click(within(resetDialog).getByRole('button', { name: /放弃此轮/ }));
    const ab2 = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    const c2 = await within(ab2).findByRole('button', { name: '确认放弃' });
    await waitFor(() => expect((c2 as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(c2);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '放弃这轮拼写练习？' })).toBeNull());

    await within(resetDialog).findByText('确定重置这 2 个单词的拼写状态？');
    const beforeReset = await snapshotDb();
    expect(beforeReset.tables.spellingCards).toHaveLength(2);

    // Now explicitly confirm batch reset -> ONLY spellingCards deleted; all other 12 tables + generation unchanged!
    fireEvent.click(within(resetDialog).getByRole('button', { name: '确认重置拼写状态' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '批量重置拼写状态' })).toBeNull());

    const afterReset = await snapshotDb();
    expect(afterReset.generation).toBe(beforeReset.generation);
    for (const name of userTableNames) {
      if (name === 'spellingCards') {
        expect(afterReset.tables.spellingCards).toEqual([]);
      } else {
        expect(afterReset.tables[name]).toEqual(beforeReset.tables[name]);
      }
    }
  });
});
