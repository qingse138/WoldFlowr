// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../components/Toast';
import { bookPath, wordPath } from '../../components/format';
import { db } from '../../db/instance';
import { DataGenerationProvider } from '../../hooks/useDataGeneration';
import { DictionaryProvider } from '../../hooks/useDictionaryStatus';
import { SettingsProvider } from '../../hooks/useSettings';
import { WordbooksProvider } from '../../hooks/useWordbooks';
import { now } from '../../lib/clock';
import { studyDateAt } from '../../lib/study-day';
import { createWordId } from '../../lib/word-identity';
import { createBackupService } from '../../services/backup';
import * as dataGeneration from '../../services/data-generation';
import { DataGenerationError, getDataGeneration } from '../../services/data-generation';
import * as learningWordListService from '../../services/learning-word-list';
import * as spellingResetService from '../../services/spelling-reset';
import {
  createSpellingRequestId,
  getSpellingSession,
  startSpellingSession,
  submitSpellingAnswer,
  type SpellingSessionView,
} from '../../services/spelling-sessions';
import * as wordHistoryService from '../../services/word-learning-history';
import * as wordbookService from '../../services/wordbooks';
import {
  addWordbookWords,
  createWordbook,
  removeWordbookWords,
  setActiveWordbook,
} from '../../services/wordbooks';
import type { WordId } from '../../types';
import { WordDetail } from '../WordDetailPage';
import { WordbookDetail } from '../WordbookDetailPage';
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

const apple = createWordId('apple');
const banana = createWordId('banana');
const cherry = createWordId('cherry');

function renderSwitchableWordDetail(initialWordId: WordId) {
  function Harness() {
    const [wordId, setWordId] = useState<WordId>(initialWordId);
    return (
      <MemoryRouter>
        <DataGenerationProvider restored={false}>
          <DictionaryProvider>
            <SettingsProvider>
              <WordbooksProvider>
                <ToastProvider>
                  <div>
                    <button type="button" onClick={() => setWordId(apple)}>
                      switch-apple
                    </button>
                    <button type="button" onClick={() => setWordId(banana)}>
                      switch-banana
                    </button>
                  </div>
                  <WordDetail validWordId={wordId} />
                </ToastProvider>
              </WordbooksProvider>
            </SettingsProvider>
          </DictionaryProvider>
        </DataGenerationProvider>
      </MemoryRouter>
    );
  }
  return render(<Harness />);
}

function renderSwitchableWordbookDetail(bookAId: string, bookBId: string) {
  function Harness() {
    const [currentBookId, setCurrentBookId] = useState<string>(bookAId);
    return (
      <MemoryRouter>
        <DataGenerationProvider restored={false}>
          <DictionaryProvider>
            <SettingsProvider>
              <WordbooksProvider>
                <ToastProvider>
                  <div>
                    <button type="button" onClick={() => setCurrentBookId(bookAId)}>
                      switch-book-A
                    </button>
                    <button type="button" onClick={() => setCurrentBookId(bookBId)}>
                      switch-book-B
                    </button>
                  </div>
                  <WordbookDetail bookId={currentBookId} embedded />
                </ToastProvider>
              </WordbooksProvider>
            </SettingsProvider>
          </DictionaryProvider>
        </DataGenerationProvider>
      </MemoryRouter>
    );
  }
  return render(<Harness />);
}

