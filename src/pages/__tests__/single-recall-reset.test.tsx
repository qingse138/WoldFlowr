// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { RecallError } from '../../services/recall-queue';
import * as recallReset from '../../services/recall-reset';
import { startSelectedRecallSession, rateRecall } from '../../services/recall-sessions';
import { saveWordNote } from '../../services/dictionary';
import { snapshot16 } from '../../services/recall-reset-snapshot.test-helper';
import { hasAppWrites } from '../../lib/app-writes';
import { useState } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../components/Toast';
import { wordPath } from '../../components/format';
import { db } from '../../db/instance';
import { DataGenerationProvider } from '../../hooks/useDataGeneration';
import { DictionaryProvider } from '../../hooks/useDictionaryStatus';
import { SettingsProvider } from '../../hooks/useSettings';
import { WordbooksProvider } from '../../hooks/useWordbooks';
import { now } from '../../lib/clock';
import { studyDateAt } from '../../lib/study-day';
import { createWordId } from '../../lib/word-identity';
import { createBackupService } from '../../services/backup';
import { getDataGeneration } from '../../services/data-generation';
import {
  createSpellingRequestId,
  getSpellingSession,
  startSpellingSession,
  submitSpellingAnswer,
  type SpellingSessionView,
} from '../../services/spelling-sessions';
import * as wordHistoryService from '../../services/word-learning-history';
import {
  addWordbookWords,
  createWordbook,
  setActiveWordbook,
} from '../../services/wordbooks';
import type { RecallReview, SpellingReview, WordId } from '../../types';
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

const apple = createWordId('apple');
const banana = createWordId('banana');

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

