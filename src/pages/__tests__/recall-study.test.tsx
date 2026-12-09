// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { studyPath } from '../../components/format';
import { saveWordNote } from '../../services/dictionary';
import {
  getRecallSession,
  rateRecall,
  startRecallSession,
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

const rateInterceptor = vi.hoisted(() => ({
  calls: [] as Array<{ sessionId: string; operationId: string; rating: string; activeDurationMs?: number }>,
  override: null as
    | null
    | ((input: { sessionId: string; operationId: string; rating: 'Again' | 'Hard' | 'Good' | 'Easy'; activeDurationMs?: number }) => Promise<unknown> | null),
}));

vi.mock('../../services/dictionary-init', async () => {
  const mod = await import('./mock-dictionary-init');
  return mod.dictionaryInitMock;
});

vi.mock('../../services/recall-sessions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/recall-sessions')>();
  return {
    ...actual,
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
    vi.useRealTimers();
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    rateInterceptor.override = null;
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
    await user.click(screen.getByRole('button', { name: /不认识/ }));

    // 必须停留在暂停界面，绝不自动进入下一轮展示
    expect(await screen.findByRole('heading', { name: '还剩最后 1 个词待巩固' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '显示释义' })).toBeNull();

    // 显式点击「继续巩固」后才再次展示该词
    await user.click(screen.getByRole('button', { name: '继续巩固' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'solo' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '显示释义' }));
    await user.click(screen.getByRole('button', { name: /^认识/ }));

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

    const goodBtn = screen.getByRole('button', { name: /^认识/ }) as HTMLButtonElement;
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
});
