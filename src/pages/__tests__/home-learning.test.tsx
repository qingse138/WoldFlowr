// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { updateSettings } from '../../services/settings';
import { db } from '../../db/instance';
import { getDailyRecallPlan, updateDailyRecallPlan } from '../../services/daily-recall-plan';
import type { HomeLearningData } from '../../services/home-learning';
import {
  getRecallSession,
  rateRecall,
  startRecallSession,
  startSelectedRecallSession,
} from '../../services/recall-sessions';
import { getWordLearningHistory } from '../../services/word-learning-history';
import { addWordbookWords, createWordbook, setActiveWordbook } from '../../services/wordbooks';
import { renderApp, resetDb, seedDictionary } from './helpers';
import { dictionaryInitController } from './mock-dictionary-init';

vi.mock('../../services/dictionary-init', async () => {
  const mod = await import('./mock-dictionary-init');
  return mod.dictionaryInitMock;
});

const homeReads = vi.hoisted(() => ({
  count: 0,
  afterRead: null as ((data: HomeLearningData) => void | Promise<void>) | null,
}));

vi.mock('../../services/home-learning', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/home-learning')>();
  return {
    ...actual,
    getHomeLearningData: async () => {
      homeReads.count += 1;
      const data = await actual.getHomeLearningData();
      await homeReads.afterRead?.(data);
      return data;
    },
  };
});

function setVisibility(value: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value });
  document.dispatchEvent(new Event('visibilitychange'));
}

const isDisabled = (button: HTMLElement) => (button as HTMLButtonElement).disabled;