describe('DEC-02 single recall', () => {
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

  async function seedBulkHistoryReviews(wordId: WordId, spellingCount: number, recallCount = 0) {
    const baseMs = now().getTime() - 10 * 24 * 60 * 60 * 1_000;
    const spellingRows: SpellingReview[] = Array.from({ length: spellingCount }, (_, i) => ({
      id: `nb16-sp-${String(i).padStart(3, '0')}`,
      wordId,
      sessionId: `spelling:nb16-legacy-${Math.floor(i / 10)}`,
      rating: i % 3 === 0 ? 'Hard' : 'Good',
      reviewedAt: baseMs + i * 60_000,
      studyDate: '2026-12-10',
      submission: {
        position: i % 10,
        answer: wordId.slice('word:v1:'.length),
        prompt: 'translation',
        hintsUsed: i % 3 === 0 ? ['first-letter'] : [],
        source: 'daily',
        activeDurationMs: 1_200,
      },
    }));
    if (spellingRows.length > 0) {
      await db.spellingReviews.bulkAdd(spellingRows);
    }

    const recallRows: RecallReview[] = Array.from({ length: recallCount }, (_, i) => ({
      id: `nb16-rc-${String(i).padStart(3, '0')}`,
      wordId,
      sessionId: `recall:nb16-legacy-${Math.floor(i / 10)}`,
      rating: 'Good',
      reviewedAt: baseMs + i * 60_000,
      studyDate: '2026-12-10',
      task: 'review',
    }));
    if (recallRows.length > 0) {
      await db.recallReviews.bulkAdd(recallRows);
    }
  }

  async function rate(book: string) {
    const generation = await getDataGeneration();
    const v = await startSelectedRecallSession(book, [apple], generation);
    if (v?.state !== 'ready') throw Error('missing recall');
    await rateRecall({ sessionId: v.session.id, operationId: v.current.operationId, rating: 'Good' }, generation);
  }

  async function setup() {
    const gen = await getDataGeneration();
    const { id } = await createWordbook('First', gen);
    await addWordbookWords(id, [apple, banana], gen);
    await rate(id);
    return id;
  }

  const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;
  const start = async () => {
    fireEvent.click(await screen.findByRole('button', { name: '重置背诵状态' }));
    return screen.findByRole('button', { name: '确认重置背诵状态' });
  };

  it('R9 spelling without any recall history offers no destructive recall action', async () => {
    const gen = await getDataGeneration();
    const { id } = await createWordbook('Only spelling', gen);
    await addWordbookWords(id, [apple], gen);
    await seedPracticedWords(id, [apple]);
    const before = await snapshot16(db);
    renderApp(wordPath(apple));
    await screen.findByText(/暂无可重置的背诵状态/);
    expect(screen.queryByRole('button', { name: '重置背诵状态' })).toBeNull();
    expect(button('重置拼写状态').disabled).toBe(false);
    expect(await snapshot16(db)).toEqual(before);
  });

  it('R37 R43 R44 escape, cancel, synchronous submission guard, note conflict and separate spelling reset', async () => {
    await seedPracticedWords(await setup(), [apple]);
    renderApp(wordPath(apple));
    await screen.findByRole('button', { name: '重置背诵状态' });
    const before = await snapshot16(db);
    await start();
    expect(document.activeElement).toBe(within(screen.getByRole('dialog')).getByText('取消'));
    fireEvent.keyDown(document, { key: 'Escape' });
    await start();
    fireEvent.click(within(screen.getByRole('dialog')).getByText('取消'));
    expect(await snapshot16(db)).toEqual(before);
    fireEvent.click(button('添加笔记'));
    const draft = screen.getByLabelText('笔记') as HTMLTextAreaElement;
    fireEvent.change(draft, { target: { value: 'draft' } });
    await saveWordNote(apple, { text: 'peer', examples: [] }, await getDataGeneration(), null);
    const submit = vi.spyOn(recallReset, 'resetSingleRecall');
    const confirm = await start();
    act(() => {
      confirm.click();
      confirm.click();
      fireEvent.keyDown(confirm, { key: 'Enter', repeat: true });
      confirm.click();
    });
    expect(submit).toHaveBeenCalledTimes(1);
    await screen.findByText(/暂无可重置的背诵状态/);
    expect(draft.value).toBe('draft');
    fireEvent.click(button('保存笔记'));
    await screen.findByText(/已在其他页面新建笔记/);
    expect(draft.value).toBe('draft');
    expect((await db.wordNotes.get(apple))?.text).toBe('peer');
    expect(await db.spellingCards.get(apple)).toBeDefined();
    fireEvent.click(button('重置拼写状态'));
    fireEvent.click(await screen.findByRole('button', { name: '确认重置拼写状态' }));
    await screen.findByText(/已重置「apple」的拼写状态/);
    expect(await db.spellingCards.get(apple)).toBeUndefined();
    expect(await db.recallReviews.count()).toBe(1);
  });

  it.each(['read', 'generation', 'relearn', 'restore'])('R38 R39 post-commit %s, no repeated write', async mode => {
    const book = await setup();
    const backup = await createBackupService(db, now).exportBackup();
    renderApp(wordPath(apple));
    const confirm = await start();
    const real = wordHistoryService.getWordLearningHistory;
    const gate = createDeferred<void>();
    vi.spyOn(wordHistoryService, 'getWordLearningHistory').mockImplementationOnce(async (...args) => {
      await gate.promise;
      if (mode === 'read') throw Error('read failed');
      return real(...args);
    });
    fireEvent.click(confirm);
    await waitFor(() => expect(wordHistoryService.getWordLearningHistory).toHaveBeenCalled());
    expect(await db.recallCards.get(apple)).toBeUndefined();
    if (mode === 'restore') await silentRestoreFromBackupText(backup.text);
    if (mode === 'relearn') await rate(book);
    const generation = await getDataGeneration();
    if (mode === 'generation') await db.runtimeState.delete('generation');
    await act(async () => gate.resolve());
    if (mode === 'restore') {
      await screen.findByText(/已提交的背诵重置可能已被恢复覆盖/);
      expect(screen.queryByRole('button', { name: '重置背诵状态' })).toBeNull();
    } else if (mode === 'relearn') {
      await screen.findByText(/当前已有新的背诵进度/);
      expect(button('重置背诵状态').disabled).toBe(false);
    } else {
      await screen.findByText(mode === 'read' ? /最新状态尚未核实/ : /暂时无法核实数据代次/);
      if (mode === 'generation') await db.runtimeState.put({ id: 'generation', value: generation });
      const baseline = await snapshot16(db);
      fireEvent.click(button('重新核对背诵状态'));
      await screen.findByText(/暂无可重置的背诵状态/);
      expect(await snapshot16(db)).toEqual(baseline);
    }
    expect(hasAppWrites()).toBe(false);
  });

  it('R40 R48 A-B-A late preview and unmounted in-flight real transaction', async () => {
    await setup();
    const held = createDeferred<recallReset.SingleRecallPreview>();
    const stale = await recallReset.previewSingleRecallReset(apple, await getDataGeneration());
    vi.spyOn(recallReset, 'previewSingleRecallReset').mockReturnValueOnce(held.promise);
    const view = renderSwitchableWordDetail(apple);
    fireEvent.click(await screen.findByRole('button', { name: '重置背诵状态' }));
    fireEvent.click(screen.getByText('switch-banana'));
    await screen.findByRole('heading', { name: 'banana' });
    fireEvent.click(screen.getByText('switch-apple'));
    const confirm = await start();
    await act(async () => held.resolve(stale));
    expect(button('确认重置背诵状态')).toBe(confirm);
    const spy = vi.spyOn(recallReset, 'resetSingleRecall');
    fireEvent.click(confirm);
    expect(hasAppWrites()).toBe(true);
    view.unmount();
    renderSwitchableWordDetail(banana);
    await act(async () => { await spy.mock.results[0].value; });
    expect(hasAppWrites()).toBe(false);
    await screen.findByRole('heading', { name: 'banana' });
    expect(screen.queryByText(/已重置背诵状态/)).toBeNull();
    expect(await db.recallCards.get(apple)).toBeUndefined();
  });

  it('R41 keeps both already expanded histories when totals do not change', async () => {
    await setup();
    await seedBulkHistoryReviews(apple, 22, 22);
    renderApp(wordPath(apple));
    await screen.findByRole('button', { name: /加载更多历史记录/ });
    for (const name of [/加载更多历史记录/, /加载更多拼写记录/]) {
      fireEvent.click(button(name));
      await waitFor(() => expect(screen.queryByRole('button', { name })).toBeNull());
    }
    fireEvent.click(await start());
    await screen.findByText(/暂无可重置的背诵状态/);
    expect(within(screen.getByRole('region', { name: '历史背诵记录' })).getAllByRole('listitem')).toHaveLength(23);
    expect(within(screen.getByRole('region', { name: '历史拼写记录' })).getAllByRole('listitem')).toHaveLength(22);
  });

  it.each(['held', 'success', 'failure'])('R41 R42 late results while newer pages are %s', async stage => {
    await setup();
    await seedBulkHistoryReviews(apple, 25, 25);
    renderApp(wordPath(apple));
    await screen.findByRole('button', { name: /加载更多历史记录/ });
    const real = wordHistoryService.getWordLearningHistory;
    const old = createDeferred<void>();
    const fresh = createDeferred<void>();
    const stalePage = await real(apple, { recall: { offset: 20, limit: 20 }, spelling: { offset: 20, limit: 20 } });
    let current = false;
    vi.spyOn(wordHistoryService, 'getWordLearningHistory').mockImplementation(async (id, opts) => {
      if (opts?.recall?.offset || opts?.spelling?.offset) {
        if (!current) {
          await old.promise;
          return stalePage;
        }
        if (stage === 'failure') throw new RecallError('book-changed');
        await fresh.promise;
      }
      return real(id, opts);
    });
    const more = [/加载更多历史记录/, /加载更多拼写记录/];
    for (const name of more) fireEvent.click(button(name));
    fireEvent.click(await start());
    await screen.findByText(/暂无可重置的背诵状态/);
    current = true;
    for (const name of more) {
      expect(button(name).disabled).toBe(false);
      fireEvent.click(button(name));
    }
    if (stage === 'held') {
      await act(async () => old.reject(new RecallError('session-not-found')));
      for (const name of more) expect(button(name).getAttribute('aria-busy')).toBe('true');
    }
    await act(async () => fresh.resolve());
    if (stage === 'failure') {
      await waitFor(() => expect(screen.getAllByText(/加载更多失败：当前学习的单词本已切换/)).toHaveLength(2));
      await act(async () => old.resolve());
      expect(screen.getAllByText(/加载更多失败：当前学习的单词本已切换/)).toHaveLength(2);
      for (const name of more) expect(button(name).disabled).toBe(false);
    } else {
      await waitFor(() => {
        for (const name of more) expect(screen.queryByRole('button', { name })).toBeNull();
      });
      if (stage === 'success') await act(async () => old.resolve());
      expect(within(screen.getByRole('region', { name: '历史背诵记录' })).getAllByRole('listitem')).toHaveLength(26);
      expect(within(screen.getByRole('region', { name: '历史拼写记录' })).getAllByRole('listitem')).toHaveLength(25);
    }
    expect(screen.queryByText(/找不到该学习会话/)).toBeNull();
    expect(screen.getByText(/暂无可重置的背诵状态/)).toBeTruthy();
  });
});
