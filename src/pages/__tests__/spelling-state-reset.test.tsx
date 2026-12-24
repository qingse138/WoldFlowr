// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../components/Toast';
import { bookPath, studyPath, wordPath } from '../../components/format';
import { spellingRoundPath } from '../../components/spelling-ui';
import { db } from '../../db/instance';
import { userStore, userTableNames } from '../../db/database';
import { DataGenerationProvider } from '../../hooks/useDataGeneration';
import { DictionaryProvider } from '../../hooks/useDictionaryStatus';
import { SettingsProvider } from '../../hooks/useSettings';
import { WordbooksProvider } from '../../hooks/useWordbooks';
import { hasAppWrites } from '../../lib/app-writes';
import { now } from '../../lib/clock';
import { studyDateAt } from '../../lib/study-day';
import { createWordId } from '../../lib/word-identity';
import { createBackupService } from '../../services/backup';
import * as dataGeneration from '../../services/data-generation';
import { DataGenerationError, getDataGeneration } from '../../services/data-generation';
import { saveWordNote } from '../../services/dictionary';
import { startRecallSession } from '../../services/recall-sessions';
import * as spellingResetService from '../../services/spelling-reset';
import {
  createSpellingRequestId,
  startSpellingSession,
  submitSpellingAnswer,
  type SpellingSessionView,
} from '../../services/spelling-sessions';
import * as wordHistoryService from '../../services/word-learning-history';
import * as wordbookService from '../../services/wordbooks';
import { addWordbookWords, createWordbook } from '../../services/wordbooks';
import type { WordId } from '../../types';
import { WordDetail } from '../WordDetailPage';
import { renderApp, resetDb, seedDictionary } from './helpers';
import { dictionaryInitController } from './mock-dictionary-init';

vi.mock('../../services/dictionary-init', async () => {
  const mod = await import('./mock-dictionary-init');
  return mod.dictionaryInitMock;
});

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function snapshot13Tables() {
  const entries = await Promise.all(
    userTableNames.map(async (name) => [name, await db.table(userStore(name)).toArray()] as const),
  );
  const generation = await db.runtimeState.get('generation');
  return { generation, tables: Object.fromEntries(entries) };
}

const apple = createWordId('apple');
const banana = createWordId('banana');
const cherry = createWordId('cherry');

