// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation, useNavigate } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../App';
import { studyPath } from '../../components/format';
import { db } from '../../db/instance';
import { resetSpeechStore } from '../../hooks/speech';
import { saveWordNote } from '../../services/dictionary';
import {
  getRecallSession,
  rateRecall,
  startRecallSession,
  startSelectedRecallSession,
} from '../../services/recall-sessions';
import { getRecallSessionSummary } from '../../services/recall-summary';
import { updateSettings } from '../../services/settings';
import {
  addWordbookWords,
  createWordbook,
  deleteWordbook,
  setActiveWordbook,
} from '../../services/wordbooks';
import { renderApp, resetDb, seedDictionary } from './helpers';
import { dictionaryInitController } from './mock-dictionary-init';
import type { WordId } from '../../types';

const rateInterceptor = vi.hoisted(() => ({
  calls: [] as Array<{ sessionId: string; operationId: string; rating: string; activeDurationMs?: number }>,
  override: null as
    | null
    | ((input: { sessionId: string; operationId: string; rating: 'Again' | 'Hard' | 'Good' | 'Easy'; activeDurationMs?: number }) => Promise<unknown> | null),
}));

const sessionGetInterceptor = vi.hoisted(() => ({
  override: null as null | ((sessionId: string) => Promise<unknown> | null),
}));

const wordDetailsInterceptor = vi.hoisted(() => ({
  override: null as null | ((wordId: WordId) => Promise<unknown> | null),
}));

vi.mock('../../services/dictionary-init', async () => {
  const mod = await import('./mock-dictionary-init');
  return mod.dictionaryInitMock;
});

vi.mock('../../services/dictionary', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/dictionary')>();
  return {
    ...actual,
    getWordDetails: (wordId: WordId) => {
      const custom = wordDetailsInterceptor.override?.(wordId) ?? null;
      if (custom) {
        return custom as ReturnType<typeof actual.getWordDetails>;
      }
      return actual.getWordDetails(wordId);
    },
  };
});

vi.mock('../../services/recall-sessions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/recall-sessions')>();
  return {
    ...actual,
    getRecallSession: (sessionId: string) => {
      const custom = sessionGetInterceptor.override?.(sessionId) ?? null;
      if (custom) {
        return custom as ReturnType<typeof actual.getRecallSession>;
      }
      return actual.getRecallSession(sessionId);
    },
    rateRecall: (input: {
      sessionId: string;
      operationId: string;
      rating: 'Again' | 'Hard' | 'Good' | 'Easy';
      activeDurationMs?: number;
    }) => {
      rateInterceptor.calls.push(input);
      const custom = rateInterceptor.override?.(input) ?? null;
      if (custom) {
        return custom;
      }
      return actual.rateRecall(input);
    },
  };
});

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: state,
  });
  document.dispatchEvent(new Event('visibilitychange'));
}