describe('首页正式学习卡片、每日计划与零额度到期巩固', () => {
  beforeEach(async () => {
    await resetDb();
    dictionaryInitController.reset();
    vi.useRealTimers();
    setVisibility('visible');
    homeReads.count = 0;
    homeReads.afterRead = null;
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it('非空单词本展示正式学习卡片、词表入口与四项主导航，删除重复导入按钮，且隐藏未实现功能', async () => {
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
    expect(screen.getByRole('button', { name: '开始背词' })).toBeTruthy();
    expect((screen.getByRole('button', { name: '开始背词' }) as HTMLButtonElement).disabled).toBe(false);

    // 正常首页无重复的导入单词按钮。
    expect(screen.queryByRole('button', { name: '导入单词' })).toBeNull();
    expect(screen.getByRole('link', { name: '统计' })).toBeTruthy();
    expect(screen.getByRole('link', { name: '前往设置备份' }).getAttribute('href')).toBe('/settings?panel=backup');

    const quick = screen.getByRole('navigation', { name: '主导航' });
    expect(within(quick).queryByRole('link', { name: /备份/ })).toBeNull();
    expect(screen.getByRole('button', { name: /查单词/ })).toBeTruthy();
    expect(within(quick).getByRole('link', { name: '单词本' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^今日巩固/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: '设置' })).toBeTruthy();
    expect(within(quick).getByRole('link', { name: '拼写' })).toBeTruthy();
    expect(screen.queryByText(/离线词典可用/)).toBeNull();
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

    await waitFor(() => expect(isDisabled(screen.getByRole('button', { name: '调整计划' }))).toBe(false));
    await user.click(await screen.findByRole('button', { name: '调整计划' }));
    // 初始计划 20 / 100，已完成 1 个新词
    let dialog = await screen.findByRole('dialog', { name: '每日计划' });
    expect(await within(dialog).findByText('已完成 1 · 当前目标 20')).toBeTruthy();
    expect(within(dialog).getByText('已完成 0 · 当前上限 100')).toBeTruthy();

    // 独立修改今日新词目标为 0（小于已完成 1），已完成记录必须保留
    const newInput = within(dialog).getByLabelText('今日新词目标');
    await waitFor(() => expect((newInput as HTMLInputElement).disabled).toBe(false));
    await user.clear(newInput);
    await user.type(newInput, '0');
    await user.click(within(dialog).getByRole('button', { name: '保存计划' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await waitFor(() => expect(isDisabled(screen.getByRole('button', { name: '调整计划' }))).toBe(false));
    await user.click(await screen.findByRole('button', { name: '修改今日复习计划' }));
    dialog = await screen.findByRole('dialog', { name: '每日计划' });
    expect(await within(dialog).findByText('已完成 1 · 当前目标 0')).toBeTruthy();
    expect(within(dialog).getByText('已完成 0 · 当前上限 100')).toBeTruthy();

    // 打开今日复习编辑窗后跨过次日凌晨 4:00 日界线 -> 收到 study-date-changed 提示并刷新
    const revInput = within(dialog).getByLabelText('今日复习上限');
    await waitFor(() => expect((revInput as HTMLInputElement).disabled).toBe(false));
    await user.clear(revInput);
    await user.type(revInput, '35');

    vi.setSystemTime(new Date(2026, 11, 9, 5, 0, 0));
    await user.click(within(dialog).getByRole('button', { name: '保存计划' }));

    expect(await within(dialog).findByText(/已进入新的学习日/)).toBeTruthy();
    expect(within(dialog).getByText(/当前学习日：2026-12-09/)).toBeTruthy();

    // 在新学习日重新保存成功
    await user.click(within(dialog).getByRole('button', { name: '保存计划' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '每日计划' })).toBeNull();
    });
    await waitFor(() => expect(isDisabled(screen.getByRole('button', { name: '调整计划' }))).toBe(false));
    await user.click(await screen.findByRole('button', { name: '调整计划' }));
    dialog = await screen.findByRole('dialog', { name: '每日计划' });
    expect(await within(dialog).findByText('已完成 0 · 当前上限 35')).toBeTruthy();
  });

  it('每日剩余额度为 0 时，若存在已到期巩固任务，仍依据 action 启用开始背词并显示实际可学数', async () => {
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

    expect(await screen.findByText(/已到期 1 词 · 今天稍后预计到期 0 词/)).toBeTruthy();
    expect((await getDailyRecallPlan()).completed.new).toBe(1);
    expect(screen.getByText('到期巩固 1')).toBeTruthy();
    expect(screen.getByText(/今日目标已满，仍有已学词到期可继续巩固/)).toBeTruthy();
    const startBtn = screen.getByRole('button', { name: '开始背词' }) as HTMLButtonElement;
    expect(startBtn.disabled).toBe(false);
  });

  it('跨本到期预测只统计仍有成员关系的背诵词，同一单词在多个词本只算一次', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 8, 10, 0));
    await seedDictionary([{ word: 'abandon' }, { word: 'book' }]);
    const source = await createWordbook('学习词本');
    await addWordbookWords(source.id, ['word:v1:abandon']);
    const session = await startRecallSession(source.id);
    if (session?.state !== 'ready') throw new Error('expected ready session');
    await rateRecall({ sessionId: session.session.id, operationId: session.current.operationId, rating: 'Good' });
    const shared = await createWordbook('同词');
    await addWordbookWords(shared.id, ['word:v1:abandon']);
    const current = await createWordbook('另一词本');
    await addWordbookWords(current.id, ['word:v1:book']);
    await setActiveWordbook(current.id);
    renderApp('/');
    expect(await screen.findByText('本词本 · 已到期 0 词 · 今天稍后预计到期 0 词')).toBeTruthy();
    await updateSettings({ reviewAcrossWordbooks: true });
    act(() => setVisibility('visible'));
    expect(await screen.findByText('跨本复习 · 已到期 0 词 · 今天稍后预计到期 1 词')).toBeTruthy();
    vi.setSystemTime(new Date(2026, 11, 8, 10, 15));
    act(() => setVisibility('visible'));
    expect(await screen.findByText('跨本复习 · 已到期 1 词 · 今天稍后预计到期 0 词')).toBeTruthy();
    expect(screen.getByText('到期巩固 1')).toBeTruthy();
    expect(screen.getByRole('button', { name: '修改今日新词计划' }).querySelector('strong')?.textContent).toBe('1');
  });

  it('前台每 30 秒刷新到期任务，后台不轮询，回到前台立即切换学习日并保留草稿确认', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(new Date(2026, 11, 8, 3, 40));
    await seedDictionary([{ word: 'abandon' }]);
    const book = await createWordbook('巩固与跨日');
    await addWordbookWords(book.id, ['word:v1:abandon']);
    await updateDailyRecallPlan({ newWordTarget: 1, reviewTarget: 0 });
    const session = await startRecallSession(book.id);
    if (session?.state !== 'ready') throw new Error('expected ready session');
    await rateRecall({ sessionId: session.session.id, operationId: session.current.operationId, rating: 'Good' });

    renderApp('/');
    const noTasks = await screen.findByRole('button', { name: '暂无任务' });
    expect(isDisabled(noTasks)).toBe(true);
    expect(await screen.findByText(/已到期 0 词 · 今天稍后预计到期 1 词/)).toBeTruthy();
    expect((await getDailyRecallPlan()).completed.new).toBe(1);

    vi.setSystemTime(new Date(2026, 11, 8, 3, 55));
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(await screen.findByText('到期巩固 1')).toBeTruthy();
    expect(isDisabled(screen.getByRole('button', { name: '开始背词' }))).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: '修改今日新词计划' }));
    const dialog = within(screen.getByRole('dialog', { name: '每日计划' }));
    const input = dialog.getByLabelText('今日新词目标');
    await waitFor(() => expect((input as HTMLInputElement).disabled).toBe(false));
    fireEvent.change(input, { target: { value: '7' } });
    act(() => setVisibility('hidden'));
    const readsBeforeHidden = homeReads.count;
    vi.setSystemTime(new Date(2026, 11, 8, 4, 1));
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(homeReads.count).toBe(readsBeforeHidden);
    act(() => setVisibility('visible'));
    await dialog.findByText(/当前学习日：2026-12-08/);
    expect(dialog.getByText(/编辑时的学习日为 2026-12-07/)).toBeTruthy();
    expect((input as HTMLInputElement).value).toBe('7');
    fireEvent.click(dialog.getByRole('button', { name: '保存计划' }));
    expect((await getDailyRecallPlan()).targets.newWordTarget).toBe(20);
    expect(dialog.getByText(/已进入新的学习日（2026-12-08）/)).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: '保存计划' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '每日计划' })).toBeNull());
    await screen.findByText('已学习 1 / 总数 1');
    expect((await getDailyRecallPlan()).completed.new).toBe(0);
    expect((await getDailyRecallPlan()).targets.newWordTarget).toBe(7);
  });

  it('切本期间停用旧快照，合并同一查询并丢弃迟到的旧本结果，也同步其他标签页切本', async () => {
    await seedDictionary([{ word: 'apple' }]);
    const a = await createWordbook('词本 A');
    const b = await createWordbook('词本 B');
    await addWordbookWords(a.id, ['word:v1:apple']);
    const session = await startRecallSession(a.id);
    if (session?.state !== 'ready') throw new Error('expected ready session');

    renderApp('/');
    expect(await screen.findByRole('button', { name: '继续背词' })).toBeTruthy();

    let returnA!: () => void;
    let returnB!: () => void;
    const oldRead = new Promise<void>((resolve) => { returnA = resolve; });
    const newRead = new Promise<void>((resolve) => { returnB = resolve; });
    const lateBooks: Array<string | undefined> = [];
    homeReads.afterRead = (data) => {
      const id = data.wordbook?.id;
      lateBooks.push(id);
      return id === a.id ? oldRead : newRead;
    };
    act(() => {
      setVisibility('visible');
      window.dispatchEvent(new Event('pageshow'));
      setVisibility('visible');
    });
    await waitFor(() => expect(lateBooks).toEqual([a.id]));
    expect(screen.queryByRole('button', { name: '继续背词' })).toBeNull();
    expect(isDisabled(screen.getByRole('button', { name: '正在读取任务…' }))).toBe(true);

    fireEvent.click(screen.getByLabelText('切换当前单词本：词本 A'));
    fireEvent.click(await screen.findByRole('option', { name: '词本 B' }));
    await screen.findByLabelText('切换当前单词本：词本 B');
    await waitFor(() => expect(lateBooks).toEqual([a.id, b.id]));
    expect(screen.queryByText('已学习 0 / 总数 1')).toBeNull();
    expect(isDisabled(screen.getByRole('button', { name: '词表' }))).toBe(true);
    expect(screen.queryByRole('button', { name: '继续背词' })).toBeNull();

    await act(async () => { returnA(); });
    expect(screen.queryByText('已学习 0 / 总数 1')).toBeNull();
    await act(async () => { returnB(); });
    expect(await screen.findByText('已学习 0 / 总数 0')).toBeTruthy();

    homeReads.afterRead = null;
    await setActiveWordbook(a.id);
    act(() => setVisibility('visible'));
    expect(await screen.findByLabelText('切换当前单词本：词本 A')).toBeTruthy();
    expect(await screen.findByText('已学习 0 / 总数 1')).toBeTruthy();
    expect(isDisabled(screen.getByRole('button', { name: '继续背词' }))).toBe(false);
  });

  it('回到前台使挂起的 A 快照失效，合并可见事件并在重新读取 B 前保持学习入口禁用', async () => {
    await seedDictionary([{ word: 'alpha' }, { word: 'beta' }]);
    const a = await createWordbook('隔离 A');
    const b = await createWordbook('隔离 B');
    await addWordbookWords(a.id, ['word:v1:alpha']);
    await addWordbookWords(b.id, ['word:v1:beta']);
    renderApp('/');
    expect(isDisabled(await screen.findByRole('button', { name: '开始背词' }))).toBe(false);

    let releaseA!: () => void;
    let releaseB!: () => void;
    const holdA = new Promise<void>((resolve) => { releaseA = resolve; });
    const holdB = new Promise<void>((resolve) => { releaseB = resolve; });
    const results: Array<string | undefined> = [];
    homeReads.afterRead = (data) => {
      const id = data.wordbook?.id;
      results.push(id);
      return id === a.id ? holdA : holdB;
    };
    act(() => window.dispatchEvent(new Event('pageshow')));
    await waitFor(() => expect(results).toEqual([a.id]));
    act(() => setVisibility('hidden'));
    await setActiveWordbook(b.id);
    act(() => {
      setVisibility('visible');
      window.dispatchEvent(new Event('pageshow'));
    });
    expect(results).toEqual([a.id]);
    expect(screen.queryByRole('button', { name: '开始背词' })).toBeNull();

    await act(async () => { releaseA(); });
    await waitFor(() => expect(results).toEqual([a.id, b.id]));
    expect(screen.queryByRole('button', { name: '开始背词' })).toBeNull();
    expect(isDisabled(screen.getByRole('button', { name: '正在读取任务…' }))).toBe(true);

    await act(async () => { releaseB(); });
    await screen.findByLabelText('切换当前单词本：隔离 B');
    fireEvent.click(await screen.findByRole('button', { name: '开始背词' }));
    await screen.findByRole('heading', { name: 'beta' });
    expect((await db.learningSessions.toArray()).map((session) => session.wordbookId)).toEqual([b.id]);
  });

  it.each(['鼠标', '键盘'])('外部切本发生在点击「%s」前时，拒绝旧启动并刷新首页', async (entry) => {
    await seedDictionary([{ word: 'alpha' }, { word: 'beta' }]);
    const a = await createWordbook('启动 A');
    const b = await createWordbook('启动 B');
    await addWordbookWords(a.id, ['word:v1:alpha']);
    await addWordbookWords(b.id, ['word:v1:beta']);
    renderApp('/');
    await screen.findByRole('button', { name: '开始背词' });
    const button = screen.getByRole('button', { name: '开始背词' });
    expect(isDisabled(button)).toBe(false);

    await setActiveWordbook(b.id);
    expect(screen.getByLabelText('切换当前单词本：启动 A')).toBeTruthy();
    if (entry === '键盘') { button.focus(); await userEvent.setup().keyboard('{Enter}'); }
    else fireEvent.click(button);
    await screen.findByText(/当前学习的单词本已切换/);
    expect(await db.learningSessions.count()).toBe(0);
    await screen.findByLabelText('切换当前单词本：启动 B');
    fireEvent.click(await screen.findByRole('button', { name: '开始背词' }));
    await screen.findByRole('heading', { name: 'beta' });
    expect((await db.learningSessions.toArray()).map((session) => session.wordbookId)).toEqual([b.id]);
  });

  it('普通续学遇到外部切本时保留原断点，首页读取失败期间禁止操作', async () => {
    await seedDictionary([{ word: 'alpha' }, { word: 'beta' }]);
    const a = await createWordbook('续学 A');
    const b = await createWordbook('续学 B');
    await addWordbookWords(a.id, ['word:v1:alpha']);
    await addWordbookWords(b.id, ['word:v1:beta']);
    const saved = await startRecallSession(a.id);
    if (!saved) throw new Error('expected saved session');
    renderApp('/');
    const resume = await screen.findByRole('button', { name: '继续背词' });

    await setActiveWordbook(b.id);
    homeReads.afterRead = () => { throw new Error('homepage read failed'); };
    fireEvent.click(resume);
    await screen.findByText(/当前学习的单词本已切换/);
    await screen.findByRole('button', { name: '重新读取' });
    expect(screen.queryByRole('button', { name: '继续背词' })).toBeNull();
    expect(isDisabled(screen.getByRole('button', { name: '暂无任务' }))).toBe(true);
    expect(isDisabled(screen.getByRole('button', { name: '修改今日新词计划' }))).toBe(true);

    homeReads.afterRead = null;
    await setActiveWordbook(a.id);
    fireEvent.click(screen.getByRole('button', { name: '重新读取' }));
    fireEvent.click(await screen.findByRole('button', { name: '继续背词' }));
    await screen.findByRole('heading', { name: 'alpha' });
    expect((await db.learningSessions.toArray()).map((session) => session.id)).toEqual([saved.session.id]);
  });

  it.each(['指定词学习', '提前复习'])('首页继续%s时使用原会话 ID 并可给原断点的下一词评分', async (source) => {
    const version = await seedDictionary([{ word: 'apple' }, { word: 'banana' }]);
    dictionaryInitController.reset({ availability: { status: 'available', activeVersion: version } });
    const book = await createWordbook('自选学习原词本');
    const words = ['word:v1:apple', 'word:v1:banana'] as const;
    await addWordbookWords(book.id, words);
    if (source === '提前复习') {
      const seed = await startSelectedRecallSession(book.id, words);
      if (seed?.state !== 'ready') throw new Error('expected ready session');
      await rateRecall({ sessionId: seed.session.id, operationId: seed.current.operationId, rating: 'Easy' });
      const next = await getRecallSession(seed.session.id);
      if (next.state !== 'ready') throw new Error('expected second word');
      await rateRecall({ sessionId: seed.session.id, operationId: next.current.operationId, rating: 'Easy' });
    }
    const session = source === '指定词学习'
      ? await startSelectedRecallSession(book.id, words)
      : await startRecallSession(book.id, words);
    if (session?.state !== 'ready') throw new Error('expected ready session');
    await rateRecall({ sessionId: session.session.id, operationId: session.current.operationId, rating: 'Easy' });
    if (source === '提前复习') {
      const other = await createWordbook('当前词本');
      await setActiveWordbook(other.id);
    }

    renderApp('/');
    const resume = await screen.findByRole('button', { name: `继续${source} · 自选学习原词本` });
    fireEvent.click(resume);
    if (source === '提前复习') {
      fireEvent.click(await screen.findByRole('button', { name: '切回原单词本并继续' }));
    }
    expect(await screen.findByRole('heading', { name: 'banana' })).toBeTruthy();
    expect(screen.getByText('已答 1 / 2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '显示释义' }));
    fireEvent.click(await screen.findByRole('button', { name: /^熟练/ }));
    await screen.findByRole('heading', { name: '本轮学习完成' });
    const history = await getWordLearningHistory(words[1]);
    expect(history.recall.items.some((item) => item.sessionId === session.session.id)).toBe(true);
  });
});
