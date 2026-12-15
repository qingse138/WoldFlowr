// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../App';
import { bookPath, formatShortDate } from '../../components/format';
import { db } from '../../db/instance';
import {
  type LearningWordListOptions,
  type LearningWordListPage,
} from '../../services/learning-word-list';
import {
  rateRecall,
  startRecallSession,
} from '../../services/recall-sessions';
import { getSettings } from '../../services/settings';
import { getWordLearningHistory } from '../../services/word-learning-history';
import { addWordbookWords, createWordbook } from '../../services/wordbooks';
import { renderApp, resetDb, seedDictionary } from './helpers';
import { dictionaryInitController } from './mock-dictionary-init';

const listInterceptor = vi.hoisted(() => ({
  override: null as
    | null
    | ((id: string, options?: LearningWordListOptions) => Promise<LearningWordListPage> | null),
}));

vi.mock('../../services/dictionary-init', async () => {
  const mod = await import('./mock-dictionary-init');
  return mod.dictionaryInitMock;
});

vi.mock('../../services/learning-word-list', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/learning-word-list')>();
  return {
    ...actual,
    listLearningWords: (id: string, options?: LearningWordListOptions) => {
      const intercepted = listInterceptor.override?.(id, options) ?? null;
      if (intercepted) {
        return intercepted;
      }
      return actual.listLearningWords(id, options);
    },
  };
});

