// @vitest-environment jsdom
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { updateDailyRecallPlan } from '../../services/daily-recall-plan';
import {
  getRecallSession,
  rateRecall,
  startRecallSession,
} from '../../services/recall-sessions';
import { addWordbookWords, createWordbook } from '../../services/wordbooks';
import { renderApp, resetDb, seedDictionary } from './helpers';
import { dictionaryInitController } from './mock-dictionary-init';

vi.mock('../../services/dictionary-init', async () => {
  const mod = await import('./mock-dictionary-init');
  return mod.dictionaryInitMock;
});

describe('首页正式学习卡片、每日计划与零额度到期巩固', () => {
  beforeEach(async () => {
    await resetDb();
    dictionaryInitController.reset();
    vi.useRealTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it('非空单词本展示正式学习卡片、词表入口与双列快捷入口，删除重复导入按钮，且隐藏未实现功能', async () => {
    const version = await seedDictionary([
      { word: 'apple', translation: 'n. 苹果' },
      { word: 'banana', translation: 'n. 香蕉' },
      { word: 'cherry', translation: 'n. 樱桃' },
    ]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    const book = await createWordbook('考研核心');
    await addWordbookWords(book.id, [
      'word:v1:apple',
      'word:v1:banana',
      'word:v1:cherry',
    ]);

    renderApp('/');

    expect(await screen.findByLabelText('切换当前单词本：考研核心')).toBeTruthy();
    expect(await screen.findByText('已学习 0 / 总数 3')).toBeTruthy();
    expect(screen.getByText('0%')).toBeTruthy();
    expect(screen.getByRole('button', { name: '词表' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '开始学习' })).toBeTruthy();
    expect((screen.getByRole('button', { name: '开始学习' }) as HTMLButtonElement).disabled).toBe(false);

    // 正常首页无重复的导入单词按钮，无未实现模块入口
    expect(screen.queryByRole('button', { name: '导入单词' })).toBeNull();
    expect(screen.queryByText(/拼写/)).toBeNull();
    expect(screen.queryByText(/统计/)).toBeNull();
    expect(screen.queryByText(/备份/)).toBeNull();

    // 双列功能入口
    const quick = screen.getByRole('region', { name: '快捷入口' });
    expect(within(quick).getByRole('button', { name: /查单词/ })).toBeTruthy();
    expect(within(quick).getByRole('button', { name: /单词本/ })).toBeTruthy();
    expect(within(quick).getByRole('button', { name: /背单词/ })).toBeTruthy();
    expect(within(quick).getByRole('button', { name: /已学习单词/ })).toBeTruthy();
    expect(within(quick).getByRole('button', { name: /未学习单词/ })).toBeTruthy();
    expect(within(quick).getByRole('button', { name: /设置/ })).toBeTruthy();
  });

  it('空词本保留导入引导且无任务时禁用学习按钮', async () => {
    await createWordbook('空词本');

    renderApp('/');

    expect(await screen.findByText('已学习 0 / 总数 0')).toBeTruthy();
    const cta = screen.getByRole('button', { name: '暂无任务' }) as HTMLButtonElement;
    expect(cta.disabled).toBe(true);
    expect(screen.getByText('当前单词本还没有单词')).toBeTruthy();
    expect(screen.getByRole('button', { name: '导入单词' })).toBeTruthy();
  });

  it('支持独立修改今日新词与今日复习目标，调低目标不清除已完成记录，并处理跨日变更', async () => {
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

    const book = await createWordbook('计划测试本');
    await addWordbookWords(book.id, ['word:v1:alpha', 'word:v1:beta']);

    // 完成 1 个新词评分（Easy 立即离开学习步长）
    const session = await startRecallSession(book.id);
    expect(session?.state).toBe('ready');
    if (session?.state === 'ready') {
      await rateRecall({
        sessionId: session.session.id,
        operationId: session.current.operationId,
        rating: 'Easy',
        activeDurationMs: 1200,
      });
    }

    renderApp('/');

    // 初始计划 20 / 100，已完成 1 个新词
    expect(await screen.findByText('1 / 20')).toBeTruthy();
    expect(screen.getByText('0 / 100')).toBeTruthy();

    // 独立修改今日新词目标为 0（小于已完成 1），已完成记录必须保留
    await user.click(screen.getByRole('button', { name: '修改今日新词计划' }));
    let dialog = await screen.findByRole('dialog', { name: '修改今日新词目标' });
    const newInput = within(dialog).getByLabelText('今日新词目标');
    await user.clear(newInput);
    await user.type(newInput, '0');
    await user.click(within(dialog).getByRole('button', { name: '保存计划' }));

    expect(await screen.findByText('1 / 0')).toBeTruthy();
    expect(screen.getByText('0 / 100')).toBeTruthy();

    // 打开今日复习编辑窗后跨过次日凌晨 4:00 日界线 -> 收到 study-date-changed 提示并刷新
    await user.click(screen.getByRole('button', { name: '修改今日复习计划' }));
    dialog = await screen.findByRole('dialog', { name: '修改今日复习目标' });
    const revInput = within(dialog).getByLabelText('今日复习目标');
    await user.clear(revInput);
    await user.type(revInput, '35');

    vi.setSystemTime(new Date(2026, 11, 9, 5, 0, 0));
    await user.click(within(dialog).getByRole('button', { name: '保存计划' }));

    expect(await within(dialog).findByText(/已进入新的学习日/)).toBeTruthy();
    expect(within(dialog).getByText(/2026-12-09/)).toBeTruthy();

    // 在新学习日重新保存成功
    await user.click(within(dialog).getByRole('button', { name: '保存计划' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '修改今日复习目标' })).toBeNull();
    });
    expect(await screen.findByText('0 / 35')).toBeTruthy();
  });

  it('每日剩余额度为 0 时，若存在已到期巩固任务，仍依据 action 启用开始学习并显示实际可学数', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 8, 10, 0, 0));

    const version = await seedDictionary([
      { word: 'abandon', translation: 'vt. 放弃' },
    ]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    const book = await createWordbook('巩固测试本');
    await addWordbookWords(book.id, ['word:v1:abandon']);
    await updateDailyRecallPlan({ newWordTarget: 1, reviewTarget: 0 });

    // 评 Good -> 进入短期学习步长（10分钟后到期），本轮会话完成，且今日新词额度已满 (1/1)、复习额度为 0 (0/0)
    const session = await startRecallSession(book.id);
    expect(session?.state).toBe('ready');
    if (session?.state === 'ready') {
      await rateRecall({
        sessionId: session.session.id,
        operationId: session.current.operationId,
        rating: 'Good',
        activeDurationMs: 2000,
      });
      const after = await getRecallSession(session.session.id);
      expect(after.state).toBe('completed');
    }

    // 时间推进 15 分钟，短期巩固步长到期
    vi.setSystemTime(new Date(2026, 11, 8, 10, 15, 0));

    renderApp('/');

    expect(await screen.findByText('1 / 1')).toBeTruthy();
    expect(screen.getByText('到期巩固 1')).toBeTruthy();
    expect(screen.getByText(/今日目标已满，仍有已学词到期可继续巩固/)).toBeTruthy();
    const startBtn = screen.getByRole('button', { name: '开始学习' }) as HTMLButtonElement;
    expect(startBtn.disabled).toBe(false);
  });
});