describe('背单词页面：展开释义、真实间隔预览、Again 暂停继续、断点恢复与异常处理', () => {
  beforeEach(async () => {
    await resetDb();
    dictionaryInitController.reset();
    rateInterceptor.calls = [];
    rateInterceptor.override = null;
    sessionGetInterceptor.override = null;
    wordDetailsInterceptor.override = null;
    vi.useRealTimers();
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    rateInterceptor.override = null;
    sessionGetInterceptor.override = null;
    wordDetailsInterceptor.override = null;
    cleanup();
  });

  it('默认隐藏释义，点击后显示完整词条与个人笔记，展示真实评分间隔，并传入前台可见学习时长', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 8, 9, 0, 0));

    const user = userEvent.setup();
    const version = await seedDictionary([
      {
        word: 'abandon',
        phonetic: "ə'bændən",
        translation: 'vt. 放弃, 抛弃',
        definition: 'v. forsake, leave behind',
        partOfSpeech: 'v.',
        inflections: [{ label: '过去式', form: 'abandoned' }],
        tags: ['ky', 'cet4'],
        collins: 3,
        oxford: true,
      },
      {
        word: 'ability',
        phonetic: "ə'bɪləti",
        translation: 'n. 能力',
      },
    ]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    await saveWordNote('word:v1:abandon', {
      text: '词根助记：离开控制',
      examples: ['Never abandon hope.'],
    });

    const book = await createWordbook('背诵测试本');
    await addWordbookWords(book.id, ['word:v1:abandon', 'word:v1:ability']);

    renderApp('/study');

    // 默认展示英文、音标与发音，隐藏释义和四档评分按钮
    expect(await screen.findByRole('heading', { level: 1, name: 'abandon' })).toBeTruthy();
    expect(await screen.findByText("/ə'bændən/")).toBeTruthy();
    expect(screen.getByText('已答 0 / 2')).toBeTruthy();
    expect(screen.getByText('剩余新词 2')).toBeTruthy();
    expect(screen.queryByText('放弃, 抛弃')).toBeNull();
    expect(screen.queryByRole('button', { name: /不认识/ })).toBeNull();

    // 模拟前台停留 5 秒 -> 切到后台 20 秒 -> 回到前台 3 秒 = 8000ms
    vi.setSystemTime(new Date(2026, 11, 8, 9, 0, 5));
    act(() => setVisibility('hidden'));
    vi.setSystemTime(new Date(2026, 11, 8, 9, 0, 25));
    act(() => setVisibility('visible'));
    vi.setSystemTime(new Date(2026, 11, 8, 9, 0, 28));

    // 点击显示释义
    await user.click(screen.getByRole('button', { name: '显示释义' }));

    expect(screen.getByText('放弃, 抛弃')).toBeTruthy();
    expect(screen.getByText('forsake, leave behind')).toBeTruthy();
    expect(screen.getByText('过去式：')).toBeTruthy();
    expect(screen.getByText('abandoned')).toBeTruthy();
    expect(screen.getByText('考研')).toBeTruthy();
    expect(screen.getByText('词根助记：离开控制')).toBeTruthy();
    expect(screen.getByText('Never abandon hope.')).toBeTruthy();

    // 四个按钮均显示由服务返回的真实时间单位（分钟/天等），不为空或破折号
    const againBtn = screen.getByRole('button', { name: /^不认识/ });
    const hardBtn = screen.getByRole('button', { name: /^模糊/ });
    const goodBtn = screen.getByRole('button', { name: /^认识/ });
    const easyBtn = screen.getByRole('button', { name: /^熟练/ });
    for (const btn of [againBtn, hardBtn, goodBtn, easyBtn]) {
      expect(btn.textContent).toMatch(/(秒|分钟|小时|天|个月|年)/);
    }

    // 评 Good 进入下一词
    await user.click(goodBtn);
    expect(await screen.findByRole('heading', { level: 1, name: 'ability' })).toBeTruthy();
    expect(screen.getByText('已答 1 / 2')).toBeTruthy();
    expect(screen.getByText('剩余新词 1')).toBeTruthy();

    // 验证提交使用了服务生成的 operationId 与真实前台时长 8000ms
    expect(rateInterceptor.calls).toHaveLength(1);
    expect(rateInterceptor.calls[0].operationId).toContain('recall-v1');
    expect(rateInterceptor.calls[0].activeDurationMs).toBe(8000);
  });

  it('点击卡面展开释义，发音按钮只朗读且保留词条历史入口', async () => {
    const speak = vi.fn();
    vi.stubGlobal('speechSynthesis', {
      getVoices: () => [{ lang: 'en-GB', localService: true, name: '本地英音' }],
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      cancel: vi.fn(),
      speak,
    });
    vi.stubGlobal('SpeechSynthesisUtterance', class {
      readonly text: string;

      constructor(text: string) {
        this.text = text;
      }
    });
    resetSpeechStore();

    try {
      const user = userEvent.setup();
      const version = await seedDictionary([
        { word: 'apple', phonetic: 'ˈæpəl', translation: 'n. 苹果' },
      ]);
      dictionaryInitController.reset({
        availability: { status: 'available', activeVersion: version },
      });
      const book = await createWordbook('卡面展开测试本');
      await addWordbookWords(book.id, ['word:v1:apple']);

      renderApp('/study');
      await screen.findByText('/ˈæpəl/');
      await user.click(screen.getByRole('button', { name: '英音朗读 apple' }));
      expect(speak).toHaveBeenCalledWith(expect.objectContaining({ text: 'apple' }));
      expect(screen.queryByRole('region', { name: '词条释义' })).toBeNull();

      await user.click(screen.getByRole('heading', { level: 1, name: 'apple' }));
      expect(screen.getByRole('region', { name: '词条释义' })).toBeTruthy();
      expect(screen.getByText('苹果')).toBeTruthy();
      expect(speak).toHaveBeenCalledTimes(1);

      await user.click(screen.getByRole('button', { name: '查看完整词条与历史' }));
      expect(await screen.findByRole('heading', { name: '学习记录' })).toBeTruthy();
    } finally {
      cleanup();
      resetSpeechStore();
      vi.unstubAllGlobals();
    }
  });

  it('单字评 Again 后进入 awaiting-continuation 暂停态且禁止自动循环，显式点击继续巩固后可完成', async () => {
    const user = userEvent.setup();
    const version = await seedDictionary([
      { word: 'solo', translation: 'adj. 单独的' },
    ]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    const book = await createWordbook('单字巩固本');
    await addWordbookWords(book.id, ['word:v1:solo']);

    renderApp('/study');
    expect(await screen.findByRole('heading', { level: 1, name: 'solo' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '显示释义' }));
    await user.click(await screen.findByRole('button', { name: /不认识/ }));

    // 必须停留在暂停界面，绝不自动进入下一轮展示
    expect(await screen.findByRole('heading', { name: '还剩最后 1 个词待巩固' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '显示释义' })).toBeNull();

    // 显式点击「继续巩固」后才再次展示该词
    await user.click(screen.getByRole('button', { name: '继续巩固' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'solo' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '显示释义' }));
    await user.click(await screen.findByRole('button', { name: /^认识/ }));

    // 完成会话
    await waitFor(async () => {
      const sessionId = rateInterceptor.calls[0].sessionId;
      const summary = await getRecallSessionSummary(sessionId);
      expect(summary.state).toBe('completed');
      expect(summary.ratings.Again).toBe(1);
      expect(summary.ratings.Good).toBe(1);
    });
  });

  it('评分为异步提交期间锁定全部按钮防双击，中途退出不误标记完成且重新进入恢复断点', async () => {
    const user = userEvent.setup();
    const version = await seedDictionary([
      { word: 'first', translation: 'num. 第一' },
      { word: 'second', translation: 'num. 第二' },
    ]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    const book = await createWordbook('断点本');
    await addWordbookWords(book.id, ['word:v1:first', 'word:v1:second']);

    // 拦截第一次 rateRecall 以验证按钮锁定和防连点
    let releaseRate!: () => void;
    let blockedOnce = false;
    rateInterceptor.override = (input) => {
      if (!blockedOnce) {
        blockedOnce = true;
        return new Promise((resolve, reject) => {
          releaseRate = () => {
            void rateRecall(input).then(resolve, reject);
          };
        });
      }
      return null;
    };

    const view = renderApp('/study');
    expect(await screen.findByRole('heading', { level: 1, name: 'first' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '显示释义' }));

    const goodBtn = await screen.findByRole('button', { name: /^认识/ }) as HTMLButtonElement;
    act(() => {
      fireEvent.click(goodBtn);
      fireEvent.click(goodBtn);
    });
    expect(rateInterceptor.calls).toHaveLength(1);
    expect(goodBtn.disabled).toBe(true);
    expect((screen.getByRole('button', { name: /不认识/ }) as HTMLButtonElement).disabled).toBe(true);

    // 放行评分提交
    rateInterceptor.override = null;
    await act(async () => {
      releaseRate();
    });

    expect(await screen.findByRole('heading', { level: 1, name: 'second' })).toBeTruthy();
    const sessionId = rateInterceptor.calls[0].sessionId;

    // 用户点击返回首页中途退出 -> 不得将任务标记完成
    await user.click(screen.getByRole('button', { name: '返回首页' }));
    expect(await screen.findByRole('button', { name: '继续学习' })).toBeTruthy();
    expect((await getRecallSession(sessionId)).state).toBe('ready');

    // 模拟刷新/重新打开原会话路径 -> 直接从 second 断点恢复
    view.unmount();
    renderApp(studyPath(sessionId));
    expect(await screen.findByRole('heading', { level: 1, name: 'second' })).toBeTruthy();
    expect(screen.getByText('已答 1 / 2')).toBeTruthy();
  });

  it('正确处理 stale-operation 重读，以及 book-changed、scope-changed、book-deleted 状态', async () => {
    const user = userEvent.setup();
    const version = await seedDictionary([
      { word: 'one', translation: 'num. 一' },
      { word: 'two', translation: 'num. 二' },
    ]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    const bookA = await createWordbook('词本A');
    const bookB = await createWordbook('词本B');
    await addWordbookWords(bookA.id, ['word:v1:one', 'word:v1:two']);

    const started = await startRecallSession(bookA.id);
    expect(started?.state).toBe('ready');
    if (started?.state !== 'ready') throw new Error('expected ready');
    const sessionId = started.session.id;

    // 1. 打开页面，但另一标签页先一步提交了第一张卡 -> 提交时触发 stale-operation 并自动刷新到 two
    const view1 = renderApp(studyPath(sessionId));
    expect(await screen.findByRole('heading', { level: 1, name: 'one' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '显示释义' }));

    await rateRecall({
      sessionId,
      operationId: started.current.operationId,
      rating: 'Easy',
      activeDurationMs: 500,
    });

    await user.click(screen.getByRole('button', { name: /不认识/ }));
    expect(await screen.findByRole('heading', { level: 1, name: 'two' })).toBeTruthy();
    view1.unmount();

    // 2. book-changed -> 点击「切回原单词本并继续」自动恢复
    await setActiveWordbook(bookB.id);
    const view2 = renderApp(studyPath(sessionId));
    expect(await screen.findByRole('heading', { name: '当前单词本已切换' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '切回原单词本并继续' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'two' })).toBeTruthy();
    view2.unmount();

    // 3. scope-changed
    await updateSettings({ reviewAcrossWordbooks: true });
    const view3 = renderApp(studyPath(sessionId));
    expect(await screen.findByRole('heading', { name: '复习范围设置已变更' })).toBeTruthy();
    view3.unmount();

    // 4. book-deleted
    await deleteWordbook(bookA.id);
    renderApp(studyPath(sessionId));
    expect(await screen.findByRole('heading', { name: '起始单词本已删除' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '查看本轮总结' })).toBeTruthy();
  });

  it('切卡后绝不残留旧词拼写/音标/释义/笔记，详情失败时阻止评分并允许重试后写入正确 wordId', async () => {
    const user = userEvent.setup();
    const version = await seedDictionary([
      {
        word: 'apple',
        phonetic: "'æpl",
        translation: 'n. 苹果',
      },
      {
        word: 'banana',
        phonetic: "bə'nɑːnə",
        translation: 'n. 香蕉',
      },
    ]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    await saveWordNote('word:v1:apple', { text: '苹果助记笔记', examples: [] });
    await saveWordNote('word:v1:banana', { text: '香蕉助记笔记', examples: [] });

    const book = await createWordbook('切卡安全本');
    await addWordbookWords(book.id, ['word:v1:apple', 'word:v1:banana']);

    let rejectBananaDetails!: (err: Error) => void;
    let bananaIntercepted = false;
    wordDetailsInterceptor.override = (wordId) => {
      if (wordId === 'word:v1:banana' && !bananaIntercepted) {
        bananaIntercepted = true;
        return new Promise((_resolve, reject) => {
          rejectBananaDetails = reject;
        });
      }
      return null;
    };

    renderApp('/study');
    expect(await screen.findByRole('heading', { level: 1, name: 'apple' })).toBeTruthy();
    expect(await screen.findByText("/'æpl/")).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '显示释义' }));
    expect(screen.getByText('苹果')).toBeTruthy();
    expect(screen.getByText('苹果助记笔记')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: /^认识/ }));

    // 切卡至 banana 且详情仍在加载时：不得残留 apple 的任何信息，展开状态立即归零
    expect(await screen.findByRole('heading', { level: 1, name: 'banana' })).toBeTruthy();
    expect(screen.queryByText("/'æpl/")).toBeNull();
    expect(screen.queryByText('苹果')).toBeNull();
    expect(screen.queryByText('苹果助记笔记')).toBeNull();
    expect(screen.queryByRole('button', { name: /^认识/ })).toBeNull();

    // 即使在详情加载期间点击显示释义，也必须停留在加载中且不允许评分
    await user.click(screen.getByRole('button', { name: '显示释义' }));
    expect(screen.getByText('正在加载释义…')).toBeTruthy();
    expect(screen.queryByText('苹果')).toBeNull();
    expect(screen.queryByRole('button', { name: /^认识/ })).toBeNull();

    // 详情读取失败 -> 展示明确重试入口，且禁止评分
    await act(async () => {
      rejectBananaDetails(new Error('词典分片读取中断'));
    });
    expect(await screen.findByText(/词条详情加载失败/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '重试加载词条' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^认识/ })).toBeNull();

    // 点击重试 -> 加载 banana 真实详情并完成评分
    wordDetailsInterceptor.override = null;
    await user.click(screen.getByRole('button', { name: '重试加载词条' }));
    expect(await screen.findByText("/bə'nɑːnə/")).toBeTruthy();
    expect(screen.getByText('香蕉')).toBeTruthy();
    expect(screen.getByText('香蕉助记笔记')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: /^认识/ }));

    await waitFor(async () => {
      const reviews = await db.recallReviews.toArray();
      expect(reviews).toHaveLength(2);
      expect(reviews.map((r) => r.wordId)).toEqual(
        expect.arrayContaining(['word:v1:apple', 'word:v1:banana']),
      );
    });
  });

  it('路由切换 A->B 及 A->B->A 竞态下，旧会话迟到响应与 completed 跳转均被丢弃，写入真实目标 sessionId', async () => {
    const user = userEvent.setup();
    const version = await seedDictionary([
      { word: 'alpha', translation: 'n. 阿尔法' },
      { word: 'beta', translation: 'n. 贝塔' },
    ]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    const book = await createWordbook('多会话竞态本');
    await addWordbookWords(book.id, ['word:v1:alpha', 'word:v1:beta']);

    const sessionA = await startSelectedRecallSession(book.id, ['word:v1:alpha']);
    const sessionB = await startSelectedRecallSession(book.id, ['word:v1:beta']);
    if (!sessionA || !sessionB) {
      throw new Error('expected sessions');
    }
    const idA = sessionA.session.id;
    const idB = sessionB.session.id;

    let releaseSlowB!: (view: Awaited<ReturnType<typeof getRecallSession>>) => void;
    let interceptB = false;
    sessionGetInterceptor.override = (sid) => {
      if (sid === idB && interceptB) {
        interceptB = false;
        return new Promise((resolve) => {
          releaseSlowB = resolve;
        });
      }
      return null;
    };

    function RouteHarness() {
      const navigate = useNavigate();
      const location = useLocation();
      return (
        <>
          <div data-testid="current-path">{location.pathname}</div>
          <button type="button" onClick={() => void navigate(studyPath(idA))}>
            切到A
          </button>
          <button type="button" onClick={() => void navigate(studyPath(idB))}>
            切到B
          </button>
          <App />
        </>
      );
    }

    render(
      <MemoryRouter initialEntries={[studyPath(idA)]}>
        <RouteHarness />
      </MemoryRouter>,
    );

    // 初始在 A
    expect(await screen.findByRole('heading', { level: 1, name: 'alpha' })).toBeTruthy();

    // 1. A -> B（慢请求挂起）-> A：回到 A 加载完成，再放行 B 的迟到响应（甚至伪造为 completed），不得覆盖 A 或跳到 B 的总结
    interceptB = true;
    await user.click(screen.getByRole('button', { name: '切到B' }));
    await user.click(screen.getByRole('button', { name: '切到A' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'alpha' })).toBeTruthy();

    const realB = await getRecallSession(idB);
    await act(async () => {
      releaseSlowB({ ...realB, state: 'completed', current: null });
    });

    expect(screen.getByTestId('current-path').textContent).toBe(studyPath(idA));
    expect(screen.getByRole('heading', { level: 1, name: 'alpha' })).toBeTruthy();

    // 2. 在 A 提交评分，但拦截 A 评分后的重读，立刻切到 B -> A 迟到的 completed 重读不得打断 B
    let releaseReloadA!: (view: Awaited<ReturnType<typeof getRecallSession>>) => void;
    let interceptReloadA = false;
    sessionGetInterceptor.override = (sid) => {
      if (sid === idA && interceptReloadA) {
        interceptReloadA = false;
        return new Promise((resolve) => {
          releaseReloadA = resolve;
        });
      }
      return null;
    };

    await user.click(screen.getByRole('button', { name: '显示释义' }));
    interceptReloadA = true;
    await user.click(await screen.findByRole('button', { name: /^认识/ }));

    // 等待 A 的评分真正落库后，在 A 重读返回前切到 B
    await waitFor(async () => {
      const reviews = await db.recallReviews.toArray();
      expect(reviews).toHaveLength(1);
      expect(reviews[0].sessionId).toBe(idA);
      expect(reviews[0].wordId).toBe('word:v1:alpha');
    });

    await user.click(screen.getByRole('button', { name: '切到B' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'beta' })).toBeTruthy();

    const completedA = await getRecallSession(idA);
    await act(async () => {
      releaseReloadA(completedA);
    });

    // 仍停留在 B，未被 A 的 completed 重读跳转到 A 的总结页
    expect(screen.getByTestId('current-path').textContent).toBe(studyPath(idB));
    expect(screen.getByRole('heading', { level: 1, name: 'beta' })).toBeTruthy();

    // 在 B 上评分，确认落库的是 sessionB / beta
    await user.click(screen.getByRole('button', { name: '显示释义' }));
    await user.click(await screen.findByRole('button', { name: /^认识/ }));

    await waitFor(async () => {
      const reviews = await db.recallReviews.toArray();
      expect(reviews).toHaveLength(2);
      expect(reviews.find((r) => r.sessionId === idA)?.wordId).toBe('word:v1:alpha');
      expect(reviews.find((r) => r.sessionId === idB)?.wordId).toBe('word:v1:beta');
    });
  });

  it('评分保存成功但重读会话失败时，锁定旧评分按钮并提供独立重新读取入口，不重复提交评分', async () => {
    const user = userEvent.setup();
    const version = await seedDictionary([
      { word: 'first', translation: 'num. 第一' },
      { word: 'second', translation: 'num. 第二' },
    ]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    const book = await createWordbook('重读失败本');
    await addWordbookWords(book.id, ['word:v1:first', 'word:v1:second']);

    renderApp('/study');
    expect(await screen.findByRole('heading', { level: 1, name: 'first' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '显示释义' }));

    // 放行 rateRecall，但令随后的 getRecallSession 失败一次
    let failReloadOnce = true;
    sessionGetInterceptor.override = () => {
      if (failReloadOnce) {
        failReloadOnce = false;
        return Promise.reject(new Error('会话读取暂时失败'));
      }
      return null;
    };

    await user.click(await screen.findByRole('button', { name: /^认识/ }));

    expect(await screen.findByText(/本次评分已保存，但重新读取会话失败/)).toBeTruthy();
    const reloadBtn = screen.getByRole('button', { name: '重新读取会话' });
    expect(reloadBtn).toBeTruthy();

    // 旧评分按钮全部锁定
    for (const label of [/^不认识/, /^模糊/, /^认识/, /^熟练/]) {
      const btn = screen.getByRole('button', { name: label }) as HTMLButtonElement;
      expect(btn.disabled).toBe(true);
    }

    // 尝试再次点击旧按钮不触发额外提交
    fireEvent.click(screen.getByRole('button', { name: /^认识/ }));
    expect(rateInterceptor.calls).toHaveLength(1);

    // 点击独立重读按钮 -> 正常前进至 second，数据库仅有 1 条 first 评分记录
    sessionGetInterceptor.override = null;
    await user.click(reloadBtn);
    expect(await screen.findByRole('heading', { level: 1, name: 'second' })).toBeTruthy();

    const reviews = await db.recallReviews.toArray();
    expect(reviews).toHaveLength(1);
    expect(reviews[0].wordId).toBe('word:v1:first');
  });
});
