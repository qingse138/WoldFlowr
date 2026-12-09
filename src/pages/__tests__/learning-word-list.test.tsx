// @vitest-environment jsdom
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bookPath } from '../../components/format';
import { db } from '../../db/instance';
import {
  type LearningWordListOptions,
  type LearningWordListPage,
} from '../../services/learning-word-list';
import {
  rateRecall,
  startRecallSession,
} from '../../services/recall-sessions';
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
    await user.click(within(filterGroup).getByRole('button', { name: '已学习' }));
    await waitFor(() => expect(resolveSlowLearned).toBeTypeOf('function'));

    await user.click(within(filterGroup).getByRole('button', { name: '未学习' }));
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
