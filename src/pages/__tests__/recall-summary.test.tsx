// @vitest-environment jsdom
import { cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { studySummaryPath } from '../../components/format';
import { updateDailyRecallPlan } from '../../services/daily-recall-plan';
import {
  rateRecall,
  startRecallSession,
} from '../../services/recall-sessions';
import { addWordbookWords, createWordbook, deleteWordbook } from '../../services/wordbooks';
import { renderApp, resetDb, seedDictionary } from './helpers';
import { dictionaryInitController } from './mock-dictionary-init';

vi.mock('../../services/dictionary-init', async () => {
  const mod = await import('./mock-dictionary-init');
  return mod.dictionaryInitMock;
});

describe('学习总结页面：新学/复习计数、评分分布、用时与本轮/全天计划区分', () => {
  beforeEach(async () => {
    await resetDb();
    dictionaryInitController.reset();
    vi.useRealTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it('完成一轮背诵自动跳转总结页，正确展示新学、复习、评分分布、实际用时与剩余计划', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 8, 9, 0, 0));

    const user = userEvent.setup();
    const version = await seedDictionary([
      { word: 'apple', translation: 'n. 苹果' },
      { word: 'banana', translation: 'n. 香蕉' },
    ]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    const book = await createWordbook('总结测试本');
    await addWordbookWords(book.id, ['word:v1:apple', 'word:v1:banana']);

    renderApp('/study');

    // 第一词停留 4 秒后评 Good
    expect(await screen.findByRole('heading', { level: 1, name: 'apple' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '显示释义' }));
    const good = await screen.findByRole('button', { name: /^认识/ });
    // Wait for the card and its timer effect before advancing the test clock.
    vi.setSystemTime(new Date(2026, 11, 8, 9, 0, 4));
    await user.click(good);

    // 第二词停留 6 秒后评 Easy -> 自动进入总结页
    expect(await screen.findByRole('heading', { level: 1, name: 'banana' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '显示释义' }));
    const easy = await screen.findByRole('button', { name: /^熟练/ });
    vi.setSystemTime(new Date(2026, 11, 8, 9, 0, 10));
    await user.click(easy);

    expect(await screen.findByRole('heading', { name: '本轮学习完成' })).toBeTruthy();
    expect(screen.getByText('10秒')).toBeTruthy();

    const ratingsRegion = screen.getByRole('region', { name: '评分分布' });
    expect(within(ratingsRegion).getByText('共 2 次评分')).toBeTruthy();
    expect(within(ratingsRegion).getByText('认识 (Good)')).toBeTruthy();
    expect(within(ratingsRegion).getByText('熟练 (Easy)')).toBeTruthy();

    // 区分本轮完成与当天计划仍有剩余
    const planRegion = screen.getByRole('region', { name: '未完成任务与今日计划' });
    expect(within(planRegion).getByText(/已完成 2 \/ 目标 20（剩余计划 18）/)).toBeTruthy();
    expect(screen.getByText(/本轮会话队列已完成，但当天学习计划仍有剩余额度/)).toBeTruthy();

    // 返回首页
    await user.click(screen.getByRole('button', { name: '返回首页' }));
    expect(await screen.findByText('已学习 2 / 总数 2')).toBeTruthy();
  });

  it('全天目标达成时明确提示后续步长仍会到期，且未完成会话提供继续学习按钮', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 8, 9, 0, 0));

    const user = userEvent.setup();
    const version = await seedDictionary([
      { word: 'alpha', translation: 'n. 阿尔法' },
      { word: 'beta', translation: 'n. 贝塔' },
    ]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    const book = await createWordbook('总结区分本');
    await addWordbookWords(book.id, ['word:v1:alpha', 'word:v1:beta']);
    await updateDailyRecallPlan({ newWordTarget: 2, reviewTarget: 0 });

    const started = await startRecallSession(book.id);
    if (started?.state !== 'ready') throw new Error('expected ready');

    // 只答第一词 -> 会话未完成，直接访问总结页应展示未完成待办与「继续学习」
    await rateRecall({
      sessionId: started.session.id,
      operationId: started.current.operationId,
      rating: 'Good',
      activeDurationMs: 5000,
    });

    const view1 = renderApp(studySummaryPath(started.session.id));
    expect(await screen.findByRole('heading', { name: '学习会话小结' })).toBeTruthy();
    expect(screen.getAllByText(/新词 1 · 复习 0/).length).toBeGreaterThanOrEqual(1);

    await user.click(screen.getByRole('button', { name: '继续学习' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'beta' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '显示释义' }));
    await user.click(screen.getByRole('button', { name: /^认识/ }));

    // 完成后全天目标 2/2 达成，仍提醒学习步长并非永久完成
    expect(await screen.findByRole('heading', { name: '本轮学习完成' })).toBeTruthy();
    expect(screen.getByText(/今日新词与复习计划目标均已达成.*并非永久完成/)).toBeTruthy();
    view1.unmount();
  });

  it('起始本被删除时保留已作答的摘要，只提供返回首页入口', async () => {
    const version = await seedDictionary([
      { word: 'apple' },
      { word: 'banana' },
      { word: 'grape' },
    ]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });
    const book = await createWordbook('已删除的单词本');
    const other = await createWordbook('仍有可学词的单词本');
    await addWordbookWords(book.id, ['word:v1:apple', 'word:v1:banana']);
    await addWordbookWords(other.id, ['word:v1:grape']);
    const started = await startRecallSession(book.id);
    if (started?.state !== 'ready') throw new Error('expected ready');
    await rateRecall({
      sessionId: started.session.id,
      operationId: started.current.operationId,
      rating: 'Easy',
      activeDurationMs: 5000,
    });
    await deleteWordbook(book.id);

    renderApp(studySummaryPath(started.session.id));
    expect(await screen.findByRole('heading', { name: '学习会话小结' })).toBeTruthy();
    expect(screen.getByText(/起始单词本已删除，本轮会话无法恢复/)).toBeTruthy();
    expect(screen.getByText('5秒')).toBeTruthy();
    expect(screen.getByText('共 1 次评分')).toBeTruthy();
    expect(screen.getByRole('button', { name: '返回首页' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /继续学习|学习当前任务/ })).toBeNull();
  });
});
