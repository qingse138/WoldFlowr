// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode, useState } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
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
import * as consolidationService from '../../services/consolidation-sessions';
import { rateConsolidation, startConsolidationSession } from '../../services/consolidation-sessions';
import { DataGenerationError, getDataGeneration } from '../../services/data-generation';
import * as dictionaryLocalStats from '../../services/dictionary-local-stats';
import { saveWordNote } from '../../services/dictionary';
import { rateRecall, startRecallSession } from '../../services/recall-sessions';
import * as settingsService from '../../services/settings';
import { getSettings } from '../../services/settings';
import * as spellingService from '../../services/spelling-sessions';
import {
  createSpellingRequestId,
  startSpellingSession,
  submitSpellingAnswer,
} from '../../services/spelling-sessions';
import * as wordbookService from '../../services/wordbooks';
import {
  addWordbookWords,
  createWordbook,
  deleteWordbook,
  renameWordbook,
  setActiveWordbook,
} from '../../services/wordbooks';
import type { AppSettings, WordId } from '../../types';
import { SettingsPage } from '../SettingsPage';
import { SpellingRoundPage } from '../SpellingRoundPage';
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
    getDataGeneration(),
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

describe('PR #26 独立审查定向修复确定性回归（NB-1 / NB-2 / NB-4 / NB-5 / NB-7 / NB-10）', () => {
  const today = studyDateAt(now(), 240);

  beforeEach(async () => {
    window.sessionStorage.clear();
    await resetDb();
    await seedDictionary(
      [
        { word: 'abandon', translation: 'vt. 放弃', phonetic: 'əˈbændən' },
        { word: 'ability', translation: 'n. 能力', phonetic: 'əˈbɪləti' },
        { word: 'academic', translation: 'a. 学术的', phonetic: 'ˌækəˈdemɪk' },
      ],
      'v1',
    );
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
    window.sessionStorage.clear();
  });

  async function createCompletedMistakeRound(bookName = '词本 A') {
    const bookA = await createWordbook(bookName, 0);
    const bookB = await createWordbook('词本 B', 0);
    await setActiveWordbook(bookA.id, 0);
    const wAbandon = createWordId('abandon');
    await addWordbookWords(bookA.id, [wAbandon], 0);
    await addWordbookWords(bookB.id, [wAbandon], 0);

    const view = await startSpellingSession(
      {
        prompt: 'translation',
        selection: 'manual',
        wordIds: [wAbandon],
        requestId: createSpellingRequestId(),
        wordbookId: bookA.id,
        studyDate: today,
      },
      0,
    );
    const sessionId = view!.session.id;
    const opId = view!.current!.operationId;
    await submitSpellingAnswer(
      { sessionId, operationId: opId, answer: 'wrong-answer', activeDurationMs: 1000 },
      0,
    );
    return { bookA, bookB, wAbandon, sessionId, opId };
  }

  describe('P1-1（NB-1）：错词重练首次启动在途后切本/删本/恢复，迟到回调与锁严格隔离', () => {
    it('NB-1a & NB-1b：首次启动在途切本并刷新后，旧 resolve 不跳转，旧 reject 不显示旧错与取消重试', async () => {
      const user = userEvent.setup();
      const { bookA, bookB, sessionId } = await createCompletedMistakeRound();

      // --- NB-1a：首次启动挂起 -> 切本至 B 并刷新 -> 放行 resolve -> 绝不跳转 ---
      const deferredResolve = createDeferred<Awaited<ReturnType<typeof startSpellingSession>>>();
      const origStart = spellingService.startSpellingSession;
      vi.spyOn(spellingService, 'startSpellingSession').mockImplementationOnce(() => deferredResolve.promise);

      renderApp(spellingRoundPath(sessionId));
      const retryBtn = await screen.findByRole('button', { name: /重练本轮错词（1 词）/ });
      await user.click(retryBtn);

      await setActiveWordbook(bookB.id, 0);
      act(() => window.dispatchEvent(new Event('focus')));
      expect(await screen.findByText(/当前学习词本已切换/)).toBeTruthy();

      // 放行旧请求 resolve（模拟合法已提交轮次）
      await act(async () => {
        deferredResolve.resolve({
          state: 'ready',
          currentStudyDate: today,
          generation: 0,
          session: {
            id: 'spelling:late-new-session',
            studyDate: today,
            wordbookId: bookA.id,
            scope: 'wordbook',
            mode: 'spelling',
            spellingMode: 'translation',
            queue: [createWordId('abandon')],
            position: 0,
            status: 'active',
            completedAt: null,
            startedAt: 1,
            updatedAt: 1,
            activeDurationMs: 0,
          },
          current: {
            wordId: createWordId('abandon'),
            operationId: 'op-late',
            hintsUsed: [],
            prompt: { kind: 'translation', translation: 'vt. 放弃' },
          },
        });
      });

      // 仍停留在总结页，绝未跳转至新答题页
      expect(screen.getByRole('heading', { name: '拼写总结' })).toBeTruthy();
      expect(screen.queryByText('根据中文释义拼写')).toBeNull();
      expect(screen.getByText(/当前学习词本已切换/)).toBeTruthy();

      // --- NB-1b：首次启动挂起 -> 切本至 B 并刷新 -> 放行 reject -> 绝不出现旧错误或取消重试 ---
      cleanup();
      await setActiveWordbook(bookA.id, 0);
      const deferredReject = createDeferred<Awaited<ReturnType<typeof startSpellingSession>>>();
      vi.spyOn(spellingService, 'startSpellingSession').mockImplementationOnce(() => deferredReject.promise);

      renderApp(spellingRoundPath(sessionId));
      await user.click(await screen.findByRole('button', { name: /重练本轮错词（1 词）/ }));

      await setActiveWordbook(bookB.id, 0);
      act(() => window.dispatchEvent(new Event('focus')));
      expect(await screen.findByText(/当前学习词本已切换/)).toBeTruthy();

      await act(async () => {
        deferredReject.reject(new Error('network glitch on stale A'));
      });

      expect(screen.queryByText(/启动错词重练失败/)).toBeNull();
      expect(screen.queryByRole('button', { name: '取消重试' })).toBeNull();
      expect(screen.getByText(/当前学习词本已切换/)).toBeTruthy();
      void origStart;
    });

    it('NB-1c & NB-1d & NB-1e：A→B→A 迟到 finally 不误释新锁；同上下文刷新保留原 requestId 幂等重试；删本与恢复安全隔离', async () => {
      const user = userEvent.setup();
      const { bookA, bookB, sessionId } = await createCompletedMistakeRound();

      // A 首次启动挂起 -> 切 B 刷新 -> 切回 A 刷新 -> 发起第二次新启动 -> 放行第一次旧请求 finally，不得释放第二次锁
      const d1 = createDeferred<Awaited<ReturnType<typeof startSpellingSession>>>();
      const d2 = createDeferred<Awaited<ReturnType<typeof startSpellingSession>>>();
      const startSpy = vi
        .spyOn(spellingService, 'startSpellingSession')
        .mockImplementationOnce(() => d1.promise)
        .mockImplementationOnce(() => d2.promise);

      renderApp(spellingRoundPath(sessionId));
      await user.click(await screen.findByRole('button', { name: /重练本轮错词（1 词）/ }));
      expect(startSpy).toHaveBeenCalledTimes(1);

      await setActiveWordbook(bookB.id, 0);
      act(() => window.dispatchEvent(new Event('focus')));
      expect(await screen.findByText(/当前学习词本已切换/)).toBeTruthy();

      await setActiveWordbook(bookA.id, 0);
      act(() => window.dispatchEvent(new Event('focus')));
      const retryAgainBtn = await screen.findByRole('button', { name: /重练本轮错词（1 词）/ });
      await waitFor(() => expect((retryAgainBtn as HTMLButtonElement).disabled).toBe(false));
      await user.click(retryAgainBtn);
      expect(startSpy).toHaveBeenCalledTimes(2);

      // 放行旧请求 d1 reject/finally -> 不得释放新请求 d2 的锁（按钮仍为 busy/disabled）
      await act(async () => {
        d1.reject(new Error('late d1 failure'));
      });
      expect((retryAgainBtn as HTMLButtonElement).disabled).toBe(true);
      expect(screen.queryByText(/late d1 failure/)).toBeNull();

      // NB-1e：d2 失败后进入 pending 重试；同上下文前台刷新后不丢失 pending，重试复用同一个 requestId
      const reqId2 = startSpy.mock.calls[1][0].requestId;
      await act(async () => {
        d2.reject(new Error('transient d2 failure'));
      });
      expect(await screen.findByRole('button', { name: /重试重练本轮错词/ })).toBeTruthy();

      // 同上下文前台刷新
      act(() => window.dispatchEvent(new Event('focus')));
      const retryPendingBtn = await screen.findByRole('button', { name: /重试重练本轮错词/ });
      await waitFor(() => expect((retryPendingBtn as HTMLButtonElement).disabled).toBe(false));

      // 恢复真实 startSpellingSession 执行重试 -> 验证复用同一 reqId2
      startSpy.mockRestore();
      const realSpy = vi.spyOn(spellingService, 'startSpellingSession');
      await user.click(retryPendingBtn);
      await waitFor(() => expect(realSpy).toHaveBeenCalledTimes(1));
      expect(realSpy.mock.calls[0][0].requestId).toBe(reqId2);
    });
  });

  describe('P1-2（NB-2）：刷新期间（主快照在途 / 错词查询在途 / 同事件循环 / 失败 / 交错刷新）严格阻断旧重练点击', () => {
    it('NB-2a / 2b / 2c / 2d / 2e：所有非法点击场景 startSpellingSession 调用次数严格为 0，读取失败提供只读重试', async () => {
      const user = userEvent.setup();
      const { sessionId } = await createCompletedMistakeRound();

      const startSpy = vi.spyOn(spellingService, 'startSpellingSession');
      renderApp(spellingRoundPath(sessionId));
      const retryBtn = await screen.findByRole('button', { name: /重练本轮错词（1 词）/ });
      await waitFor(() => expect((retryBtn as HTMLButtonElement).disabled).toBe(false));

      // NB-2a & NB-2c：focus 触发主快照在途，同事件循环内直接 fireEvent.click -> 0 调用
      const snapDeferred = createDeferred<Awaited<ReturnType<typeof spellingService.getSpellingRoundSnapshot>>>();
      const reviewDeferred = createDeferred<Awaited<ReturnType<typeof spellingService.getSpellingRoundReview>>>();
      const origSnap = spellingService.getSpellingRoundSnapshot;
      const origReview = spellingService.getSpellingRoundReview;
      const realSnap = await origSnap(sessionId, 0);
      const realReview = await origReview(sessionId, 0);

      vi.spyOn(spellingService, 'getSpellingRoundSnapshot').mockImplementationOnce(() => snapDeferred.promise);
      vi.spyOn(spellingService, 'getSpellingRoundReview').mockImplementationOnce(() => reviewDeferred.promise);

      act(() => {
        window.dispatchEvent(new Event('focus'));
        // 同事件循环立即点击（在 React 尚未提交 disabled 属性前）
        fireEvent.click(retryBtn);
      });
      expect(startSpy).toHaveBeenCalledTimes(0);

      // NB-2b：主快照完成，但错词查询 reviewDeferred 仍在途 -> 此时点击仍严格为 0 调用
      await act(async () => {
        snapDeferred.resolve(realSnap);
      });
      await waitFor(() => expect((retryBtn as HTMLButtonElement).disabled).toBe(true));
      fireEvent.click(retryBtn);
      expect(startSpy).toHaveBeenCalledTimes(0);

      // NB-2e：错词查询在途期间再次触发第二次 focus 交错刷新 -> 放行第一次旧查询不得提前解锁
      const snap2 = createDeferred<Awaited<ReturnType<typeof spellingService.getSpellingRoundSnapshot>>>();
      const review2 = createDeferred<Awaited<ReturnType<typeof spellingService.getSpellingRoundReview>>>();
      vi.spyOn(spellingService, 'getSpellingRoundSnapshot').mockImplementationOnce(() => snap2.promise);
      vi.spyOn(spellingService, 'getSpellingRoundReview').mockImplementationOnce(() => review2.promise);

      act(() => window.dispatchEvent(new Event('focus')));
      await act(async () => {
        reviewDeferred.resolve(realReview);
      });
      // 第二次刷新仍在途，按钮仍禁用，点击 0 调用
      expect((retryBtn as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(retryBtn);
      expect(startSpy).toHaveBeenCalledTimes(0);

      // NB-2d：第二次错词查询失败 -> 展示只读重试，不自动启动，按钮不可触发
      await act(async () => {
        snap2.resolve(realSnap);
      });
      await act(async () => {
        review2.reject(new Error('temporary review read failure'));
      });
      expect(await screen.findByText(/本轮错词读取失败/)).toBeTruthy();
      expect(startSpy).toHaveBeenCalledTimes(0);

      // 点击只读重试恢复
      vi.spyOn(spellingService, 'getSpellingRoundReview').mockImplementationOnce(() => origReview(sessionId, 0));
      const beforeRetry = await snapshot13TablesAndGeneration();
      await user.click(screen.getByRole('button', { name: '重新读取本轮错词' }));
      expect(await screen.findByRole('button', { name: /重练本轮错词（1 词）/ })).toBeTruthy();
      expect(await snapshot13TablesAndGeneration()).toEqual(beforeRetry);
      expect(startSpy).toHaveBeenCalledTimes(0);
    });
  });

  describe('P2-1（NB-4）与 SPELLING-P3-1：已完成拼写轮次延迟设置首次水合对账', () => {
    it('NB-4a / NB-4b / NB-4c：延迟设置水合期间切本或删本，水合后自动刷新并撤销重练资格；同本无冗余循环', async () => {
      const { bookA, bookB, sessionId } = await createCompletedMistakeRound();
      const baseSettings = await getSettings();

      // NB-4a：延迟 SettingsProvider 首次水合 -> 已完成轮次先读出词本 A 可重练 -> 他页切至 B -> 放行水合
      let emitSettings!: (s: AppSettings) => void;
      vi.spyOn(settingsService, 'subscribeSettings').mockImplementation((onNext) => {
        emitSettings = onNext;
        return () => {};
      });

      const snapSpy = vi.spyOn(spellingService, 'getSpellingRoundSnapshot');
      renderApp(spellingRoundPath(sessionId));
      expect(await screen.findByRole('button', { name: /重练本轮错词（1 词）/ })).toBeTruthy();
      const callsBeforeHydrate = snapSpy.mock.calls.length;

      // 水合前他页切本至 B
      await setActiveWordbook(bookB.id, 0);
      // 放行首次设置水合（不再触发 focus）
      act(() => {
        emitSettings({ ...baseSettings, activeWordbookId: bookB.id });
      });

      expect(await screen.findByText(/当前学习词本已切换/)).toBeTruthy();
      expect(screen.queryByRole('button', { name: /重练本轮错词/ })).toBeNull();
      expect(snapSpy.mock.calls.length).toBe(callsBeforeHydrate + 1);

      // NB-4b：水合期间删本 A -> 水合完成后自动刷新并显示原词本已删除
      cleanup();
      await setActiveWordbook(bookA.id, 0);
      vi.spyOn(settingsService, 'subscribeSettings').mockImplementation((onNext) => {
        emitSettings = onNext;
        return () => {};
      });
      renderApp(spellingRoundPath(sessionId));
      expect(await screen.findByRole('button', { name: /重练本轮错词（1 词）/ })).toBeTruthy();

      await deleteWordbook(bookA.id, 0);
      act(() => {
        emitSettings({ ...baseSettings, activeWordbookId: bookB.id });
      });
      expect(await screen.findByText(/原单词本已删除/)).toBeTruthy();
      expect(screen.queryByRole('button', { name: /重练本轮错词/ })).toBeNull();

      // NB-4c：同本正常完成 -> 首次水合完全匹配，零冗余补刷
      cleanup();
      const { bookA: bookC, sessionId: sessionIdC } = await createCompletedMistakeRound('同本 C');
      await setActiveWordbook(bookC.id, 0);
      vi.spyOn(settingsService, 'subscribeSettings').mockImplementation((onNext) => {
        emitSettings = onNext;
        return () => {};
      });
      const sameBookSnapSpy = vi.spyOn(spellingService, 'getSpellingRoundSnapshot');
      renderApp(spellingRoundPath(sessionIdC));
      expect(await screen.findByRole('button', { name: /重练本轮错词（1 词）/ })).toBeTruthy();
      const countBeforeSameHydrate = sameBookSnapSpy.mock.calls.length;

      act(() => {
        emitSettings({ ...baseSettings, activeWordbookId: bookC.id });
      });
      await waitFor(() => expect(sameBookSnapSpy.mock.calls.length).toBe(countBeforeSameHydrate));
    });

    it('NB-4d（SPELLING-P3-1 正式收口）：已完成轮次带最后一题反馈时，首次水合窗口切本立即清除反馈且切回不复活', async () => {
      const { bookA, bookB, sessionId, opId } = await createCompletedMistakeRound();
      const baseSettings = await getSettings();

      // 预置最后一题反馈定位（与真实刷新保留反馈一致）
      const feedbackRef = { sessionId, generation: 0, operationId: opId };
      window.sessionStorage.setItem(`wordflow:spelling-feedback:${sessionId}`, JSON.stringify(feedbackRef));

      let emitSettings!: (s: AppSettings) => void;
      vi.spyOn(settingsService, 'subscribeSettings').mockImplementation((onNext) => {
        emitSettings = onNext;
        return () => {};
      });

      render(
        <MemoryRouter initialEntries={[{ pathname: spellingRoundPath(sessionId), state: { feedback: feedbackRef } }]}>
          <DataGenerationProvider restored={false}>
            <DictionaryProvider>
              <SettingsProvider>
                <WordbooksProvider>
                  <ToastProvider>
                    <Routes>
                      <Route path="/spelling/:sessionId" element={<SpellingRoundPage />} />
                    </Routes>
                  </ToastProvider>
                </WordbooksProvider>
              </SettingsProvider>
            </DictionaryProvider>
          </DataGenerationProvider>
        </MemoryRouter>,
      );
      expect(await screen.findByRole('region', { name: '答案反馈' })).toBeTruthy();

      // 首次水合前他页切本至 B -> 放行设置水合（不触发 focus）
      await setActiveWordbook(bookB.id, 0);
      act(() => {
        emitSettings({ ...baseSettings, activeWordbookId: bookB.id });
      });

      // 反馈被清除，进入总结态并显示切本提示
      await waitFor(() => {
        expect(screen.queryByRole('region', { name: '答案反馈' })).toBeNull();
      });
      expect(await screen.findByRole('heading', { name: '拼写总结' })).toBeTruthy();
      expect(window.sessionStorage.getItem(`wordflow:spelling-feedback:${sessionId}`)).toBeNull();

      // 切回原词本 A 并触发刷新 -> 已清除反馈绝不复活
      await setActiveWordbook(bookA.id, 0);
      act(() => {
        emitSettings({ ...baseSettings, activeWordbookId: bookA.id });
      });
      expect(await screen.findByRole('button', { name: /重练本轮错词（1 词）/ })).toBeTruthy();
      expect(screen.queryByRole('region', { name: '答案反馈' })).toBeNull();
    });
  });

  describe('P2-2（NB-5）：所属词本在途去重保留尾随补读、切词隔离与 8A 笔记并发保护', () => {
    it('NB-5a / NB-5b / NB-5d：旧归属查询在途期间他页重命名并触发 focus，放行旧结果后自动尾随补读收敛，且不破坏 8A 笔记草稿与 expected', async () => {
      const user = userEvent.setup();
      const book1 = await createWordbook('原词本名', 0);
      const wAbandon = createWordId('abandon');
      await addWordbookWords(book1.id, [wAbandon], 0);
      await saveWordNote(wAbandon, { text: '初始笔记', examples: [] }, 0, null);

      const deferredFirst = createDeferred<Awaited<ReturnType<typeof wordbookService.listWordbooksForWord>>>();
      const origList = wordbookService.listWordbooksForWord;
      const listSpy = vi
        .spyOn(wordbookService, 'listWordbooksForWord')
        .mockImplementationOnce(() => deferredFirst.promise)
        .mockImplementation((wid, gen) => origList(wid, gen));

      renderApp(wordPath(wAbandon));
      expect(await screen.findByRole('heading', { name: 'abandon' })).toBeTruthy();
      expect(listSpy).toHaveBeenCalledTimes(1);

      // 进入笔记编辑并输入本地草稿
      await user.click(screen.getByRole('button', { name: '编辑' }));
      const noteInput = screen.getByLabelText('笔记') as HTMLTextAreaElement;
      await user.clear(noteInput);
      await user.type(noteInput, '未保存的本地草稿');

      // 在首次归属查询仍挂起期间，他页重命名词本并修改笔记，且连续触发 focus + pageshow + visibilitychange
      await renameWordbook(book1.id, '最新词本名', 0);
      const currentNote = (await db.wordNotes.get(wAbandon))!;
      await saveWordNote(wAbandon, { text: '他页已提交的笔记', examples: [] }, 0, currentNote);

      act(() => {
        window.dispatchEvent(new Event('focus'));
        window.dispatchEvent(new Event('pageshow'));
        document.dispatchEvent(new Event('visibilitychange'));
      });

      // 放行首次旧快照 -> 应自动发起且仅发起 1 次尾随补读并收敛到「最新词本名」
      await act(async () => {
        deferredFirst.resolve({
          wordId: wAbandon,
          generation: 0,
          wordbooks: [{ wordbookId: book1.id, name: '原词本名', createdAt: book1.createdAt, position: 0, isActive: true }],
        });
      });

      const region = within(screen.getByRole('region', { name: '所属单词本' }));
      expect(await region.findByText('最新词本名')).toBeTruthy();
      expect(region.queryByText('原词本名')).toBeNull();
      expect(listSpy).toHaveBeenCalledTimes(2);

      // NB-5d：笔记草稿完好保留，点击保存仍被 8A 事务内 NOTE_CHANGED 拒绝
      expect((screen.getByLabelText('笔记') as HTMLTextAreaElement).value).toBe('未保存的本地草稿');
      await user.click(screen.getByRole('button', { name: '保存笔记' }));
      expect(await screen.findByText(/笔记已在其他页面修改/)).toBeTruthy();
      expect((await db.wordNotes.get(wAbandon))?.text).toBe('他页已提交的笔记');
    });

    it('NB-5c：词条 A→B→A 切词与旧请求迟到 reject 严格隔离', async () => {
      const user = userEvent.setup();
      const book = await createWordbook('测试本', 0);
      const wA = createWordId('abandon');
      const wB = createWordId('ability');
      await addWordbookWords(book.id, [wA], 0);

      const dA1 = createDeferred<Awaited<ReturnType<typeof wordbookService.listWordbooksForWord>>>();
      const origList = wordbookService.listWordbooksForWord;
      vi.spyOn(wordbookService, 'listWordbooksForWord')
        .mockImplementationOnce(() => dA1.promise)
        .mockImplementation((wid, gen) => origList(wid, gen));

      function Switcher() {
        const [wid, setWid] = useState<WordId>(wA);
        return (
          <MemoryRouter>
            <DataGenerationProvider restored={false}>
              <DictionaryProvider>
                <SettingsProvider>
                  <WordbooksProvider>
                    <ToastProvider>
                      <button type="button" onClick={() => setWid(wB)}>切B</button>
                      <button type="button" onClick={() => setWid(wA)}>切A</button>
                      <WordDetail validWordId={wid} hideNavBar />
                    </ToastProvider>
                  </WordbooksProvider>
                </SettingsProvider>
              </DictionaryProvider>
            </DataGenerationProvider>
          </MemoryRouter>
        );
      }

      render(<Switcher />);
      expect(await screen.findByText('abandon')).toBeTruthy();
      await user.click(screen.getByRole('button', { name: '切B' }));
      expect(await screen.findByText('ability')).toBeTruthy();
      await user.click(screen.getByRole('button', { name: '切A' }));
      const region = within(await screen.findByRole('region', { name: '所属单词本' }));
      expect(await region.findByText('测试本')).toBeTruthy();

      // 放行最初 A1 的迟到 reject -> 不得污染当前 A 的正常归属展示
      await act(async () => {
        dA1.reject(new Error('late A1 error'));
      });
      expect(region.getByText('测试本')).toBeTruthy();
      expect(region.queryByText(/late A1 error/)).toBeNull();
    });
  });

  describe('P2-3（NB-7）：离线词典统计版本不一致处理、并发去重与往返隔离', () => {
    it('NB-7a / NB-7b / NB-7d：v1→v2 仅计数一次；返回版本与目标不一致时有限补读，持续不一致退出加载并可重试', async () => {
      const user = userEvent.setup();
      const statsSpy = vi.spyOn(dictionaryLocalStats, 'getLocalDictionaryStats');

      // 1. 首次进入设置离线词典面板（StrictMode 下同样去重）
      renderApp('/settings?panel=dictionary');
      expect(await screen.findByText('3 条')).toBeTruthy();
      expect(statsSpy).toHaveBeenCalledTimes(1);

      // 2. NB-7b：v1 → v2 稳定切换 -> 对 v2 仅调用 1 次计数（绝不因双 effect 触发 2 次）
      await seedDictionary([{ word: 'new1', translation: '新1' }], 'v2');
      await db.dictionaryImports.put({ id: 'builtin', activeVersion: 'v2', pending: null });
      statsSpy.mockClear();
      act(() => {
        dictionaryInitController.emitAvailability({ status: 'available', activeVersion: 'v2' });
      });
      expect(await screen.findByText('1 条')).toBeTruthy();
      expect(statsSpy).toHaveBeenCalledTimes(1);

      // 3. NB-7a & NB-7d：v2 → v3 时 getLocalDictionaryStats 持续返回旧版本 v2 -> 有限自动补读后退出「正在统计」，展示明确错误与可重试按钮
      statsSpy.mockClear();
      statsSpy
        .mockResolvedValueOnce({ status: 'available', activeVersion: 'v2', entryCount: 1 })
        .mockResolvedValueOnce({ status: 'available', activeVersion: 'v2', entryCount: 1 })
        .mockResolvedValueOnce({ status: 'available', activeVersion: 'v3', entryCount: 0 });

      act(() => {
        dictionaryInitController.emitAvailability({ status: 'available', activeVersion: 'v3' });
      });

      // 不得永久停留在「正在统计…」，也不得把 v2 的 1 条标为 v3
      expect(await screen.findByText('数量读取失败')).toBeTruthy();
      expect(screen.queryByText('正在统计…')).toBeNull();
      expect(screen.queryByText('1 条')).toBeNull();
      expect(statsSpy).toHaveBeenCalledTimes(2); // 1 次初查 + 1 次有限自动补读

      // 点击只读重试 -> 成功展示真实 0 条
      await user.click(screen.getByRole('button', { name: '重新读取数量' }));
      expect(await screen.findByText('0 条')).toBeTruthy();
    });

    it('NB-7c：版本往返 v1→v2→v1、v1→null→v1 与旧版本迟到 resolve/reject 隔离（含 StrictMode）', async () => {
      const dV1 = createDeferred<dictionaryLocalStats.LocalDictionaryStats>();
      const dV2 = createDeferred<dictionaryLocalStats.LocalDictionaryStats>();
      vi.spyOn(dictionaryLocalStats, 'getLocalDictionaryStats')
        .mockImplementationOnce(() => dV1.promise)
        .mockImplementationOnce(() => dV2.promise)
        .mockResolvedValueOnce({ status: 'available', activeVersion: 'v1', entryCount: 3 });

      function StrictSettingsHost() {
        return <SettingsPage />;
      }

      render(
        <StrictMode>
          <MemoryRouter initialEntries={['/settings?panel=dictionary']}>
            <DataGenerationProvider restored={false}>
              <DictionaryProvider>
                <SettingsProvider>
                  <WordbooksProvider>
                    <ToastProvider>
                      <StrictSettingsHost />
                    </ToastProvider>
                  </WordbooksProvider>
                </SettingsProvider>
              </DictionaryProvider>
            </DataGenerationProvider>
          </MemoryRouter>
        </StrictMode>,
      );

      expect(await screen.findByText('正在统计…')).toBeTruthy();

      // 切换 v1 → v2 → null → v1，再放行旧 promise，不应报错或污染最新 v1 的 3 条
      act(() => {
        dictionaryInitController.emitAvailability({ status: 'available', activeVersion: 'v2' });
      });
      act(() => {
        dictionaryInitController.emitAvailability({ status: 'unavailable', activeVersion: null });
      });
      act(() => {
        dictionaryInitController.emitAvailability({ status: 'available', activeVersion: 'v1' });
      });
      expect(await screen.findByText('3 条')).toBeTruthy();
      await act(async () => {
        dV1.reject(new Error('late v1 error'));
        dV2.resolve({ status: 'available', activeVersion: 'v2', entryCount: 99 });
      });
      expect(screen.getByText('3 条')).toBeTruthy();
      expect(screen.queryByText('99 条')).toBeNull();
    });
  });

  describe('P3-2（NB-10）：巩固练习页与总结页在代次变化时清除旧状态、区分三类错误且不覆写恢复终态', () => {
    it('NB-10a / NB-10b / NB-10c：练习页与总结页捕获 generation-changed 清除旧计数/列表/重试，区分 generation-unavailable 与普通失败', async () => {
      const user = userEvent.setup();
      const book = await createWordbook('巩固恢复本', 0);
      const wAbandon = createWordId('abandon');
      const wAbility = createWordId('ability');
      await addWordbookWords(book.id, [wAbandon, wAbility], 0);

      // 完成背诵使两词进入今日巩固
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
      await rateConsolidation(
        { sessionId: cId, operationId: cStart!.current!.operationId, rating: 'Good', activeDurationMs: 500 },
        0,
      );

      // --- NB-10a：练习页词表先加载成功，随后代次变化 -> 清除旧计数与列表，隐藏无效重试，展示重新打开首页 ---
      const reviewSpy = vi.spyOn(consolidationService, 'getConsolidationRoundReview');
      renderApp(consolidationRoundPath(cId));
      expect(await screen.findByRole('button', { name: '词表' })).toBeTruthy();
      await user.click(screen.getByRole('button', { name: '词表' }));
      const panel = await screen.findByLabelText('本轮巩固词表');
      expect(await within(panel).findByText(/已练习 · 1 词（共 1 次评分）/)).toBeTruthy();

      // 关闭并模拟代次变化后重开词表
      await user.click(within(panel).getByRole('button', { name: '关闭' }));
      reviewSpy.mockRejectedValueOnce(new DataGenerationError('generation-changed'));
      const beforeGenFail = await snapshot13TablesAndGeneration();
      await user.click(screen.getByRole('button', { name: '词表' }));
      const panelAfter = await screen.findByLabelText('本轮巩固词表');
      expect(await within(panelAfter).findByRole('button', { name: '重新打开首页' })).toBeTruthy();
      expect(within(panelAfter).queryByText(/1 词（共 1 次评分）/)).toBeNull();
      expect(within(panelAfter).queryByRole('button', { name: '重试' })).toBeNull();
      expect(await snapshot13TablesAndGeneration()).toEqual(beforeGenFail);

      // --- NB-10b & NB-10c：完成巩固进入总结页，验证普通错误 / generation-unavailable / generation-changed 三态区分 ---
      cleanup();
      reviewSpy.mockRestore();
      const cNext = await consolidationService.getConsolidationSession(cId);
      await rateConsolidation(
        { sessionId: cId, operationId: cNext.current!.operationId, rating: 'Good', activeDurationMs: 500 },
        0,
      );

      const sumSpy = vi
        .spyOn(consolidationService, 'getConsolidationRoundReview')
        .mockRejectedValueOnce(new Error('temporary read error'))
        .mockRejectedValueOnce(new DataGenerationError('generation-unavailable'))
        .mockRejectedValueOnce(new DataGenerationError('generation-changed'));

      renderApp(consolidationRoundPath(cId));
      // 1) 普通读取失败：保留只读重试，不误报完整恢复
      expect(await screen.findByText(/已练习词表读取失败/)).toBeTruthy();
      const retryReviewBtn = screen.getByRole('button', { name: '重新读取词表' });

      // 2) generation-unavailable：明确提示无法核实代次，保留只读重试，不误报完整恢复
      await user.click(retryReviewBtn);
      expect(await screen.findByText(/无法核实本地数据代次/)).toBeTruthy();
      expect(screen.getByRole('button', { name: '重新读取词表' })).toBeTruthy();

      // 3) generation-changed：清除旧状态与无效重试，提供安全重新打开入口
      await user.click(screen.getByRole('button', { name: '重新读取词表' }));
      expect(await screen.findByRole('button', { name: '重新打开首页' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: '重新读取词表' })).toBeNull();
      expect(screen.queryByRole('button', { name: '查看详情' })).toBeNull();
      void sumSpy;
    });
  });
});
