// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../components/Toast';
import { consolidationRoundPath } from '../../components/consolidation-ui';
import { wordPath } from '../../components/format';
import { spellingRoundPath } from '../../components/spelling-ui';
import { db } from '../../db/instance';
import { DataGenerationProvider } from '../../hooks/useDataGeneration';
import { DictionaryProvider } from '../../hooks/useDictionaryStatus';
import { SettingsProvider } from '../../hooks/useSettings';
import { WordbooksProvider } from '../../hooks/useWordbooks';
import { now } from '../../lib/clock';
import { studyDateAt } from '../../lib/study-day';
import { createWordId } from '../../lib/word-identity';
import { createBackupService } from '../../services/backup';
import * as consolidationService from '../../services/consolidation-sessions';
import { rateConsolidation, startConsolidationSession } from '../../services/consolidation-sessions';
import { getDataGeneration } from '../../services/data-generation';
import * as dictionaryLocalStats from '../../services/dictionary-local-stats';
import * as dictionaryService from '../../services/dictionary';
import { saveCustomWord, saveWordNote } from '../../services/dictionary';
import { rateRecall, startRecallSession } from '../../services/recall-sessions';
import * as spellingService from '../../services/spelling-sessions';
import {
  createSpellingRequestId,
  getSpellingHint,
  getSpellingSession,
  startSpellingSession,
  submitSpellingAnswer,
} from '../../services/spelling-sessions';
import * as wordbookService from '../../services/wordbooks';
import {
  addWordbookWords,
  createWordbook,
  deleteWordbook,
  removeWordbookWords,
  renameWordbook,
  setActiveWordbook,
} from '../../services/wordbooks';
import type { WordId } from '../../types';
import { WordDetail } from '../WordDetailPage';
import { renderApp, resetDb, seedDictionary } from './helpers';
import { dictionaryInitController, dictionaryInitMock } from './mock-dictionary-init';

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

function Switcher({ wApple, wBanana }: { wApple: WordId; wBanana: WordId }) {
  const [wid, setWid] = useState<WordId>(wApple);
  return (
    <MemoryRouter>
      <DataGenerationProvider restored={false}>
        <DictionaryProvider>
          <SettingsProvider>
            <WordbooksProvider>
              <ToastProvider>
                <button type="button" onClick={() => setWid(wBanana)}>
                  切到 banana
                </button>
                <button type="button" onClick={() => setWid(wApple)}>切到 apple</button>
                <WordDetail validWordId={wid} hideNavBar />
              </ToastProvider>
            </WordbooksProvider>
          </SettingsProvider>
        </DictionaryProvider>
      </DataGenerationProvider>
    </MemoryRouter>
  );
}

async function snapshot13TablesAndGeneration() {
  const [
    generation,
    customWords,
    wordNotes,
    wordbooks,
    wordbookMembers,
    recallCards,
    recallReviews,
    spellingCards,
    spellingReviews,
    dailyPlans,
    learningSessions,
    settings,
    consolidationSessions,
    consolidationRatings,
  ] = await Promise.all([
    db.runtimeState.get('generation').then(row => row?.value),
    db.customWords.toArray(),
    db.wordNotes.toArray(),
    db.wordbooks.toArray(),
    db.wordbookMembers.toArray(),
    db.recallCards.toArray(),
    db.recallReviews.toArray(),
    db.spellingCards.toArray(),
    db.spellingReviews.toArray(),
    db.dailyPlans.toArray(),
    db.learningSessions.toArray(),
    db.settings.toArray(),
    db.consolidationSessions.toArray(),
    db.consolidationRatings.toArray(),
  ]);
  return {
    generation,
    tables: {
      customWords,
      wordNotes,
      wordbooks,
      wordbookMembers,
      recallCards,
      recallReviews,
      spellingCards,
      spellingReviews,
      dailyPlans,
      learningSessions,
      settings,
      consolidationSessions,
      consolidationRatings,
    },
  };
}