describe('spelling-reset UI review fixes (NB-1 UI, NB-5a..h, NB-6a..d, NB-7a..d, NB-9a..c)', () => {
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

  async function seedPracticedWords(bookId: string, wordIds: WordId[]) {
    const gen = await getDataGeneration();
    await setActiveWordbook(bookId, gen);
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
      await submitSpellingAnswer(
        {
          sessionId: current.session.id,
          operationId: current.current.operationId,
          answer: id.slice('word:v1:'.length),
          activeDurationMs: 1_500,
        },
        gen,
      );
      current = await getSpellingSession(current.session.id);
    }
    return started.session.id;
  }

  async function silentRestoreFromBackupText(backupText: string) {
    const gen = await getDataGeneration();
    const isolatedBackup = createBackupService(db, now);
    const validated = await isolatedBackup.validateBackup(backupText);
    const prep = await isolatedBackup.prepareRestore(validated, gen);
    const res = await isolatedBackup.restoreBackup(prep, true);
    expect(res.status).toBe('restored');
    return await getDataGeneration();
  }

  it('NB-1 UI: SpellingResetSheet accurately explains temp-removed member blocking without misleading wordbook ownership', async () => {
    const user = userEvent.setup();
    const gen = await getDataGeneration();
    const bookA = await createWordbook('原词本A', gen);
    const bookB = await createWordbook('其他词本B', gen);
    await addWordbookWords(bookA.id, [apple, banana], gen);
    await addWordbookWords(bookB.id, [apple], gen);
    await seedPracticedWords(bookA.id, [apple, banana]);

    // Start active session in A staying on apple, then remove apple from A without advancing position.
    await setActiveWordbook(bookA.id, gen);
    await startSpellingSession(
      {
        prompt: 'translation',
        selection: 'manual',
        wordIds: [apple, banana],
        requestId: createSpellingRequestId(),
        wordbookId: bookA.id,
        studyDate: studyDateAt(now(), 240),
      },
      gen,
    );
    await removeWordbookWords(bookA.id, [apple], gen);

    renderApp(wordPath(apple));
    const resetBtn = await screen.findByRole('button', { name: '重置拼写状态' });
    await user.click(resetBtn);

    const dialog = await screen.findByRole('dialog', { name: '重置拼写状态' });
    await within(dialog).findByText(/即使该单词已经移出原词本，也需要先处理该轮次/);
    expect(within(dialog).getByText(/来源词本：原词本A/)).toBeTruthy();
    expect(within(dialog).getByText(/apple.*已移出「原词本A」/)).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: '确认重置拼写状态' })).toBeNull();
  });

  it('NB-5a, NB-5c, NB-5g: WordDetail post-commit silent restore (both before callback and during history reload) prevents false success toast & G+1 state pollution, and terminal restore cannot be overwritten', async () => {
    const user = userEvent.setup();
    const gen0 = await getDataGeneration();
    const bookA = await createWordbook('恢复词本', gen0);
    await addWordbookWords(bookA.id, [apple], gen0);
    await seedPracticedWords(bookA.id, [apple]);

    // Export backup BEFORE reset (contains apple's spellingCard!).
    const backupText = (await createBackupService(db, now).exportBackup()).text;

    // --- NB-5a: Silent restore happens AFTER resetSpellingState commits in G, BEFORE callback resumes ---
    const realReset = spellingResetService.resetSpellingState;
    const delayedCommit = createDeferred<Awaited<ReturnType<typeof realReset>>>();
    const resetSpy = vi.spyOn(spellingResetService, 'resetSpellingState').mockImplementation(
      async (input, g) => {
        const res = await realReset(input, g);
        return delayedCommit.promise.then(() => res);
      },
    );

    renderApp(wordPath(apple));
    await user.click(await screen.findByRole('button', { name: '重置拼写状态' }));
    const dialog = await screen.findByRole('dialog', { name: '重置拼写状态' });
    await within(dialog).findByText(/确定重置「apple」的拼写状态/);

    await user.click(within(dialog).getByRole('button', { name: '确认重置拼写状态' }));
    await waitFor(() => expect(resetSpy).toHaveBeenCalledTimes(1));
    // Verify write actually committed in G (card deleted in DB)
    await waitFor(async () => expect(await db.spellingCards.get(apple)).toBeUndefined());

    // Silent restore in another tab advances generation to G+1 and restores apple's card!
    const gen1 = await silentRestoreFromBackupText(backupText);
    expect(gen1).toBe(gen0 + 1);
    expect(await db.spellingCards.get(apple)).toBeDefined();

    // Release delayed reset callback -> MUST NOT show "已重置" toast, MUST show post-commit restore banner!
    delayedCommit.resolve({
      resetCount: 1,
      resetWordIds: [apple],
      affectedWordbookIds: [bookA.id],
      generation: gen0,
    });

    await screen.findByText(/数据已恢复，刚才提交的重置可能已被恢复覆盖/);
    expect(screen.queryByText(/已重置「apple」的拼写状态/)).toBeNull();
    // Reset button is locked in restored state
    const lockedBtn = screen.queryByRole('button', { name: '重置拼写状态' }) as HTMLButtonElement | null;
    if (lockedBtn) {
      expect(lockedBtn.disabled).toBe(true);
    }

    // NB-5g: Fire foreground focus event -> terminal restored banner MUST NOT be overwritten!
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(screen.getByText(/数据已恢复，刚才提交的重置可能已被恢复覆盖/)).toBeTruthy();

    cleanup();
    vi.restoreAllMocks();

    // --- NB-5c: Silent restore happens DURING post-commit getWordLearningHistory reload ---
    const realHistory = wordHistoryService.getWordLearningHistory;
    const delayedHistory = createDeferred<Awaited<ReturnType<typeof realHistory>>>();
    let interceptNextHistory = false;
    vi.spyOn(wordHistoryService, 'getWordLearningHistory').mockImplementation(async (id, opts) => {
      const res = await realHistory(id, opts);
      if (interceptNextHistory) {
        interceptNextHistory = false;
        return delayedHistory.promise.then(() => res);
      }
      return res;
    });

    renderApp(wordPath(apple));
    await user.click(await screen.findByRole('button', { name: '重置拼写状态' }));
    const dialog2 = await screen.findByRole('dialog', { name: '重置拼写状态' });
    await within(dialog2).findByText(/确定重置「apple」的拼写状态/);

    // Arm history interception right before confirming reset
    interceptNextHistory = true;
    await user.click(within(dialog2).getByRole('button', { name: '确认重置拼写状态' }));
    await waitFor(async () => expect(await db.spellingCards.get(apple)).toBeUndefined());

    // Silent restore DURING history reload advances generation to G+2 and restores card!
    const gen2 = await silentRestoreFromBackupText(backupText);
    expect(gen2).toBe(gen1 + 1);

    // Release history reload -> MUST enter post-commit restore terminal, NO success toast!
    const freshAfterRestore = await realHistory(apple);
    delayedHistory.resolve(freshAfterRestore);

    await screen.findByText(/数据已恢复，刚才提交的重置可能已被恢复覆盖/);
    expect(screen.queryByText(/已重置「apple」的拼写状态/)).toBeNull();
  });

  it('NB-5b & NB-5d: WordbookDetail batch reset post-commit silent restore (before callback & during list reload) prevents false toast and G+1 list pollution', async () => {
    const user = userEvent.setup();
    const gen0 = await getDataGeneration();
    const bookA = await createWordbook('批量恢复词本', gen0);
    await addWordbookWords(bookA.id, [apple, banana], gen0);
    await seedPracticedWords(bookA.id, [apple, banana]);

    const backupText = (await createBackupService(db, now).exportBackup()).text;

    // --- NB-5b: Restore before resetSpellingState callback settles ---
    const realReset = spellingResetService.resetSpellingState;
    const delayedReset = createDeferred<Awaited<ReturnType<typeof realReset>>>();
    vi.spyOn(spellingResetService, 'resetSpellingState').mockImplementation(async (input, g) => {
      const res = await realReset(input, g);
      return delayedReset.promise.then(() => res);
    });

    renderApp(bookPath(bookA.id));
    await screen.findByText('apple');
    await user.click(screen.getByRole('button', { name: '选择' }));
    await user.click(screen.getByRole('button', { name: '全选当前已加载' }));
    await user.click(screen.getByRole('button', { name: '重置拼写' }));

    const dialog = await screen.findByRole('dialog', { name: '批量重置拼写状态' });
    await within(dialog).findByText(/确定重置这 2 个单词的拼写状态/);
    await user.click(within(dialog).getByRole('button', { name: '确认重置拼写状态' }));
    await waitFor(async () => expect(await db.spellingCards.get(apple)).toBeUndefined());

    // Silent restore restores cards & bumps generation G -> G+1
    await silentRestoreFromBackupText(backupText);
    delayedReset.resolve({
      resetCount: 2,
      resetWordIds: [apple, banana],
      affectedWordbookIds: [bookA.id],
      generation: gen0,
    });

    await screen.findByText(/数据已恢复，刚才提交的重置可能已被恢复覆盖/);
    expect(screen.queryByText(/已重置 2 个单词的拼写状态/)).toBeNull();

    cleanup();
    vi.restoreAllMocks();

    // --- NB-5d: Restore DURING post-commit getWordbookStats/listLearningWords reload ---
    const realStats = wordbookService.getWordbookStats;
    const delayedStats = createDeferred<Awaited<ReturnType<typeof realStats>>>();
    let interceptStats = false;
    vi.spyOn(wordbookService, 'getWordbookStats').mockImplementation(async (id) => {
      const res = await realStats(id);
      if (interceptStats) {
        interceptStats = false;
        return delayedStats.promise.then(() => res);
      }
      return res;
    });

    renderApp(bookPath(bookA.id));
    await screen.findByText('apple');
    await user.click(screen.getByRole('button', { name: '选择' }));
    await user.click(screen.getByRole('button', { name: '全选当前已加载' }));
    await user.click(screen.getByRole('button', { name: '重置拼写' }));

    const dialog2 = await screen.findByRole('dialog', { name: '批量重置拼写状态' });
    await within(dialog2).findByText(/确定重置这 2 个单词的拼写状态/);

    interceptStats = true;
    await user.click(within(dialog2).getByRole('button', { name: '确认重置拼写状态' }));
    await waitFor(async () => expect(await db.spellingCards.get(apple)).toBeUndefined());

    // Restore DURING stats reload!
    await silentRestoreFromBackupText(backupText);
    delayedStats.resolve(await realStats(bookA.id));

    await screen.findByText(/数据已恢复，刚才提交的重置可能已被恢复覆盖/);
    expect(screen.queryByText(/已重置 2 个单词的拼写状态/)).toBeNull();
  });

  it('NB-5e, NB-5f, NB-5h: post-commit generation-unavailable vs ordinary reload failure vs same-generation other-tab re-practice (all zero extra writes)', async () => {
    const user = userEvent.setup();
    const gen = await getDataGeneration();
    const bookA = await createWordbook('重核词本', gen);
    await addWordbookWords(bookA.id, [apple, banana], gen);
    await seedPracticedWords(bookA.id, [apple, banana]);

    // --- NB-5e: Post-commit generation-unavailable (never misreported as restored!) ---
    const realGetGen = dataGeneration.getDataGeneration;
    let failGenCount = 0;
    vi.spyOn(dataGeneration, 'getDataGeneration').mockImplementation(async () => {
      if (failGenCount > 0) {
        failGenCount -= 1;
        throw new DataGenerationError('generation-unavailable');
      }
      return realGetGen();
    });
    const resetSpy = vi.spyOn(spellingResetService, 'resetSpellingState');

    renderApp(wordPath(apple));
    await user.click(await screen.findByRole('button', { name: '重置拼写状态' }));
    const dialog = await screen.findByRole('dialog', { name: '重置拼写状态' });
    await within(dialog).findByText(/确定重置「apple」的拼写状态/);

    failGenCount = 1;
    await user.click(within(dialog).getByRole('button', { name: '确认重置拼写状态' }));

    await screen.findByText(/重置已提交，但暂时无法核实当前数据代次/);
    expect(screen.queryByText(/数据已恢复/)).toBeNull();
    expect(resetSpy).toHaveBeenCalledTimes(1);

    // NB-5h: Before clicking read-only recheck, another tab re-practices apple in the SAME generation!
    await seedPracticedWords(bookA.id, [apple]);
    expect(await db.spellingCards.get(apple)).toBeDefined();

    // Click read-only recheck -> MUST show new practiced state and NEVER call resetSpellingState again!
    await user.click(screen.getByRole('button', { name: '重新核对状态' }));
    await screen.findByText(/已重新核对最新拼写状态/);
    expect(resetSpy).toHaveBeenCalledTimes(1);
    expect(await db.spellingCards.get(apple)).toBeDefined();
    // Reset button is available again because apple now has a new real practiced card!
    expect(await screen.findByRole('button', { name: '重置拼写状态' })).toBeTruthy();

    cleanup();
    vi.restoreAllMocks();

    // --- NB-5f: Post-commit ordinary business reload failure -> committed semantics + read-only retry ---
    const realHistory = wordHistoryService.getWordLearningHistory;
    let failNextHistory = false;
    vi.spyOn(wordHistoryService, 'getWordLearningHistory').mockImplementation(async (id, opts) => {
      if (failNextHistory) {
        failNextHistory = false;
        throw new Error('simulated-history-read-timeout');
      }
      return realHistory(id, opts);
    });
    const resetSpy2 = vi.spyOn(spellingResetService, 'resetSpellingState');

    renderApp(wordPath(banana));
    await user.click(await screen.findByRole('button', { name: '重置拼写状态' }));
    const dialog2 = await screen.findByRole('dialog', { name: '重置拼写状态' });
    await within(dialog2).findByText(/确定重置「banana」的拼写状态/);

    failNextHistory = true;
    await user.click(within(dialog2).getByRole('button', { name: '确认重置拼写状态' }));

    await screen.findByText(/重置已提交，当前状态暂时无法重新读取/);
    expect(screen.queryByText(/重置未提交/)).toBeNull();
    expect(resetSpy2).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: '重新核对状态' }));
    await screen.findByText(/已重新核对最新拼写状态/);
    expect(resetSpy2).toHaveBeenCalledTimes(1);
    expect(await db.spellingCards.get(banana)).toBeUndefined();
  });

  it('NB-6a, NB-6b, NB-6c, NB-6d: WordDetail A->B->A late reload resolve/reject, recheck switch isolation, and concurrent refresh preserving expanded FSRS state', async () => {
    const user = userEvent.setup();
    const gen = await getDataGeneration();
    const bookA = await createWordbook('切词词本', gen);
    await addWordbookWords(bookA.id, [apple, banana], gen);
    await seedPracticedWords(bookA.id, [apple, banana]);

    // --- NB-6a: A resets -> hang post-reset history reload -> switch to B -> another tab re-practices A -> switch back to A -> expand FSRS -> resolve old A reload with null card ---
    const realHistory = wordHistoryService.getWordLearningHistory;
    const staleAppleReload = createDeferred<Awaited<ReturnType<typeof realHistory>>>();
    let captureFirstPostResetApple = false;
    vi.spyOn(wordHistoryService, 'getWordLearningHistory').mockImplementation(async (id, opts) => {
      if (captureFirstPostResetApple && id === apple) {
        captureFirstPostResetApple = false;
        return staleAppleReload.promise;
      }
      return realHistory(id, opts);
    });

    renderSwitchableWordDetail(apple);
    await screen.findByRole('button', { name: '重置拼写状态' });
    await user.click(screen.getByRole('button', { name: '重置拼写状态' }));
    const dialog = await screen.findByRole('dialog', { name: '重置拼写状态' });
    await within(dialog).findByText(/确定重置「apple」的拼写状态/);

    captureFirstPostResetApple = true;
    await user.click(within(dialog).getByRole('button', { name: '确认重置拼写状态' }));
    await waitFor(async () => expect(await db.spellingCards.get(apple)).toBeUndefined());

    // Switch A -> B
    await user.click(screen.getByRole('button', { name: 'switch-banana' }));
    await screen.findByRole('heading', { name: 'banana' });

    // Another tab re-practices apple!
    await seedPracticedWords(bookA.id, [apple]);
    expect(await db.spellingCards.get(apple)).toBeDefined();

    // Switch B -> A (visit 2 loads the NEW practiced apple card!)
    await user.click(screen.getByRole('button', { name: 'switch-apple' }));
    await screen.findByRole('button', { name: '重置拼写状态' });

    // User expands FSRS parameters panel on visit 2!
    const fsrsToggle = screen.getByRole('button', { name: /展开拼写 FSRS 参数/ });
    await user.click(fsrsToggle);
    expect(fsrsToggle.getAttribute('aria-expanded')).toBe('true');

    // Now resolve the STALE visit-1 reload with spellingCard: null!
    const staleNullHistory = {
      ...(await realHistory(apple)),
      spellingCard: null,
    };
    await act(async () => {
      staleAppleReload.resolve(staleNullHistory);
    });

    // Visit 2 MUST NOT be overwritten: reset button still present, FSRS still expanded!
    expect(screen.getByRole('button', { name: '重置拼写状态' })).toBeTruthy();
    expect(fsrsToggle.getAttribute('aria-expanded')).toBe('true');

    // NB-6d: Same-word silent foreground refresh preserves FSRS expanded state when card still exists!
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(fsrsToggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: '重置拼写状态' })).toBeTruthy();

    cleanup();
    vi.restoreAllMocks();

    // --- NB-6b & NB-6c: A->B->A late REJECT does not inject reload-failed banner; recheck during switch is isolated ---
    const staleRejectReload = createDeferred<Awaited<ReturnType<typeof realHistory>>>();
    let captureRejectReload = false;
    vi.spyOn(wordHistoryService, 'getWordLearningHistory').mockImplementation(async (id, opts) => {
      if (captureRejectReload && id === apple) {
        captureRejectReload = false;
        return staleRejectReload.promise;
      }
      return realHistory(id, opts);
    });

    renderSwitchableWordDetail(apple);
    await user.click(await screen.findByRole('button', { name: '重置拼写状态' }));
    const dialog2 = await screen.findByRole('dialog', { name: '重置拼写状态' });
    await within(dialog2).findByText(/确定重置「apple」的拼写状态/);

    captureRejectReload = true;
    await user.click(within(dialog2).getByRole('button', { name: '确认重置拼写状态' }));
    await waitFor(async () => expect(await db.spellingCards.get(apple)).toBeUndefined());

    // Switch A -> B -> A
    await user.click(screen.getByRole('button', { name: 'switch-banana' }));
    await screen.findByRole('heading', { name: 'banana' });
    await user.click(screen.getByRole('button', { name: 'switch-apple' }));
    await screen.findByText(/当前无有效拼写卡片状态/);

    // Reject stale visit-1 reload -> visit 2 MUST NOT show reload-failed banner!
    await act(async () => {
      staleRejectReload.reject(new Error('stale-visit-1-failure'));
    });
    expect(screen.queryByText(/当前状态暂时无法重新读取/)).toBeNull();

    // --- NB-6c: Switch word while handleRecheckSpellingAfterReset is in flight -> old recheck resolve/reject/finally does not pollute new word ---
    cleanup();
    vi.restoreAllMocks();
    await seedPracticedWords(bookA.id, [apple]);
    const recheckDeferred = createDeferred<Awaited<ReturnType<typeof realHistory>>>();
    let stage: 'idle' | 'fail-first' | 'hang-recheck' = 'idle';
    vi.spyOn(wordHistoryService, 'getWordLearningHistory').mockImplementation(async (id, opts) => {
      if (id === apple && stage === 'fail-first') {
        stage = 'hang-recheck';
        throw new Error('post-reset-read-error');
      }
      if (id === apple && stage === 'hang-recheck') {
        stage = 'idle';
        return recheckDeferred.promise;
      }
      return realHistory(id, opts);
    });

    renderSwitchableWordDetail(apple);
    await user.click(await screen.findByRole('button', { name: '重置拼写状态' }));
    const dialog3 = await screen.findByRole('dialog', { name: '重置拼写状态' });
    await within(dialog3).findByText(/确定重置「apple」的拼写状态/);
    stage = 'fail-first';
    await user.click(within(dialog3).getByRole('button', { name: '确认重置拼写状态' }));
    await screen.findByText(/重置已提交，当前状态暂时无法重新读取/);

    // Trigger handleRecheckSpellingAfterReset (hangs on recheckDeferred), then switch to banana!
    await user.click(screen.getByRole('button', { name: '重新核对状态' }));
    await user.click(screen.getByRole('button', { name: 'switch-banana' }));
    await screen.findByRole('heading', { name: 'banana' });

    // Resolve stale apple recheck -> MUST NOT show apple recheck toast or pollute banana!
    const appleAfter = await realHistory(apple);
    await act(async () => {
      recheckDeferred.resolve(appleAfter);
    });
    expect(screen.queryByText(/已重新核对最新拼写状态/)).toBeNull();
    expect(screen.getByRole('heading', { name: 'banana' })).toBeTruthy();
  });

  it('NB-7a, NB-7b, NB-7c, NB-7d: WordbookDetail A->B, A->B->A, and query-change isolate stale Toast, selection clearing, error state, and busy lock', async () => {
    const user = userEvent.setup();
    const gen = await getDataGeneration();
    const bookA = await createWordbook('词本甲', gen);
    const bookB = await createWordbook('词本乙', gen);
    await addWordbookWords(bookA.id, [apple, banana], gen);
    await addWordbookWords(bookB.id, [cherry], gen);
    await seedPracticedWords(bookA.id, [apple, banana]);
    await seedPracticedWords(bookB.id, [cherry]);

    // --- NB-7a & NB-7d: Book A reset in flight -> switch to Book B & select cherry -> release A's reset -> B gets NO stale toast and keeps its selection! ---
    const realReset = spellingResetService.resetSpellingState;
    const delayedBookAReset = createDeferred<Awaited<ReturnType<typeof realReset>>>();
    let delayOnce = true;
    vi.spyOn(spellingResetService, 'resetSpellingState').mockImplementation(async (input, g) => {
      const res = await realReset(input, g);
      if (delayOnce) {
        delayOnce = false;
        return delayedBookAReset.promise.then(() => res);
      }
      return res;
    });

    renderSwitchableWordbookDetail(bookA.id, bookB.id);
    await screen.findByText('apple');
    await user.click(screen.getByRole('button', { name: '选择' }));
    await user.click(screen.getByRole('checkbox', { name: /apple/ }));
    await user.click(screen.getByRole('button', { name: '重置拼写' }));

    const dialogA = await screen.findByRole('dialog', { name: '批量重置拼写状态' });
    await within(dialogA).findByText(/确定重置这 1 个单词的拼写状态/);
    await user.click(within(dialogA).getByRole('button', { name: '确认重置拼写状态' }));
    await waitFor(async () => expect(await db.spellingCards.get(apple)).toBeUndefined());

    // Switch to Book B while A's callback is still pending, and select cherry in B!
    await user.click(screen.getByRole('button', { name: 'switch-book-B' }));
    await screen.findByText('cherry');
    await user.click(screen.getByRole('button', { name: '选择' }));
    await user.click(screen.getByRole('checkbox', { name: /cherry/ }));
    expect(screen.getByText(/来源词本：「词本乙」 · 已选 1 项/)).toBeTruthy();

    // Release delayed A reset!
    await act(async () => {
      delayedBookAReset.resolve({
        resetCount: 1,
        resetWordIds: [apple],
        affectedWordbookIds: [bookA.id],
        generation: gen,
      });
    });

    // Book B MUST NOT receive A's success Toast, and B's selection MUST remain intact!
    expect(screen.queryByText(/已重置 1 个单词的拼写状态/)).toBeNull();
    expect(screen.getByText(/来源词本：「词本乙」 · 已选 1 项/)).toBeTruthy();

    // --- NB-7b: Switch B -> A (visit 2), verify A is NOT stuck permanently busy and can reset banana! ---
    await user.click(screen.getByRole('button', { name: 'switch-book-A' }));
    await screen.findByText('banana');
    await user.click(screen.getByRole('button', { name: '选择' }));
    await user.click(screen.getByRole('checkbox', { name: /banana/ }));
    await user.click(screen.getByRole('button', { name: '重置拼写' }));
    const dialogA2 = await screen.findByRole('dialog', { name: '批量重置拼写状态' });
    await within(dialogA2).findByText(/确定重置这 1 个单词的拼写状态/);
    await user.click(within(dialogA2).getByRole('button', { name: '确认重置拼写状态' }));
    await screen.findByText(/已重置 1 个单词的拼写状态/);
    expect(await db.spellingCards.get(banana)).toBeUndefined();

    cleanup();
    vi.restoreAllMocks();

    // --- NB-7c: Same wordbook query change (search) during post-commit reload isolates stale Toast! ---
    await seedPracticedWords(bookA.id, [apple, banana]);
    const realList = learningWordListService.listLearningWords;
    const delayedReload = createDeferred<Awaited<ReturnType<typeof realList>>>();
    let capturePostResetList = false;
    vi.spyOn(learningWordListService, 'listLearningWords').mockImplementation(async (...args) => {
      const res = await realList(...args);
      if (capturePostResetList) {
        capturePostResetList = false;
        return delayedReload.promise.then(() => res);
      }
      return res;
    });

    renderApp(bookPath(bookA.id));
    await screen.findByText('apple');
    await user.click(screen.getByRole('button', { name: '选择' }));
    await user.click(screen.getByRole('checkbox', { name: /apple/ }));
    await user.click(screen.getByRole('button', { name: '重置拼写' }));
    const dialogQ = await screen.findByRole('dialog', { name: '批量重置拼写状态' });
    await within(dialogQ).findByText(/确定重置这 1 个单词的拼写状态/);

    capturePostResetList = true;
    await user.click(within(dialogQ).getByRole('button', { name: '确认重置拼写状态' }));
    await waitFor(async () => expect(await db.spellingCards.get(apple)).toBeUndefined());

    // Change search query on the SAME wordbook while old post-commit reload is still pending!
    const searchInput = screen.getByRole('searchbox', { name: '搜索单词本成员' });
    await user.type(searchInput, 'banana');
    await waitFor(() => {
      expect(screen.queryByText('apple')).toBeNull();
      expect(screen.getByText('banana')).toBeTruthy();
    });

    // Release old query's post-commit reload -> MUST NOT show stale Toast or clobber filtered view!
    await act(async () => {
      delayedReload.resolve({ total: 2, items: [] });
    });
    expect(screen.queryByText(/已重置 1 个单词的拼写状态/)).toBeNull();
    expect(screen.getByText('banana')).toBeTruthy();
  });

  it('NB-9a, NB-9b, NB-9c: synchronous ref guard blocks same-tick preview reload + confirm click, failed re-read blocks confirm, and overlapping re-reads honor latest finally', async () => {
    const user = userEvent.setup();
    const gen = await getDataGeneration();
    const bookA = await createWordbook('同步加固词本', gen);
    await addWordbookWords(bookA.id, [apple], gen);
    await seedPracticedWords(bookA.id, [apple]);

    const realPreview = spellingResetService.previewSpellingReset;
    const resetSpy = vi.spyOn(spellingResetService, 'resetSpellingState');

    // --- NB-9a & NB-9c on WordDetail: valid preview enabled -> SAME event loop tick triggers real re-read + clicks enabled confirmBtn -> 0 calls! ---
    let callIdx = 0;
    const d2 = createDeferred<Awaited<ReturnType<typeof realPreview>>>();
    const d3 = createDeferred<Awaited<ReturnType<typeof realPreview>>>();
    vi.spyOn(spellingResetService, 'previewSpellingReset').mockImplementation(async (req) => {
      callIdx += 1;
      if (callIdx === 1) {
        return realPreview(req);
      }
      if (callIdx === 2) {
        return d2.promise;
      }
      if (callIdx === 3) {
        return d3.promise;
      }
      throw new Error('transient-preview-error-nb9b');
    });

    renderApp(wordPath(apple));
    const openBtn = await screen.findByRole('button', { name: '重置拼写状态' });
    await user.click(openBtn);
    const dialog = await screen.findByRole('dialog', { name: '重置拼写状态' });
    await within(dialog).findByText(/确定重置「apple」的拼写状态/);
    const confirmBtn = within(dialog).getByRole('button', { name: '确认重置拼写状态' }) as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(false);

    // NB-9a: Same event loop tick triggers real re-preview (callIdx=2 -> d2 pending) AND clicks previously enabled confirmBtn!
    act(() => {
      fireEvent.click(openBtn);
      fireEvent.click(confirmBtn);
    });
    expect(callIdx).toBe(2);
    expect(resetSpy).toHaveBeenCalledTimes(0);

    // NB-9c: Overlapping re-read (callIdx=3 -> d3 pending) while d2 is still in flight; resolve d2 FIRST!
    // Early d2 finally MUST NOT unlock confirm while d3 is still pending!
    const validPreview = await realPreview({
      source: { kind: 'word' },
      wordIds: [apple],
      expectedGeneration: gen,
    });
    act(() => {
      fireEvent.click(openBtn);
    });
    expect(callIdx).toBe(3);
    await act(async () => {
      d2.resolve(validPreview);
    });
    // Still loading d3 -> confirm is not rendered yet and cannot execute!
    expect(within(dialog).queryByRole('button', { name: '确认重置拼写状态' })).toBeNull();
    expect(resetSpy).toHaveBeenCalledTimes(0);

    // Resolve d3 -> confirm cleanly becomes available again!
    await act(async () => {
      d3.resolve(validPreview);
    });
    const confirmBtnAfterD3 = (await within(dialog).findByRole('button', {
      name: '确认重置拼写状态',
    })) as HTMLButtonElement;
    expect(confirmBtnAfterD3.disabled).toBe(false);

    // NB-9b: Trigger re-read that FAILS (callIdx=4) -> confirm MUST NOT execute!
    act(() => {
      fireEvent.click(openBtn);
      fireEvent.click(confirmBtnAfterD3);
    });
    expect(resetSpy).toHaveBeenCalledTimes(0);
    await within(dialog).findByText(/无法读取拼写重置影响范围：操作失败，请稍后重试/);
    expect(within(dialog).queryByRole('button', { name: '确认重置拼写状态' })).toBeNull();
    expect(within(dialog).getByRole('button', { name: '重新读取影响范围' })).toBeTruthy();

    // --- NB-9a on WordbookDetail: valid batch preview enabled -> SAME tick re-read + confirm click -> 0 calls! ---
    cleanup();
    vi.restoreAllMocks();
    const realPreviewWb = spellingResetService.previewSpellingReset;
    const resetSpyWb = vi.spyOn(spellingResetService, 'resetSpellingState');
    const wbPending = createDeferred<Awaited<ReturnType<typeof realPreviewWb>>>();
    let wbCall = 0;
    vi.spyOn(spellingResetService, 'previewSpellingReset').mockImplementation(async (req) => {
      wbCall += 1;
      if (wbCall === 1) return realPreviewWb(req);
      return wbPending.promise;
    });

    renderApp(bookPath(bookA.id));
    await screen.findByText('apple');
    await user.click(screen.getByRole('button', { name: '选择' }));
    await user.click(screen.getByRole('checkbox', { name: /apple/ }));
    const openWbBtn = screen.getByRole('button', { name: '重置拼写' });
    await user.click(openWbBtn);
    const wbDialog = await screen.findByRole('dialog', { name: '批量重置拼写状态' });
    await within(wbDialog).findByText(/确定重置这 1 个单词的拼写状态/);
    const wbConfirmBtn = within(wbDialog).getByRole('button', {
      name: '确认重置拼写状态',
    }) as HTMLButtonElement;
    expect(wbConfirmBtn.disabled).toBe(false);

    act(() => {
      fireEvent.click(openWbBtn);
      fireEvent.click(wbConfirmBtn);
    });
    expect(wbCall).toBe(2);
    expect(resetSpyWb).toHaveBeenCalledTimes(0);
    expect(await db.spellingCards.get(apple)).toBeDefined();
  });
});