describe('spelling state reset UI & safety interactions (CE-1 to CE-24 UI)', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    dictionaryInitController.reset();
    await resetDb();
    await seedDictionary([
      { word: 'apple', translation: 'n. 苹果', phonetic: 'ˈæpl' },
      { word: 'banana', translation: 'n. 香蕉', phonetic: 'bəˈnɑːnə' },
      { word: 'cherry', translation: 'n. 樱桃', phonetic: 'ˈtʃeri' },
    ]);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  async function seedPracticedWords(
    bookId: string,
    wordIds: WordId[],
    answers?: Record<string, string>,
  ) {
    const gen = await getDataGeneration();
    const started = await startSpellingSession(
      {
        prompt: 'translation',
        selection: 'manual',
        wordIds,
        requestId: createSpellingRequestId(),
        wordbookId: bookId,
        studyDate: studyDateAt(now(), 240),
      },
      gen,
    );
    if (!started || started.state !== 'ready') throw new Error('Expected ready spelling session');
    let current: SpellingSessionView = started;
    for (const id of wordIds) {
      if (current.state !== 'ready') throw new Error('Expected ready question');
      const answer = answers?.[id] ?? id.slice('word:v1:'.length);
      await submitSpellingAnswer(
        {
          sessionId: current.session.id,
          operationId: current.current.operationId,
          answer,
          activeDurationMs: 1_500,
        },
        gen,
      );
      const next = await import('../../services/spelling-sessions').then((m) =>
        m.getSpellingSession(current.session.id),
      );
      current = next;
    }
    return started.session.id;
  }

  it('CE-1/2/3/4/19: Wordbook batch spelling reset distinguishes recall reset, focuses safe cancel, handles zero targets, double-click, Escape/cancel zero-write, and shared books', async () => {
    const user = userEvent.setup();
    const bookA = await createWordbook('主词本', 0);
    const bookB = await createWordbook('副词本', 0);
    await addWordbookWords(bookA.id, [apple, banana, cherry], 0);
    await addWordbookWords(bookB.id, [apple], 0);
    await seedPracticedWords(bookA.id, [apple, banana]);

    renderApp(bookPath(bookA.id));
    await screen.findByText('apple');

    // Enter select mode.
    await user.click(screen.getByRole('button', { name: '选择' }));

    // Verify both Reset Recall and Reset Spelling buttons exist and are clearly distinct.
    expect((screen.getByRole('button', { name: '重置背诵' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: '重置拼写' }) as HTMLButtonElement).disabled).toBe(true);

    // CE-3: select only unpracticed word (cherry) -> zero valid targets, confirm absent/blocked, zero writes.
    await user.click(screen.getByRole('checkbox', { name: /cherry/ }));
    const beforeZero = await snapshot13Tables();
    await user.click(screen.getByRole('button', { name: '重置拼写' }));

    const zeroDialog = await screen.findByRole('dialog', { name: '批量重置拼写状态' });
    await within(zeroDialog).findByText('所选单词无需重置拼写状态');
    expect(within(zeroDialog).queryByRole('button', { name: '确认重置拼写状态' })).toBeNull();
    const closeButtons = within(zeroDialog).getAllByRole('button', { name: '关闭' });
    const closeBtn = closeButtons[closeButtons.length - 1];
    await waitFor(() => expect(document.activeElement).toBe(closeBtn));
    await user.click(closeBtn);
    expect(await snapshot13Tables()).toEqual(beforeZero);

    // Select apple (shared with 副词本), banana, cherry -> preview shows real counts & shared book.
    await user.click(screen.getByRole('checkbox', { name: /apple/ }));
    await user.click(screen.getByRole('checkbox', { name: /banana/ }));
    await user.click(screen.getByRole('button', { name: '重置拼写' }));

    const dialog = await screen.findByRole('dialog', { name: '批量重置拼写状态' });
    await within(dialog).findByText('确定重置这 2 个单词的拼写状态？');
    expect(within(dialog).getByText(/跨单词本同步重置.*副词本/)).toBeTruthy();
    expect(within(dialog).getByText(/此操作无法直接撤销/)).toBeTruthy();

    // CE-19: default focus is on safe "取消" button; Escape produces zero writes.
    const cancelBtn = within(dialog).getByRole('button', { name: '取消' });
    await waitFor(() => expect(document.activeElement).toBe(cancelBtn));
    await user.keyboard('{Escape}');
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '批量重置拼写状态' })).toBeNull(),
    );
    expect(await snapshot13Tables()).toEqual(beforeZero);

    // Reopen and verify same-event-loop double click submits resetSpellingState AT MOST ONCE!
    const resetSpy = vi.spyOn(spellingResetService, 'resetSpellingState');
    await user.click(screen.getByRole('button', { name: '重置拼写' }));
    const dialog2 = await screen.findByRole('dialog', { name: '批量重置拼写状态' });
    const confirmBtn = await within(dialog2).findByRole('button', { name: '确认重置拼写状态' });

    fireEvent.click(confirmBtn);
    fireEvent.click(confirmBtn);

    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '批量重置拼写状态' })).toBeNull(),
    );
    expect(resetSpy).toHaveBeenCalledTimes(1);
    expect(await db.spellingCards.get(apple)).toBeUndefined();
    expect(await db.spellingCards.get(banana)).toBeUndefined();
    expect((await wordbookService.getWordbookStats(bookB.id)).practiced).toBe(0);
  });

  it('CE-10 & CE-12/13 (UI): blocks active spelling session in dialog and handles conflict re-confirmation cleanly', async () => {
    const user = userEvent.setup();
    const bookA = await createWordbook('测试词本', 0);
    await addWordbookWords(bookA.id, [apple, banana], 0);
    await seedPracticedWords(bookA.id, [apple, banana]);

    // Start an active spelling session with apple at position 0.
    const active = await startSpellingSession(
      {
        prompt: 'translation',
        selection: 'manual',
        wordIds: [apple],
        requestId: createSpellingRequestId(),
        wordbookId: bookA.id,
        studyDate: studyDateAt(now(), 240),
      },
      0,
    );
    if (!active || active.state !== 'ready') throw new Error('Expected active session');

    renderApp(wordPath(apple));
    await screen.findByRole('heading', { name: 'apple' });

    const beforeBlocked = await snapshot13Tables();
    await user.click(await screen.findByRole('button', { name: '重置拼写状态' }));
    const blockedDialog = await screen.findByRole('dialog', { name: '重置拼写状态' });
    await within(blockedDialog).findByText('存在进行中的拼写轮次，暂不能重置');
    expect(within(blockedDialog).getByText('包含当前待答词')).toBeTruthy();
    expect(within(blockedDialog).queryByRole('button', { name: '确认重置拼写状态' })).toBeNull();
    expect(await snapshot13Tables()).toEqual(beforeBlocked);

    // Finish the active session in the background, then click read-only re-check.
    await submitSpellingAnswer(
      {
        sessionId: active.session.id,
        operationId: active.current.operationId,
        answer: 'apple',
        activeDurationMs: 1_000,
      },
      0,
    );
    await user.click(within(blockedDialog).getByRole('button', { name: '重新核对影响范围' }));
    await within(blockedDialog).findByText('确定重置「apple」的拼写状态？');

    // Now simulate another tab rating apple AFTER preview and BEFORE confirm -> conflict triggers re-preview!
    await seedPracticedWords(bookA.id, [apple]);
    await user.click(within(blockedDialog).getByRole('button', { name: '确认重置拼写状态' }));
    await within(blockedDialog).findByText(/已重新读取最新影响范围/);
    // Card is still intact because conflict rejected the stale confirmation!
    expect(await db.spellingCards.get(apple)).toBeDefined();

    // Confirm again with fresh preview -> succeeds, retains spelling history, never claims "从未拼写过".
    await user.click(within(blockedDialog).getByRole('button', { name: '确认重置拼写状态' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '重置拼写状态' })).toBeNull(),
    );
    expect(await db.spellingCards.get(apple)).toBeUndefined();
    await screen.findByText(/当前无有效拼写卡片状态（未拼写，当前进度已重置），仍保留 3 条历史拼写记录/);
    expect(screen.queryByText(/从未拼写过/)).toBeNull();
  });

  it('CE-11 & 9B (UI): SpellingRoundPage answered-list WordDetail allows resetting already-answered word without disturbing active input/checkpoint, and RecallStudyPage flip detail preserves flipped card', async () => {
    const user = userEvent.setup();
    const bookA = await createWordbook('练习词本', 0);
    await addWordbookWords(bookA.id, [apple, banana], 0);
    await seedPracticedWords(bookA.id, [apple, banana]);

    // Start active spelling round [apple, banana], answer apple -> now on banana.
    const round = await startSpellingSession(
      {
        prompt: 'translation',
        selection: 'manual',
        wordIds: [apple, banana],
        requestId: createSpellingRequestId(),
        wordbookId: bookA.id,
        studyDate: studyDateAt(now(), 240),
      },
      0,
    );
    if (!round || round.state !== 'ready') throw new Error('Expected active spelling round');
    await submitSpellingAnswer(
      {
        sessionId: round.session.id,
        operationId: round.current.operationId,
        answer: 'apple',
        activeDurationMs: 1_000,
      },
      0,
    );

    renderApp(spellingRoundPath(round.session.id));
    const input = (await screen.findByLabelText('拼写答案')) as HTMLInputElement;
    await user.type(input, 'ban');
    expect(input.value).toBe('ban');

    // Open answered list -> open apple WordDetail -> reset apple's spelling state!
    await user.click(screen.getByRole('button', { name: /已答/ }));
    const answeredPanel = await screen.findByRole('complementary', { name: /本轮已答词表/ });
    await user.click(await within(answeredPanel).findByRole('button', { name: '查看词条' }));
    const detailDialog = await screen.findByRole('dialog', { name: '词条详情' });
    await within(detailDialog).findByRole('heading', { name: 'apple' });
    await user.click(await within(detailDialog).findByRole('button', { name: '重置拼写状态' }));

    const resetDialog = await screen.findByRole('dialog', { name: '重置拼写状态' });
    await within(resetDialog).findByText('确定重置「apple」的拼写状态？');
    await user.click(within(resetDialog).getByRole('button', { name: '确认重置拼写状态' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '重置拼写状态' })).toBeNull(),
    );

    // Close WordDetail and Answered sheets -> background spelling input 'ban' and checkpoint untouched!
    await user.click(within(detailDialog).getByRole('button', { name: '关闭' }));
    await user.click(within(answeredPanel).getByRole('button', { name: '关闭' }));
    expect((screen.getByLabelText('拼写答案') as HTMLInputElement).value).toBe('ban');
    expect(await db.spellingCards.get(apple)).toBeUndefined();
    expect((await db.learningSessions.get(round.session.id))?.position).toBe(1);

    // Also verify RecallStudyPage flipped card WordDetail Sheet keeps flipped state intact!
    cleanup();
    const recallSession = await startRecallSession(bookA.id, undefined, 0);
    if (!recallSession || recallSession.state !== 'ready') throw new Error('Expected recall session');
    renderApp(studyPath(recallSession.session.id));
    await user.click(await screen.findByRole('button', { name: '显示释义' }));
    expect(await screen.findByRole('button', { name: /^认识/ })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /查看完整词条/ }));
    const recallDetailDialog = await screen.findByRole('dialog', { name: /词条详情/ });
    await within(recallDetailDialog).findByRole('heading', { name: 'apple' });
    await user.click(within(recallDetailDialog).getByRole('button', { name: '关闭' }));
    // Rating buttons still visible (flipped state preserved)!
    expect(screen.getByRole('button', { name: /^认识/ })).toBeTruthy();
  });

  it('CE-17, CE-18, CE-20, CE-21: silent restore priority, generation-unavailable, unmount write protection, A->B->A isolation, and post-commit reload failure', async () => {
    const user = userEvent.setup();
    const bookA = await createWordbook('安全词本', 0);
    await addWordbookWords(bookA.id, [apple, banana], 0);
    await seedPracticedWords(bookA.id, [apple, banana]);

    // Save a note on apple to verify 8A note draft is untouched during spelling reset/refresh.
    await saveWordNote(apple, { text: '我的笔记', examples: [] }, 0, null);

    // CE-21 (WordDetail): commit succeeds, then getWordLearningHistory reload fails -> distinct banner, read-only recheck!
    renderApp(wordPath(apple));
    await screen.findByRole('heading', { name: 'apple' });
    await user.click(await screen.findByRole('button', { name: '重置拼写状态' }));
    const resetDialog = await screen.findByRole('dialog', { name: '重置拼写状态' });
    await within(resetDialog).findByText('确定重置「apple」的拼写状态？');

    const resetSpy = vi.spyOn(spellingResetService, 'resetSpellingState');
    const histSpy = vi
      .spyOn(wordHistoryService, 'getWordLearningHistory')
      .mockRejectedValueOnce(new Error('post-commit-read-timeout'));

    await user.click(within(resetDialog).getByRole('button', { name: '确认重置拼写状态' }));
    await screen.findByText(/重置已提交，当前状态暂时无法重新读取/);
    expect(screen.queryByRole('button', { name: '重置拼写状态' })).toBeNull();
    expect(resetSpy).toHaveBeenCalledTimes(1);

    // Clicking read-only recheck calls ONLY getWordLearningHistory, NEVER resetSpellingState!
    histSpy.mockRestore();
    await user.click(screen.getByRole('button', { name: '重新核对状态' }));
    await screen.findByText(/当前无有效拼写卡片状态（未拼写，当前进度已重置），仍保留 1 条历史拼写记录/);
    expect(resetSpy).toHaveBeenCalledTimes(1);
    cleanup();

    // CE-20: unmount while resetSpellingState is in flight keeps hasAppWrites() true until settlement!
    const deferredWrite = createDeferred<spellingResetService.SpellingResetResult>();
    vi.spyOn(spellingResetService, 'resetSpellingState').mockImplementationOnce(async () => {
      return deferredWrite.promise;
    });
    const { unmount } = renderApp(wordPath(banana));
    await screen.findByRole('heading', { name: 'banana' });
    await user.click(await screen.findByRole('button', { name: '重置拼写状态' }));
    const dialog20 = await screen.findByRole('dialog', { name: '重置拼写状态' });
    await within(dialog20).findByText('确定重置「banana」的拼写状态？');
    await user.click(within(dialog20).getByRole('button', { name: '确认重置拼写状态' }));

    await waitFor(() => expect(hasAppWrites()).toBe(true));
    unmount();
    expect(hasAppWrites()).toBe(true);
    await act(async () => {
      deferredWrite.resolve({
        resetCount: 1,
        resetWordIds: [banana],
        affectedWordbookIds: [bookA.id],
        generation: 0,
      });
      await Promise.resolve();
    });
    await waitFor(() => expect(hasAppWrites()).toBe(false));
    vi.restoreAllMocks();

    // CE-20 (A -> B -> A late preview isolation)
    const deferredPreviewA = createDeferred<spellingResetService.SpellingResetPreview>();
    const origPreview = spellingResetService.previewSpellingReset;
    let interceptFirst = true;
    vi.spyOn(spellingResetService, 'previewSpellingReset').mockImplementation((req) => {
      if (interceptFirst && req.wordIds[0] === banana) {
        interceptFirst = false;
        return deferredPreviewA.promise;
      }
      return origPreview(req);
    });

    function SwitchableWordDetail() {
      const [wid, setWid] = useState<WordId>(banana);
      return (
        <div>
          <button type="button" onClick={() => setWid(apple)}>
            切到apple
          </button>
          <button type="button" onClick={() => setWid(banana)}>
            切回banana
          </button>
          <WordDetail validWordId={wid} />
        </div>
      );
    }

    render(
      <MemoryRouter>
        <DataGenerationProvider restored={false}>
          <SettingsProvider>
            <DictionaryProvider>
              <WordbooksProvider>
                <ToastProvider>
                  <SwitchableWordDetail />
                </ToastProvider>
              </WordbooksProvider>
            </DictionaryProvider>
          </SettingsProvider>
        </DataGenerationProvider>
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: 'banana' });
    await user.click(await screen.findByRole('button', { name: '重置拼写状态' }));
    await screen.findByText('正在核对拼写状态与影响范围…');
    // Switch A -> B -> A while A's preview is still pending!
    await user.click(screen.getByRole('button', { name: '切到apple' }));
    await screen.findByRole('heading', { name: 'apple' });
    await user.click(screen.getByRole('button', { name: '切回banana' }));
    await screen.findByRole('heading', { name: 'banana' });
    await act(async () => {
      deferredPreviewA.reject(new Error('late-stale-error'));
      await Promise.resolve();
    });
    expect(screen.queryByRole('dialog', { name: '重置拼写状态' })).toBeNull();
    cleanup();
    vi.restoreAllMocks();

    // CE-17 (silent restore without broadcast) & CE-18 (generation-unavailable)
    const backupService = createBackupService(db);
    const exported = await backupService.exportBackup();
    const validated = await backupService.validateBackup(exported.text);

    renderApp(wordPath(banana));
    await screen.findByRole('heading', { name: 'banana' });
    await user.click(await screen.findByRole('button', { name: '重置拼写状态' }));
    const dialog17 = await screen.findByRole('dialog', { name: '重置拼写状态' });
    await within(dialog17).findByText('确定重置「banana」的拼写状态？');

    // Silent restore directly on isolated service instance (NO BroadcastChannel!) -> generation advances 0 -> 1.
    const prep = await backupService.prepareRestore(validated, 0);
    await backupService.restoreBackup(prep, true);
    expect(await getDataGeneration()).toBe(1);

    await user.click(within(dialog17).getByRole('button', { name: '确认重置拼写状态' }));
    await within(dialog17).findByText(/数据已恢复，旧操作未执行/);
    expect(within(dialog17).queryByRole('button', { name: '确认重置拼写状态' })).toBeNull();
    expect(await db.spellingCards.get(banana)).toBeDefined();
    cleanup();

    // CE-18: generation-unavailable shows distinct non-restore error + read-only retry, no confirm button.
    vi.spyOn(spellingResetService, 'previewSpellingReset').mockRejectedValueOnce(
      new DataGenerationError('generation-unavailable'),
    );
    renderApp(wordPath(banana));
    await screen.findByRole('heading', { name: 'banana' });
    await user.click(await screen.findByRole('button', { name: '重置拼写状态' }));
    const dialog18 = await screen.findByRole('dialog', { name: '重置拼写状态' });
    await within(dialog18).findByText(/无法确认本地数据代次/);
    expect(within(dialog18).queryByText(/数据已恢复/)).toBeNull();
    expect(within(dialog18).queryByRole('button', { name: '确认重置拼写状态' })).toBeNull();
    expect(within(dialog18).getByRole('button', { name: '重新核对' })).toBeTruthy();
    void dataGeneration;
  });

  it('CE-19/21/24 (UI): busy dialog blocks Escape/backdrop, WordbookDetail post-commit reload failure & foreground sync without clobbering 8A note draft', async () => {
    const user = userEvent.setup();
    const gen = await getDataGeneration();
    const bookA = await createWordbook('同步词本', gen);
    await addWordbookWords(bookA.id, [apple, banana], gen);
    await seedPracticedWords(bookA.id, [apple, banana]);

    // 1. WordbookDetail post-commit reload failure (CE-21) + busy Escape protection (CE-19)
    renderApp(bookPath(bookA.id));
    await screen.findByText('apple');
    await user.click(screen.getByRole('button', { name: '选择' }));
    await user.click(screen.getByRole('checkbox', { name: /apple/ }));
    await user.click(screen.getByRole('button', { name: '重置拼写' }));

    const dialog = await screen.findByRole('dialog', { name: '批量重置拼写状态' });
    await within(dialog).findByText('确定重置这 1 个单词的拼写状态？');

    const deferredReset = createDeferred<spellingResetService.SpellingResetResult>();
    const origReset = spellingResetService.resetSpellingState;
    const resetSpy = vi.spyOn(spellingResetService, 'resetSpellingState').mockImplementationOnce(async (input, g) => {
      const realResult = await origReset(input, g);
      await deferredReset.promise;
      return realResult;
    });
    const statsSpy = vi
      .spyOn(wordbookService, 'getWordbookStats')
      .mockRejectedValueOnce(new Error('reload-stats-failed'));

    await user.click(within(dialog).getByRole('button', { name: '确认重置拼写状态' }));
    // While busy: Escape cannot close the dialog!
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog', { name: '批量重置拼写状态' })).toBeTruthy();

    await act(async () => {
      deferredReset.resolve({
        resetCount: 1,
        resetWordIds: [apple],
        affectedWordbookIds: [bookA.id],
        generation: gen,
      });
      await Promise.resolve();
    });

    await screen.findByText(/重置已提交，当前状态暂时无法重新读取/);
    expect(resetSpy).toHaveBeenCalledTimes(1);
    statsSpy.mockRestore();
    await user.click(screen.getByRole('button', { name: '重新核对状态' }));
    await waitFor(() =>
      expect(screen.queryByText(/重置已提交，当前状态暂时无法重新读取/)).toBeNull(),
    );
    expect(resetSpy).toHaveBeenCalledTimes(1);
    cleanup();
    vi.restoreAllMocks();

    // 2. WordDetail foreground return syncs cross-tab spelling reset WITHOUT touching open 8A note draft!
    await saveWordNote(banana, { text: '原笔记', examples: [] }, gen, null);
    renderApp(wordPath(banana));
    await screen.findByRole('heading', { name: 'banana' });
    await screen.findByRole('button', { name: '重置拼写状态' });
    await user.click(screen.getByRole('button', { name: '编辑' }));
    const noteBox = screen.getByLabelText('笔记') as HTMLTextAreaElement;
    await user.clear(noteBox);
    await user.type(noteBox, '未保存草稿内容');
    expect(noteBox.value).toBe('未保存草稿内容');

    // Another tab resets banana's spelling state while this tab is in background.
    const bgPreview = await spellingResetService.previewSpellingReset({
      source: { kind: 'word' },
      wordIds: [banana],
      expectedGeneration: gen,
    });
    await spellingResetService.resetSpellingState(
      {
        source: bgPreview.source,
        wordIds: bgPreview.wordIds,
        confirmation: bgPreview.confirmation,
        confirmed: true,
      },
      gen,
    );

    // Trigger foreground focus -> spelling status updates to unpracticed, note draft intact!
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await screen.findByText(/当前无有效拼写卡片状态（未拼写，当前进度已重置），仍保留 1 条历史拼写记录/);
    expect((screen.getByLabelText('笔记') as HTMLTextAreaElement).value).toBe('未保存草稿内容');
  });
});