describe('阶段五第八批 B：五项核心只读接口界面层集成回归（CE-1 至 CE-16）', () => {
  const today = studyDateAt(now(), 240);

  beforeEach(async () => {
    await resetDb();
    // resetDb preserves runtimeState. Each case owns its generation, including after a silent restore.
    await db.runtimeState.put({ id: 'generation', value: 0 });
    dictionaryInitController.reset();
    await seedDictionary([
      { word: 'apple', translation: 'n. 苹果', phonetic: 'ˈæpl' },
      { word: 'Apple', translation: 'n. 苹果公司', phonetic: 'ˈæpl' },
      { word: 'banana', translation: 'n. 香蕉', phonetic: 'bəˈnɑːnə' },
      { word: 'cherry', translation: 'n. 樱桃', phonetic: 'ˈtʃeri' },
      { word: 'date', translation: 'n. 枣', phonetic: 'deɪt' },
    ], 'v1');
    await db.dictionaryImports.put({ id: 'builtin', activeVersion: 'v1', pending: null });
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: 'v1' },
      progress: {
        phase: 'idle',
        version: null,
        activeVersion: 'v1',
        totalEntries: 0,
        completedEntries: 0,
        totalShards: 0,
        completedShards: 0,
        shardId: null,
        attempt: null,
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it('CE-1 / CE-2 / CE-3 / CE-4 / CE-16：拼写总结展示真实错词、不暴露错误输入、排除移出项、切本/删本禁启、重练复用 startSpellingSession 且支持局部失败重试', async () => {
    const user = userEvent.setup();
    const book = await createWordbook('拼写主本', 0);
    const otherBook = await createWordbook('其他词本', 0);
    const wApple = createWordId('apple');
    const wBanana = createWordId('banana');
    const wCherry = createWordId('cherry');
    await addWordbookWords(book.id, [wApple, wBanana, wCherry], 0);
    await addWordbookWords(otherBook.id, [wCherry], 0);

    const view = await startSpellingSession(
      {
        prompt: 'translation',
        selection: 'manual',
        wordIds: [wApple, wBanana, wCherry],
        requestId: createSpellingRequestId(),
        wordbookId: book.id,
        studyDate: today,
      },
      0,
    );
    const sessionId = view!.session.id;

    // apple: 拼错输入 wrong-secret-input -> Again
    await submitSpellingAnswer(
      { sessionId, operationId: view!.current!.operationId, answer: 'wrong-secret-input', activeDurationMs: 1000 },
      0,
    );
    // banana: 提示后拼对 -> Hard（不纳入错词）
    const v2 = await getSpellingSession(sessionId);
    await getSpellingHint({ sessionId, operationId: v2.current!.operationId }, 'first-letter', 0);
    await submitSpellingAnswer(
      { sessionId, operationId: v2.current!.operationId, answer: 'banana', activeDurationMs: 1000 },
      0,
    );
    // cherry: 显式空答案 -> Again
    const v3 = await getSpellingSession(sessionId);
    await submitSpellingAnswer(
      { sessionId, operationId: v3.current!.operationId, answer: '', activeDurationMs: 1000 },
      0,
    );

    // 移出 cherry 模拟部分错词不可练习
    await removeWordbookWords(book.id, [wCherry], 0);

    // CE-16：首次读取本轮错词失败 -> 展示局部重试且不影响总结
    const reviewSpy = vi
      .spyOn(spellingService, 'getSpellingRoundReview')
      .mockRejectedValueOnce(new Error('transient review error'));

    const beforeView = await snapshot13TablesAndGeneration();
    renderApp(spellingRoundPath(sessionId));

    expect(await screen.findByText(/本轮错词读取失败/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '返回拼写' })).toBeTruthy();

    // 点击局部只读重试恢复
    reviewSpy.mockRestore();
    await user.click(screen.getByRole('button', { name: '重新读取本轮错词' }));

    expect(await screen.findByText(/本轮拼错 2 个单词/)).toBeTruthy();
    expect(screen.getByText(/当前可按中文释义拼写重练 1 个/)).toBeTruthy();
    expect(screen.getByText(/1 个已移出原词本/)).toBeTruthy();

    // 打开「查看本轮错词」Sheet -> 展示真实错词，绝不暴露错误拼写输入
    await user.click(screen.getByRole('button', { name: /查看本轮错词/ }));
    const sheet = await screen.findByRole('dialog', { name: '本轮错词' });
    expect(within(sheet).getByText('apple')).toBeTruthy();
    expect(within(sheet).getByText('cherry')).toBeTruthy();
    expect(within(sheet).queryByText('banana')).toBeNull();
    expect(within(sheet).queryByText(/wrong-secret-input/)).toBeNull();
    await user.click(within(sheet).getByRole('button', { name: '关闭' }));

    // 仅查看错词期间 13 表与代次零写入
    expect(await snapshot13TablesAndGeneration()).toEqual(beforeView);

    // 点击「重练本轮错词（1 词）」-> 复用 startSpellingSession，传入 manual 与真实可重练词 [wApple]，不传 limit
    const startSpy = vi.spyOn(spellingService, 'startSpellingSession');
    await user.click(screen.getByRole('button', { name: /重练本轮错词（1 词）/ }));

    await waitFor(() => {
      expect(startSpy).toHaveBeenCalledTimes(1);
    });
    const [calledInput, calledGen] = startSpy.mock.calls[0];
    expect(calledInput.selection).toBe('manual');
    expect(calledInput.wordIds).toEqual([wApple]);
    expect(calledInput.wordbookId).toBe(book.id);
    expect('limit' in calledInput).toBe(false);
    expect(calledGen).toBe(0);
    const newRound = await startSpy.mock.results[0].value;
    expect(newRound.current.wordId).toBe(wApple);
    const afterStart = await snapshot13TablesAndGeneration();
    expect(afterStart.tables.learningSessions).toHaveLength(beforeView.tables.learningSessions.length + 1);
    expect(afterStart).toEqual({
      ...beforeView,
      tables: { ...beforeView.tables, learningSessions: expect.arrayContaining([
        ...beforeView.tables.learningSessions, newRound.session,
      ]) },
    });
    // 导航到新轮次并开始答题
    expect(await screen.findByText('根据中文释义拼写')).toBeTruthy();

    // 验证切本后查看原历史总结：保留错词查看，禁用重练
    cleanup();
    await setActiveWordbook(otherBook.id, 0);
    renderApp(spellingRoundPath(sessionId));
    expect(await screen.findByText(/当前学习词本已切换/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /重练本轮错词/ })).toBeNull();
    expect(screen.getByRole('button', { name: /查看本轮错词/ })).toBeTruthy();
    cleanup();
    await deleteWordbook(book.id, 0);
    const deleted = await snapshot13TablesAndGeneration();
    renderApp(spellingRoundPath(sessionId));
    expect(await screen.findByText(/原单词本已删除/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /重练本轮错词/ })).toBeNull();
    // A deleted source can trigger a second snapshot during settings hydration.
    // Complete an explicit foreground read and its chained review before opening history.
    const reviews = vi.spyOn(spellingService, 'getSpellingRoundReview');
    act(() => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(reviews).toHaveBeenCalled());
    await act(async () => { await reviews.mock.results.at(-1)!.value; });
    const historyButton = () => screen.getByRole('button', { name: /查看本轮错词/ }) as HTMLButtonElement;
    await waitFor(() => expect(historyButton().disabled).toBe(false));
    fireEvent.click(historyButton());
    const history = await screen.findByRole('dialog', { name: '本轮错词' });
    expect(within(history).getByText('apple')).toBeTruthy();
    expect(within(history).getByText('cherry')).toBeTruthy();
    expect(startSpy).toHaveBeenCalledTimes(1);
    expect(await snapshot13TablesAndGeneration()).toEqual(deleted);
  });

  it('CE-5 / CE-7：拼写练习已答词表零已答空状态、提交后更新、打开关闭保留输入草稿与提示、且不泄露当前待答词和后续队列', async () => {
    const user = userEvent.setup();
    const book = await createWordbook('练习本', 0);
    const wApple = createWordId('apple');
    const wBanana = createWordId('banana');
    const wCherry = createWordId('cherry');
    await addWordbookWords(book.id, [wApple, wBanana, wCherry], 0);

    const view = await startSpellingSession(
      {
        prompt: 'translation',
        selection: 'manual',
        wordIds: [wApple, wBanana, wCherry],
        requestId: createSpellingRequestId(),
        wordbookId: book.id,
        studyDate: today,
      },
      0,
    );
    const sessionId = view!.session.id;

    renderApp(spellingRoundPath(sessionId));
    const input = (await screen.findByLabelText('拼写答案')) as HTMLInputElement;

    // 1. 先输入未提交草稿，再打开已答词表 -> 零已答空状态且绝不泄露 apple/banana/cherry
    await user.type(input, 'app');
    await user.click(screen.getByRole('button', { name: '首字母' }));
    await screen.findByText('首字母：a');
    const beforeOpen = await snapshot13TablesAndGeneration();
    await user.click(screen.getByRole('button', { name: '已答' }));
    const panel = await screen.findByLabelText('本轮已答词表');
    expect(await within(panel).findByText(/本轮还没有已提交的答题记录/)).toBeTruthy();
    expect(within(panel).queryByText('apple')).toBeNull();
    expect(within(panel).queryByText('banana')).toBeNull();
    expect(within(panel).queryByText('cherry')).toBeNull();
    await user.click(within(panel).getByRole('button', { name: '关闭' }));
    expect(await snapshot13TablesAndGeneration()).toEqual(beforeOpen);

    // 未提交草稿完整保留！
    expect((screen.getByLabelText('拼写答案') as HTMLInputElement).value).toBe('app');

    expect(screen.getByText('首字母：a')).toBeTruthy();
    expect((await getSpellingSession(sessionId)).current?.operationId).toBe(view!.current!.operationId);

    // 2. 提交第 1 题 apple -> 进入下一题 banana，输入草稿 'ban' 后再打开已答词表
    await user.clear(input);
    await user.type(input, 'apple');
    await user.click(screen.getByRole('button', { name: '提交答案' }));
    const feedback = await screen.findByRole('region', { name: '答案反馈' });
    await within(feedback).findByText('n. 苹果');
    const feedbackText = feedback.textContent;
    const saved = await snapshot13TablesAndGeneration();
    await user.click(screen.getByRole('button', { name: '已答' }));
    const answered = within(await screen.findByLabelText('本轮已答词表'));
    expect(await answered.findByText('提示后对')).toBeTruthy();
    await user.click(answered.getByRole('button', { name: '关闭' }));
    expect(screen.getByRole('region', { name: '答案反馈' }).textContent).toBe(feedbackText);
    expect(await snapshot13TablesAndGeneration()).toEqual(saved);
    await user.click(await screen.findByRole('button', { name: '继续下一题' }));

    const nextInput = (await screen.findByLabelText('拼写答案')) as HTMLInputElement;
    await user.type(nextInput, 'ban');
    const checkpoint = await snapshot13TablesAndGeneration();
    vi.spyOn(spellingService, 'getSpellingRoundReview').mockRejectedValueOnce(new Error('review read'));
    await user.click(screen.getByRole('button', { name: '已答' }));
    const panel2 = await screen.findByLabelText('本轮已答词表');
    await user.click(await within(panel2).findByRole('button', { name: '重新读取' }));
    expect(await within(panel2).findByText('apple')).toBeTruthy();
    expect(within(panel2).getByText(/已真实提交 1 次 · 1 个不同单词/)).toBeTruthy();
    expect(within(panel2).queryByText('banana')).toBeNull();
    expect(within(panel2).queryByText('cherry')).toBeNull();
    await user.click(within(panel2).getByRole('button', { name: '关闭' }));
    expect((screen.getByLabelText('拼写答案') as HTMLInputElement).value).toBe('ban');
    expect(await snapshot13TablesAndGeneration()).toEqual(checkpoint);
  });

  it('CE-6 / CE-7：今日巩固真实已练习词表区分评分数与词数、体现重复双态、未翻面不泄露当前词释义，且总结页可查看', async () => {
    const user = userEvent.setup();
    const book = await createWordbook('巩固测试本', 0);
    const wApple = createWordId('apple');
    const wBanana = createWordId('banana');
    await addWordbookWords(book.id, [wApple, wBanana], 0);

    const r1 = await startRecallSession(book.id, undefined, 0);
    await rateRecall({ sessionId: r1!.session.id, operationId: r1!.current!.operationId, rating: 'Good' }, 0);
    const r2 = await startRecallSession(book.id, undefined, 0);
    await rateRecall({ sessionId: r2!.session.id, operationId: r2!.current!.operationId, rating: 'Good' }, 0);

    const cStart = await startConsolidationSession(
      { wordbookId: book.id, studyDate: today, selection: 'all', order: 'wordbook' },
      0,
      crypto.randomUUID(),
    );
    const cId = cStart!.session.id;

    // 先把 apple 评为 Again（进入重复），再把 banana 评为 Good -> 此时当前题又回到 apple（未翻面）
    await rateConsolidation(
      { sessionId: cId, operationId: cStart!.current!.operationId, rating: 'Again', activeDurationMs: 500 },
      0,
    );
    const cNext = await consolidationService.getConsolidationSession(cId);
    await rateConsolidation(
      { sessionId: cId, operationId: cNext.current!.operationId, rating: 'Good', activeDurationMs: 500 },
      0,
    );

    const beforeView = await snapshot13TablesAndGeneration();
    vi.spyOn(consolidationService, 'getConsolidationRoundReview').mockRejectedValueOnce(new Error('list'));
    renderApp(consolidationRoundPath(cId));
    expect(await screen.findByRole('button', { name: '显示释义' })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '词表' }));
    const panel = await screen.findByLabelText('本轮巩固词表');
    await user.click(await within(panel).findByRole('button', { name: '重试' }));
    expect(await within(panel).findByText(/已练习 · 2 词（共 2 次评分）/)).toBeTruthy();
    expect(within(panel).getByText('已练过 · 仍需重复')).toBeTruthy();
    // 当前未翻面的 apple 在词表中绝不提前泄露中文释义「n. 苹果」
    expect(within(panel).getByText(/当前卡片未翻面，翻面后可查看释义/)).toBeTruthy();
    expect(within(panel).queryByText('n. 苹果')).toBeNull();
    // 已退出待办的 banana 可显示释义
    expect(within(panel).getByText('n. 香蕉')).toBeTruthy();
    expect(await snapshot13TablesAndGeneration()).toEqual(beforeView);

    // 关闭词表 -> 翻面 -> 再打开词表，此时可见 apple 释义
    await user.click(within(panel).getByRole('button', { name: '关闭' }));
    await user.click(screen.getByRole('button', { name: '显示释义' }));
    await user.click(screen.getByRole('button', { name: '词表' }));
    const panelRevealed = await screen.findByLabelText('本轮巩固词表');
    expect(await within(panelRevealed).findByText('n. 苹果')).toBeTruthy();
    await user.click(within(panelRevealed).getByRole('button', { name: '关闭' }));
    expect(await snapshot13TablesAndGeneration()).toEqual(beforeView);
    await user.click(await screen.findByRole('button', { name: /熟练/ }));
    await screen.findByText('巩固练习总结');
    const summary = within(await screen.findByRole('region', { name: '本轮已练习词表' }));
    await summary.findByText(/2 词 · 3 次评分/);
    const completed = await snapshot13TablesAndGeneration();
    await user.click(summary.getByRole('button', { name: '查看详情' }));
    expect(summary.getByText(/共评分 2 次/)).toBeTruthy();
    expect(summary.getByText(/共评分 1 次/)).toBeTruthy();
    expect(await snapshot13TablesAndGeneration()).toEqual(completed);
  });

  it('CE-8 / CE-9 / CE-10 / CE-11 / CE-12：词条详情所属词本、大小写隔离、前台刷新、A→B→A 迟到隔离、及笔记编辑期间保留草稿与 8A 并发保护', async () => {
    const user = userEvent.setup();
    const book1 = await createWordbook('考研核心', 0);
    const book2 = await createWordbook('高频词本', 0);
    const bookUpper = await createWordbook('专有名词', 0);
    const wApple = createWordId('apple');
    const wUpper = createWordId('Apple');
    const wBanana = createWordId('banana');

    await addWordbookWords(book1.id, [wApple], 0);
    await addWordbookWords(book2.id, [wApple], 0);
    await addWordbookWords(bookUpper.id, [wUpper], 0);
    await saveCustomWord({ word: 'CustomOnly', translation: '仅自定义' }, null, 0);
    await saveWordNote(wApple, { text: '初始笔记', examples: [] }, 0, null);

    // 1. 多词本归属（无学习卡）+ 大小写不串词
    renderApp(wordPath(wApple));
    const membershipRegion = within(await screen.findByRole('region', { name: '所属单词本' }));
    expect(await membershipRegion.findByText('考研核心')).toBeTruthy();
    expect(membershipRegion.getByText('高频词本')).toBeTruthy();
    expect(membershipRegion.getByText('当前学习本')).toBeTruthy();
    expect(membershipRegion.queryByText('专有名词')).toBeNull();

    // 2. CE-12：正在编辑笔记期间，他页重命名并移除词本成员且同时修改笔记 -> 前台 focus 刷新所属词本，绝不覆盖笔记草稿与原始 expected
    await user.click(screen.getByRole('button', { name: '编辑' }));
    const noteInput = screen.getByLabelText('笔记') as HTMLTextAreaElement;
    await user.clear(noteInput);
    await user.type(noteInput, '我的本地未保存草稿');

    // 模拟他页操作：重命名 book1、移出 book2、并修改了笔记
    await renameWordbook(book1.id, '考研核心-新版', 0);
    await removeWordbookWords(book2.id, [wApple], 0);
    await saveWordNote(wApple, { text: '他页抢先保存的笔记', examples: [] }, 0, {
      wordId: wApple,
      text: '初始笔记',
      examples: [],
      updatedAt: (await db.wordNotes.get(wApple))!.updatedAt,
    });

    // 连续触发 focus + pageshow + visibilitychange（验证去重防无界重复读取）
    const afterExternalChange = await snapshot13TablesAndGeneration();
    const listSpy = vi.spyOn(wordbookService, 'listWordbooksForWord');
    act(() => {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('pageshow'));
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(await membershipRegion.findByText('考研核心-新版')).toBeTruthy();
    expect(membershipRegion.queryByText('高频词本')).toBeNull();
    expect(listSpy).toHaveBeenCalledTimes(1);
    listSpy.mockRestore();

    // 笔记草稿完整保留！点击保存时仍受 8A 冲突保护阻止静默覆盖！
    expect((screen.getByLabelText('笔记') as HTMLTextAreaElement).value).toBe('我的本地未保存草稿');
    await user.click(screen.getByRole('button', { name: '保存笔记' }));
    expect(await screen.findByText(/笔记已在其他页面修改/)).toBeTruthy();
    expect((await db.wordNotes.get(wApple))?.text).toBe('他页抢先保存的笔记');

    expect(await snapshot13TablesAndGeneration()).toEqual(afterExternalChange);

    // 3. CE-11：词条 A → B 快速切换时，A 的迟到归属查询结果不得污染 B
    cleanup();
    const deferredA = createDeferred<Awaited<ReturnType<typeof wordbookService.listWordbooksForWord>>>();
    const originalList = wordbookService.listWordbooksForWord;
    vi.spyOn(wordbookService, 'listWordbooksForWord').mockImplementation((wid, gen) => {
      if (wid === wApple) return deferredA.promise;
      return originalList(wid, gen);
    });

    render(<Switcher wApple={wApple} wBanana={wBanana} />);
    expect(await screen.findByText('apple')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '切到 banana' }));
    expect(await screen.findByText('banana')).toBeTruthy();
    const regionB = within(screen.getByRole('region', { name: '所属单词本' }));
    expect(await regionB.findByText('尚未加入任何单词本。')).toBeTruthy();

    // 此时 A 的迟到结果返回，绝不能污染 B 的「尚未加入任何单词本。」
    await act(async () => {
      deferredA.resolve({
        wordId: wApple,
        generation: 0,
        wordbooks: [{ wordbookId: book1.id, name: '迟到的A词本', createdAt: 1, position: 0, isActive: true }],
      });
    });
    expect(regionB.queryByText('迟到的A词本')).toBeNull();
    expect(regionB.getByText('尚未加入任何单词本。')).toBeTruthy();

    // 4. CE-10：删除词本与无归属展示
    cleanup();
    vi.restoreAllMocks();
    renderApp(wordPath(wApple));
    await screen.findByText('考研核心-新版');
    await deleteWordbook(book1.id, 0);
    const afterDeletion = await snapshot13TablesAndGeneration();
    act(() => { window.dispatchEvent(new Event('focus')); });
    const afterDeleteRegion = within(await screen.findByRole('region', { name: '所属单词本' }));
    expect(await afterDeleteRegion.findByText('尚未加入任何单词本。')).toBeTruthy();
    expect(await snapshot13TablesAndGeneration()).toEqual(afterDeletion);
  });

  it.each(['resolve', 'reject'])('CE-11：A→B→A 旧 %s 与 finally 不覆盖新归属、不解除新请求合并', async outcome => {
    const user = userEvent.setup();
    const apple = createWordId('apple');
    const banana = createWordId('banana');
    const book = await createWordbook('旧名称', 0);
    await addWordbookWords(book.id, [apple], 0);
    const list = wordbookService.listWordbooksForWord;
    const old = await list(apple, 0);
    const late = createDeferred<typeof old>();
    const pending = createDeferred<void>();
    const spy = vi.spyOn(wordbookService, 'listWordbooksForWord')
      .mockReturnValueOnce(late.promise)
      .mockImplementationOnce(list)
      .mockImplementationOnce(async (...args) => {
        await pending.promise;
        return list(...args);
      });
    render(<Switcher wApple={apple} wBanana={banana} />);
    await waitFor(() => expect(spy).toHaveBeenCalledWith(apple, 0));
    await user.click(screen.getByRole('button', { name: '切到 banana' }));
    await screen.findByText('尚未加入任何单词本。');
    await renameWordbook(book.id, '当前名称', 0);
    const before = await snapshot13TablesAndGeneration();
    await user.click(screen.getByRole('button', { name: '切到 apple' }));
    await waitFor(() => expect(spy.mock.calls.map(([id]) => id)).toEqual([apple, banana, apple]));
    await act(async () => {
      if (outcome === 'resolve') late.resolve(old);
      else late.reject(new Error('stale membership'));
    });
    const region = () => within(screen.getByRole('region', { name: '所属单词本' }));
    expect(region().getByText('正在读取所属单词本…')).toBeTruthy();
    expect(region().queryByText(/旧名称|读取所属单词本失败/)).toBeNull();
    act(() => {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('pageshow'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(spy).toHaveBeenCalledTimes(3);
    await act(async () => {
      pending.resolve();
      await spy.mock.results[2].value;
    });
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(4));
    await act(async () => { await spy.mock.results[3].value; });
    expect(region().getByText('当前名称')).toBeTruthy();
    expect(region().queryByText(/旧名称|读取所属单词本失败/)).toBeNull();
    expect(spy).toHaveBeenCalledTimes(4);
    expect(await snapshot13TablesAndGeneration()).toEqual(before);
  });

  it('CE-12：归属刷新保留原 expected，预检后他页抢写触发真实 NOTE_CHANGED', async () => {
    const user = userEvent.setup();
    const apple = createWordId('apple');
    const book = await createWordbook('旧词本名', 0);
    await addWordbookWords(book.id, [apple], 0);
    const original = await saveWordNote(apple, { text: '原笔记', examples: ['example'] }, 0, null);
    renderApp(wordPath(apple));
    const region = within(await screen.findByRole('region', { name: '所属单词本' }));
    await region.findByText('旧词本名');
    await user.click(screen.getByRole('button', { name: '编辑' }));
    const draft = screen.getByLabelText('笔记') as HTMLTextAreaElement;
    await user.clear(draft);
    await user.type(draft, '我的草稿');
    await renameWordbook(book.id, '新词本名', 0);
    act(() => { window.dispatchEvent(new Event('focus')); });
    await region.findByText('新词本名');
    expect(draft.value).toBe('我的草稿');

    const save = dictionaryService.saveWordNote;
    const gate = createDeferred<void>();
    const attempt = vi.spyOn(dictionaryService, 'saveWordNote').mockImplementationOnce(async (...args) => {
      await gate.promise;
      return save(...args);
    });
    await user.click(screen.getByRole('button', { name: '保存笔记' }));
    await waitFor(() => expect(attempt).toHaveBeenCalledTimes(1));
    expect(attempt.mock.calls[0][3]).toEqual(original);
    const external = await save(apple, { text: '他页新笔记', examples: [] }, 0, original);
    const before = await snapshot13TablesAndGeneration();
    await act(async () => {
      gate.resolve();
      await expect(attempt.mock.results[0].value).rejects.toMatchObject({ code: 'NOTE_CHANGED' });
    });
    await screen.findByText(/笔记已在其他页面修改/);
    expect(attempt).toHaveBeenCalledTimes(1);
    expect((screen.getByLabelText('笔记') as HTMLTextAreaElement).value).toBe('我的草稿');
    expect(await db.wordNotes.get(apple)).toEqual(external);
    expect(await snapshot13TablesAndGeneration()).toEqual(before);
  });

  it('CE-16：归属读取失败不阻塞词条与笔记，局部重读恢复真实成员', async () => {
    const user = userEvent.setup();
    const book = await createWordbook('归属重读', 0);
    const apple = createWordId('apple');
    await addWordbookWords(book.id, [apple], 0);
    const before = await snapshot13TablesAndGeneration();
    const failed = vi.spyOn(wordbookService, 'listWordbooksForWord').mockRejectedValue(new Error('membership'));
    renderApp(wordPath(apple));
    const region = within(await screen.findByRole('region', { name: '所属单词本' }));
    await region.findByText(/读取所属单词本失败/);
    await user.click(await screen.findByRole('button', { name: '添加笔记' }));
    await user.type(screen.getByLabelText('笔记'), '未提交');
    failed.mockRestore();
    await user.click(region.getByRole('button', { name: '重新读取' }));
    await region.findByText('归属重读');
    expect((screen.getByLabelText('笔记') as HTMLTextAreaElement).value).toBe('未提交');
    expect(await snapshot13TablesAndGeneration()).toEqual(before);
  });

  it('CE-13 / CE-14 / CE-16：设置离线词典真实本地词条数、离线冷启动、新版本导入中保留旧数、激活后更新、读取失败只读重试且不重复计数', async () => {
    const user = userEvent.setup();
    const statsSpy = vi.spyOn(dictionaryLocalStats, 'getLocalDictionaryStats');

    // 1. 离线冷启动（无 manifest / progress.totalEntries === 0）-> 真实读取本地 v1 的 5 条
    renderApp('/settings?panel=dictionary');
    expect(await screen.findByText('5 条')).toBeTruthy();
    expect(statsSpy).toHaveBeenCalledTimes(1);

    // 2. 后台下载新版本 v2（45,000 条）期间 -> 仍显示已激活旧版本 v1 的 5 条，不套用 45,000
    act(() => {
      dictionaryInitController.emitProgress({
        phase: 'importing',
        version: 'v2',
        activeVersion: 'v1',
        totalEntries: 45_000,
        completedEntries: 5_000,
        totalShards: 9,
        completedShards: 1,
        shardId: 's1.json',
        attempt: 1,
      });
    });
    expect(screen.getByText('5 条')).toBeTruthy();
    expect(screen.queryByText('45,000 条')).toBeNull();
    // 普通进度重渲染绝不反复触发计数
    expect(statsSpy).toHaveBeenCalledTimes(1);

    // 3. 新版本 v2 写入并激活（2 条）-> 自动更新显示 2 条
    await seedDictionary(
      [
        { word: 'new1', translation: '新1' },
        { word: 'new2', translation: '新2' },
      ],
      'v2',
    );
    await db.dictionaryImports.put({ id: 'builtin', activeVersion: 'v2', pending: null });
    act(() => {
      dictionaryInitController.emitAvailability({ status: 'available', activeVersion: 'v2' });
    });
    expect(await screen.findByText('2 条')).toBeTruthy();

    // 4. 读取失败 -> 准确区分「数量读取失败」并提供只读重试，绝不触发 initializeDictionary
    cleanup();
    const initSpy = vi.spyOn(dictionaryInitController, 'reset');
    const beforeRetry = await snapshot13TablesAndGeneration();
    statsSpy.mockResolvedValueOnce({
      status: 'unknown',
      activeVersion: null,
      entryCount: null,
      error: { code: 'storage', message: 'read failed' },
    });
    renderApp('/settings?panel=dictionary');
    expect(await screen.findByText('数量读取失败')).toBeTruthy();
    const retryBtn = screen.getByRole('button', { name: '重新读取数量' });
    const initCalls = dictionaryInitMock.initializeDictionary.mock.calls.length;
    await user.click(retryBtn);
    expect(await screen.findByText('2 条')).toBeTruthy();
    expect(initSpy).not.toHaveBeenCalled();
    expect(dictionaryInitMock.initializeDictionary).toHaveBeenCalledTimes(initCalls);
    expect(await snapshot13TablesAndGeneration()).toEqual(beforeRetry);
  });

  it.each(['generation-unavailable', 'removed', 'switched', 'deleted'])(
    'CE-4 / CE-15：旧重练按钮遇到 %s，真实服务拒绝越界创建', async change => {
      const user = userEvent.setup();
      const apple = createWordId('apple');
      const book = await createWordbook('原词本', 0);
      const other = await createWordbook('其他词本', 0);
      await addWordbookWords(book.id, [apple], 0);
      const round = await startSpellingSession({
        wordbookId: book.id, requestId: createSpellingRequestId(), studyDate: today,
        selection: 'manual', wordIds: [apple], prompt: 'translation',
      }, 0);
      await submitSpellingAnswer({
        sessionId: round!.session.id, operationId: round!.current!.operationId,
        answer: 'wrong', activeDurationMs: 1000,
      }, 0);
      renderApp(spellingRoundPath(round!.session.id));
      const start = await screen.findByRole('button', { name: /重练本轮错词（1 词）/ });
      const gate = createDeferred<void>();
      const realStart = spellingService.startSpellingSession;
      const spy = vi.spyOn(spellingService, 'startSpellingSession').mockImplementationOnce(async (...args) => {
        await gate.promise;
        return realStart(...args);
      });
      await user.click(start);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0][1]).toBe(0);
      if (change === 'removed') await removeWordbookWords(book.id, [apple], 0);
      if (change === 'switched') await setActiveWordbook(other.id, 0);
      if (change === 'deleted') await deleteWordbook(book.id, 0);
      const before = await snapshot13TablesAndGeneration();
      if (change === 'generation-unavailable') await db.runtimeState.delete('generation');
      await act(async () => {
        gate.resolve();
        const result = spy.mock.results[0].value;
        if (change === 'removed') await expect(result).resolves.toBeNull();
        else await expect(result).rejects.toMatchObject({
          code: change === 'generation-unavailable' ? change : 'book-changed',
        });
      });
      if (change === 'generation-unavailable') {
        await screen.findByText(/启动错词重练失败/);
        expect(await db.runtimeState.get('generation')).toBeUndefined();
      } else {
        await waitFor(() => expect(screen.queryByRole('button', { name: /重练本轮错词（1 词）/ })).toBeNull());
      }
      expect(screen.queryByLabelText('拼写答案')).toBeNull();
      expect(await snapshot13TablesAndGeneration()).toEqual({
        ...before, generation: change === 'generation-unavailable' ? undefined : before.generation,
      });
    },
  );

  it('CE-15：无广播完整恢复推进持久代次后，旧页面只读查询与旧错词重练意图全部安全锁定', async () => {
    const user = userEvent.setup();
    const book = await createWordbook('恢复前词本', 0);
    const wApple = createWordId('apple');
    await addWordbookWords(book.id, [wApple], 0);

    const view = await startSpellingSession(
      {
        prompt: 'translation',
        selection: 'manual',
        wordIds: [wApple],
        requestId: createSpellingRequestId(),
        wordbookId: book.id,
        studyDate: today,
      },
      0,
    );
    const sessionId = view!.session.id;
    await submitSpellingAnswer(
      { sessionId, operationId: view!.current!.operationId, answer: 'wrong', activeDurationMs: 1000 },
      0,
    );

    renderApp(spellingRoundPath(sessionId));
    const retryBtn = await screen.findByRole('button', { name: /重练本轮错词（1 词）/ });

    // 模拟无广播完整恢复（独立 backup service 实例，不触发本页 BroadcastChannel/restore 监听）
    const backupService = createBackupService(db);
    const exported = await backupService.exportBackup();
    const validated = await backupService.validateBackup(exported.text);
    const prep = await backupService.prepareRestore(validated);
    const restored = await backupService.restoreBackup(prep, true);
    expect(restored.status).toBe('restored');
    expect(await getDataGeneration()).toBe(1);

    const beforeClick = await snapshot13TablesAndGeneration();
    expect(beforeClick.tables.learningSessions.map(row => row.id)).toContain(sessionId);
    const stale = vi.spyOn(spellingService, 'startSpellingSession');
    await user.click(retryBtn);

    expect(await screen.findByRole('button', { name: '重新打开首页' })).toBeTruthy();
    expect(stale.mock.calls[0][1]).toBe(0);
    await expect(stale.mock.results[0].value).rejects.toMatchObject({ code: 'generation-changed' });
    expect(await snapshot13TablesAndGeneration()).toEqual(beforeClick);
  });
});