describe('完整词表：筛选、排序、异步竞态、指定词学习、提前复习与跨本重置确认', () => {
  beforeEach(async () => {
    await resetDb();
    dictionaryInitController.reset();
    listInterceptor.override = null;
    vi.useRealTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    listInterceptor.override = null;
    cleanup();
  });

  it('从一级词表查看详情后保留搜索与筛选，浏览其他词本不切换学习词本', async () => {
    const user = userEvent.setup();
    await seedDictionary([{ word: 'apple', translation: '苹果' }, { word: 'zebra', translation: '斑马' }]);
    const first = await createWordbook('学习本');
    await addWordbookWords(first.id, ['word:v1:apple', 'word:v1:zebra']);
    await createWordbook('另一本');
    renderApp('/books');
    const search = await screen.findByLabelText('搜索单词本成员');
    await user.type(search, 'app');
    await user.click(screen.getByRole('button', { name: /^未学习\s+2$/ }));
    await user.click(await screen.findByRole('button', { name: /^apple/ }));
    const detail = within(await screen.findByRole('complementary', { name: '词条详情' }));
    await user.click(await detail.findByRole('button', { name: '返回' }));
    expect((screen.getByLabelText('搜索单词本成员') as HTMLInputElement).value).toBe('app');
    expect(screen.getByRole('button', { name: /^未学习\s+2$/ }).getAttribute('aria-pressed')).toBe('true');
    await user.click(screen.getByRole('button', { name: '切换浏览单词本：学习本' }));
    const selectorDialog = await screen.findByRole('dialog', { name: '选择浏览单词本' });
    await user.click(within(selectorDialog).getByRole('option', { name: /另一本/ }));
    expect(await screen.findByText('仅浏览 · 另一本')).toBeTruthy();
    expect((await getSettings()).activeWordbookId).toBe(first.id);
  });

  it('支持状态筛选、五种排序与升降序，并防护切换筛选时的异步请求竞态', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 8, 9, 0, 0));

    const user = userEvent.setup();
    const version = await seedDictionary([
      { word: 'zebra', translation: 'n. 斑马' },
      { word: 'apple', translation: 'n. 苹果' },
      { word: 'mango', translation: 'n. 芒果' },
    ]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    const book = await createWordbook('排序筛选本');
    await addWordbookWords(book.id, [
      'word:v1:zebra',
      'word:v1:apple',
      'word:v1:mango',
    ]);

    // 学习 zebra（Easy 进入 review），保留 apple/mango 未学习
    const session = await startRecallSession(book.id);
    if (session?.state === 'ready') {
      await rateRecall({
        sessionId: session.session.id,
        operationId: session.current.operationId,
        rating: 'Easy',
        activeDurationMs: 1000,
      });
    }

    renderApp(bookPath(book.id));
    expect(await screen.findByText('zebra')).toBeTruthy();

    // 切换字母升序 -> apple 排在 zebra 前面
    await user.selectOptions(screen.getByLabelText('排序方式'), 'alphabetical');
    await waitFor(() => {
      const words = screen.getAllByText(/^(apple|mango|zebra)$/).map((el) => el.textContent);
      expect(words).toEqual(['apple', 'mango', 'zebra']);
    });

    // 切换降序 -> zebra 排在最前
    await user.click(screen.getByRole('button', { name: /切换排序方向/ }));
    await waitFor(() => {
      const words = screen.getAllByText(/^(apple|mango|zebra)$/).map((el) => el.textContent);
      expect(words).toEqual(['zebra', 'mango', 'apple']);
    });

    // 拦截 learned 筛选使其慢返回，快速切到 unlearned，旧 learned 响应不得污染 unlearned 视图
    let resolveSlowLearned!: (page: LearningWordListPage) => void;
    listInterceptor.override = (_id, options) => {
      if (options?.filter === 'learned') {
        return new Promise<LearningWordListPage>((resolve) => {
          resolveSlowLearned = resolve;
        });
      }
      return null;
    };

    const filterGroup = screen.getByRole('group', { name: '词表状态筛选' });
    await user.click(within(filterGroup).getByRole('button', { name: /^已学习\s+1$/ }));
    await waitFor(() => expect(resolveSlowLearned).toBeTypeOf('function'));

    await user.click(within(filterGroup).getByRole('button', { name: /^未学习\s+2$/ }));
    expect(await screen.findByText('apple')).toBeTruthy();
    expect(screen.queryByText('zebra')).toBeNull();

    // 延迟返回旧的 learned 结果 -> 必须被丢弃
    await act(async () => {
      resolveSlowLearned({
        total: 1,
        items: [
          {
            wordId: 'word:v1:zebra',
            word: 'zebra',
            position: 0,
            translation: 'n. 斑马',
            recallStatus: 'mastered',
            spellingStatus: 'unpracticed',
            firstLearnedAt: Date.now(),
            nextReviewAt: Date.now() + 86_400_000,
            isDue: false,
          },
        ],
      });
    });

    expect(screen.getByText('apple')).toBeTruthy();
    expect(screen.queryByText('zebra')).toBeNull();

    // 不展示阶段 3 拼写训练或拼写重置操作入口
    expect(screen.queryByRole('button', { name: /加入拼写|重置拼写/ })).toBeNull();
  });

  it('支持指定词学习与主动提前复习', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 8, 9, 0, 0));

    const user = userEvent.setup();
    const version = await seedDictionary([
      { word: 'future', translation: 'n. 未来' },
      { word: 'fresh', translation: 'adj. 新鲜的' },
    ]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    const book = await createWordbook('自选复习本');
    await addWordbookWords(book.id, ['word:v1:future', 'word:v1:fresh']);

    // 将 future 评 Easy（未来到期），fresh 保持未学
    const s = await startRecallSession(book.id);
    if (s?.state === 'ready') {
      await rateRecall({
        sessionId: s.session.id,
        operationId: s.current.operationId,
        rating: 'Easy',
        activeDurationMs: 1000,
      });
    }

    // 1. 主动提前复习 future
    const view1 = renderApp(bookPath(book.id));
    expect(await screen.findByText('future')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '选择' }));
    await user.click(screen.getByRole('checkbox', { name: /future/ }));
    await user.click(screen.getByRole('button', { name: '提前复习' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'future' })).toBeTruthy();
    expect(screen.getByText('主动提前复习')).toBeTruthy();
    view1.unmount();

    // 2. 指定词学习 fresh
    renderApp(bookPath(book.id));
    expect(await screen.findByText('fresh')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '选择' }));
    await user.click(screen.getByRole('checkbox', { name: /fresh/ }));
    await user.click(screen.getByRole('button', { name: '学习所选' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'fresh' })).toBeTruthy();
    expect(screen.getByText('指定词学习')).toBeTruthy();
  });

  it('搜索后隐藏词不能被重置，确认展示实际词并只清除其背诵卡', async () => {
    const user = userEvent.setup();
    const wordIds = ['word:v1:abandon', 'word:v1:ability'] as const;
    await seedDictionary([{ word: 'abandon' }, { word: 'ability' }]);
    const book = await createWordbook('查询选择本');
    await addWordbookWords(book.id, wordIds);
    const started = await startRecallSession(book.id);
    if (!started || started.state !== 'ready') throw new Error('expected a ready session');
    await rateRecall({ sessionId: started.session.id, operationId: started.current.operationId, rating: 'Easy' });
    const resumed = await startRecallSession(book.id);
    if (!resumed || resumed.state !== 'ready') throw new Error('expected a second card');
    await rateRecall({ sessionId: resumed.session.id, operationId: resumed.current.operationId, rating: 'Easy' });

    renderApp(bookPath(book.id));
    expect(await screen.findByText('abandon')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '选择' }));
    await user.click(screen.getByRole('checkbox', { name: /abandon/ }));
    const resetButton = screen.getByRole<HTMLButtonElement>('button', { name: '重置背诵' });
    expect(resetButton.disabled).toBe(false);

    await user.type(screen.getByLabelText('搜索单词本成员'), 'ability');
    expect(resetButton.disabled).toBe(true);
    expect(await screen.findByText('共匹配 1 条')).toBeTruthy();
    expect(screen.queryByText('abandon')).toBeNull();
    expect(screen.getByText('已选 0')).toBeTruthy();

    await user.click(screen.getByRole('checkbox', { name: /ability/ }));
    await user.click(resetButton);
    const dialog = within(await screen.findByRole('dialog', { name: '确认重置背诵状态' }));
    expect(dialog.getByText('ability')).toBeTruthy();
    expect(dialog.queryByText('abandon')).toBeNull();
    await user.click(dialog.getByRole('button', { name: '确认重置背诵状态' }));
    await waitFor(async () => expect(await db.recallCards.get(wordIds[1])).toBeUndefined());
    expect(await db.recallCards.get(wordIds[0])).toBeDefined();
    expect(await db.recallReviews.count()).toBe(2);
  });

  it('外部筛选变化关闭旧重置确认，查询失败时保留重试而非旧结果和批量权限', async () => {
    const user = userEvent.setup();
    const wordId = 'word:v1:abandon';
    await seedDictionary([{ word: 'abandon' }]);
    const book = await createWordbook('切换筛选本');
    await addWordbookWords(book.id, [wordId]);
    const started = await startRecallSession(book.id);
    if (!started || started.state !== 'ready') throw new Error('expected a ready session');
    await rateRecall({ sessionId: started.session.id, operationId: started.current.operationId, rating: 'Easy' });

    const router = createMemoryRouter([{ path: '*', element: <App /> }], {
      initialEntries: [bookPath(book.id)],
    });
    render(<RouterProvider router={router} />);
    expect(await screen.findByText('abandon')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '选择' }));
    await user.click(screen.getByRole('checkbox', { name: /abandon/ }));
    await user.click(screen.getByRole('button', { name: '重置背诵' }));
    expect(await screen.findByRole('dialog', { name: '确认重置背诵状态' })).toBeTruthy();

    listInterceptor.override = (_id, options) =>
      options?.filter === 'unlearned' ? Promise.reject(new Error('list read failed')) : null;
    await act(async () => router.navigate(`${bookPath(book.id)}?filter=unlearned`));
    const retry = await screen.findByRole('button', { name: '重试加载词表' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('abandon')).toBeNull();
    expect(screen.getByText('已选 0')).toBeTruthy();
    for (const button of within(screen.getByRole('toolbar', { name: '批量成员操作' }))
      .getAllByRole<HTMLButtonElement>('button')) {
      expect(button.disabled).toBe(true);
    }
    expect(await db.recallCards.get(wordId)).toBeDefined();

    listInterceptor.override = null;
    await user.click(retry);
    expect(await screen.findByText('没有匹配的单词')).toBeTruthy();
  });

  it('分页期间有词到期时重读已显示区间并保留全部结果及到期日期', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const at = new Date(2026, 11, 8, 9);
    vi.setSystemTime(at);
    const user = userEvent.setup();
    const matchWords = Array.from({ length: 52 }, (_, index) => `queue${String(index).padStart(2, '0')}`);
    await seedDictionary(matchWords.map((word) => ({ word })));
    const book = await createWordbook('实时到期本');
    const wordIds = matchWords.map((word) => `word:v1:${word}` as const);
    await addWordbookWords(book.id, wordIds);
    const readyAt = +at + 120_000;
    await db.recallCards.bulkPut(wordIds.map((wordId, index) => ({
      wordId,
      firstLearnedAt: +at - 86_400_000,
      learningCount: 1,
      reviewCount: 1,
      fsrs: {
        state: 'review',
        dueAt: index === 0 ? readyAt : +at - 1_000,
        lastReviewAt: +at - 86_400_000,
        stability: 1,
        difficulty: 4,
        elapsedDays: 1,
        scheduledDays: 1,
        learningSteps: 0,
        reps: 1,
        lapses: 0,
      },
    })));

    renderApp(`${bookPath(book.id)}?filter=due`);
    expect(await screen.findByText('共匹配 51 条')).toBeTruthy();
    expect(screen.queryByText('queue00')).toBeNull();
    vi.setSystemTime(readyAt);

    await user.click(screen.getByRole('button', { name: /加载更多（已显示 50 \/ 51）/ }));
    expect(await screen.findByText('共匹配 52 条')).toBeTruthy();
    expect(screen.getAllByText(/^queue\d{2}$/).map((node) => node.textContent)).toEqual(matchWords);
    const newlyDue = within(screen.getByRole('button', { name: /^queue00/ }));
    expect(newlyDue.getByText('待复习')).toBeTruthy();
    expect(newlyDue.getByText(`下次复习 ${formatShortDate(readyAt)}`)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /加载更多/ })).toBeNull();
  });

  it('跨本背诵状态重置展示受影响词本与待办数，preview-changed 强制刷新预览再确认，且保留历史与拼写记录', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 8, 9, 0, 0));

    const user = userEvent.setup();
    const version = await seedDictionary([
      { word: 'shared', translation: 'adj. 共享的' },
      { word: 'other', translation: 'adj. 其他的' },
    ]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    const bookA = await createWordbook('核心词本');
    const bookB = await createWordbook('真题词本');
    await addWordbookWords(bookA.id, ['word:v1:shared', 'word:v1:other']);
    await addWordbookWords(bookB.id, ['word:v1:shared']);

    // 写入独立的拼写卡验证重置后拼写不受影响
    await db.spellingCards.put({
      wordId: 'word:v1:shared',
      status: 'correct',
      consecutiveFirstTryWithoutHints: 2,
      fsrs: {
        state: 'review',
        dueAt: Date.now() + 86_400_000,
        lastReviewAt: Date.now(),
        stability: 4,
        difficulty: 4,
        elapsedDays: 1,
        scheduledDays: 4,
        learningSteps: 0,
        reps: 2,
        lapses: 0,
      },
    });

    // 学习 shared 评 Again -> 产生历史流水和活跃会话待办
    const started = await startRecallSession(bookA.id);
    if (started?.state === 'ready') {
      await rateRecall({
        sessionId: started.session.id,
        operationId: started.current.operationId,
        rating: 'Again',
        activeDurationMs: 1500,
      });
    }

    renderApp(bookPath(bookA.id));
    expect(await screen.findByText('shared')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '选择' }));
    await user.click(screen.getByRole('checkbox', { name: /shared/ }));
    await user.click(screen.getByRole('button', { name: '重置背诵' }));

    const dialog = await screen.findByRole('dialog', { name: '确认重置背诵状态' });
    expect(within(dialog).getByText('shared')).toBeTruthy();
    expect(within(dialog).getByText(/真题词本/)).toBeTruthy();
    expect(within(dialog).getByText(/1 项未评分待办/)).toBeTruthy();
    expect(within(dialog).getByText(/拼写状态与拼写记录/)).toBeTruthy();

    // 在用户点击确认前，另一个词本也加入该词 -> 触发 preview-changed
    const bookC = await createWordbook('新增共享本');
    await addWordbookWords(bookC.id, ['word:v1:shared']);

    await user.click(within(dialog).getByRole('button', { name: '确认重置背诵状态' }));
    expect(await within(dialog).findByText(/已重新读取最新影响范围/)).toBeTruthy();

    // 再次确认后重置成功
    await user.click(within(dialog).getByRole('button', { name: '确认重置背诵状态' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '确认重置背诵状态' })).toBeNull();
    });

    // 核实背诵卡已清除，但历史流水与拼写卡均保留
    const history = await getWordLearningHistory('word:v1:shared');
    expect(history.recallCard).toBeNull();
    expect(history.recall.total).toBe(1);
    expect(history.spellingCard?.status).toBe('correct');
  });
});
