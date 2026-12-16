// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../db/instance';
import { exportBackup, prepareRestore, restoreBackup, validateBackup } from '../../services/backup';
import * as consolidationSessions from '../../services/consolidation-sessions';
import {
  getDailyRecallPlan,
  updateDailyRecallPlan,
} from '../../services/daily-recall-plan';
import * as dailyRecallPlanService from '../../services/daily-recall-plan';
import { getDataGeneration } from '../../services/data-generation';
import {
  rateRecall,
  startRecallSession,
} from '../../services/recall-sessions';
import { updateSettings } from '../../services/settings';
import * as spellingSessions from '../../services/spelling-sessions';
import {
  addWordbookWords,
  createWordbook,
  setActiveWordbook,
} from '../../services/wordbooks';
import { renderApp, resetDb, seedDictionary } from './helpers';
import { dictionaryInitController } from './mock-dictionary-init';

vi.mock('../../services/dictionary-init', async () => {
  const mod = await import('./mock-dictionary-init');
  return mod.dictionaryInitMock;
});

function setVisibility(value: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value });
  document.dispatchEvent(new Event('visibilitychange'));
}

async function openHomePlanDialog(
  user: ReturnType<typeof userEvent.setup>,
  triggerName: '调整计划' | '修改今日新词计划' | '修改今日复习计划' = '调整计划',
) {
  await waitFor(() => {
    const btn = screen.getByRole('button', { name: triggerName }) as HTMLButtonElement;
    expect(btn.disabled).toBe(false);
  });
  await user.click(screen.getByRole('button', { name: triggerName }));
  const dialog = await screen.findByRole('dialog', { name: '每日计划' });
  const newInput = within(dialog).getByLabelText('今日新词目标') as HTMLInputElement;
  await waitFor(() => expect(newInput.disabled).toBe(false));
  return {
    dialog,
    newInput,
    reviewInput: within(dialog).getByLabelText('今日复习上限') as HTMLInputElement,
    spellingInput: within(dialog).getByLabelText('每日拼写目标') as HTMLInputElement,
  };
}

describe('阶段五第三批：每日计划编辑器重构与首页今日巩固状态完善', () => {
  beforeEach(async () => {
    await resetDb();
    await db.runtimeState.put({ id: 'generation', value: 0 });
    dictionaryInitController.reset();
    vi.useRealTimers();
    setVisibility('visible');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    cleanup();
  });

  it('同屏同时编辑三项目标：背诵合并为一个 patch，拼写单独提交，无修改时零写入', async () => {
    const user = userEvent.setup();
    await seedDictionary([{ word: 'apple', translation: 'n. 苹果' }]);
    const book = await createWordbook('考研核心');
    await addWordbookWords(book.id, ['word:v1:apple']);

    const recallSpy = vi.spyOn(dailyRecallPlanService, 'updateDailyRecallPlan');
    const spellingSpy = vi.spyOn(spellingSessions, 'updateDailySpellingPlan');

    renderApp('/');
    const { dialog, newInput, reviewInput, spellingInput } = await openHomePlanDialog(user);

    // 1. 无修改直接点保存 -> 零写服务调用
    await user.click(within(dialog).getByRole('button', { name: '保存计划' }));
    expect(await within(dialog).findByText('当前目标没有变化，无需保存。')).toBeTruthy();
    expect(recallSpy).not.toHaveBeenCalled();
    expect(spellingSpy).not.toHaveBeenCalled();

    // 2. 同时修改三项 -> 1 次 recall patch + 1 次 spelling 写事务
    await user.clear(newInput);
    await user.type(newInput, '15');
    await user.clear(reviewInput);
    await user.type(reviewInput, '60');
    await user.clear(spellingInput);
    await user.type(spellingInput, '25');
    await user.click(within(dialog).getByRole('button', { name: '保存计划' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: '每日计划' })).toBeNull());
    expect(recallSpy).toHaveBeenCalledTimes(1);
    expect(recallSpy.mock.calls[0]?.[0]).toEqual({ newWordTarget: 15, reviewTarget: 60 });
    expect(spellingSpy).toHaveBeenCalledTimes(1);
    expect(spellingSpy.mock.calls[0]?.[0]).toBe(25);

    const recallAfter = await getDailyRecallPlan();
    const spellingAfter = await spellingSessions.getDailySpellingPlan();
    expect(recallAfter.targets).toEqual({ newWordTarget: 15, reviewTarget: 60 });
    expect(spellingAfter.spellingTarget).toBe(25);
  });

  it('仅修改拼写目标时不调用背诵写服务；目标允许为 0 且拒绝非法输入；调低目标不删除已完成记录', async () => {
    const user = userEvent.setup();
    await seedDictionary([{ word: 'alpha', translation: 'n. 阿尔法' }]);
    const book = await createWordbook('核心词');
    await addWordbookWords(book.id, ['word:v1:alpha']);

    // 先完成 1 个新词背诵
    const session = await startRecallSession(book.id);
    if (session?.state !== 'ready') throw new Error('expected ready session');
    await rateRecall({
      sessionId: session.session.id,
      operationId: session.current.operationId,
      rating: 'Easy',
      activeDurationMs: 1000,
    });

    const recallSpy = vi.spyOn(dailyRecallPlanService, 'updateDailyRecallPlan');
    const spellingSpy = vi.spyOn(spellingSessions, 'updateDailySpellingPlan');

    renderApp('/');
    const { dialog, newInput, spellingInput } = await openHomePlanDialog(user);

    // 非法输入：负数 / 小数 / 空白
    fireEvent.change(newInput, { target: { value: '-3' } });
    fireEvent.change(spellingInput, { target: { value: '1.5' } });
    await user.click(within(dialog).getByRole('button', { name: '保存计划' }));
    expect(within(dialog).getAllByText('请输入大于或等于 0 的整数')).toHaveLength(2);
    expect(recallSpy).not.toHaveBeenCalled();
    expect(spellingSpy).not.toHaveBeenCalled();

    // 放弃草稿并仅修改拼写目标为 12
    await user.click(within(dialog).getByRole('button', { name: '放弃草稿' }));
    await user.clear(spellingInput);
    await user.type(spellingInput, '12');
    await user.click(within(dialog).getByRole('button', { name: '保存计划' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '每日计划' })).toBeNull());
    expect(recallSpy).not.toHaveBeenCalled();
    expect(spellingSpy).toHaveBeenCalledTimes(1);
    expect((await spellingSessions.getDailySpellingPlan()).spellingTarget).toBe(12);

    // 重新打开，将新词目标调低到 0（低于已完成 1），已完成记录必须保留
    const second = await openHomePlanDialog(user);
    await user.clear(second.newInput);
    await user.type(second.newInput, '0');
    await user.click(within(second.dialog).getByRole('button', { name: '保存计划' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '每日计划' })).toBeNull());
    expect(recallSpy).toHaveBeenCalledTimes(1);
    expect(recallSpy.mock.calls[0]?.[0]).toEqual({ newWordTarget: 0 });
    expect(spellingSpy).toHaveBeenCalledTimes(1);

    const plan = await getDailyRecallPlan();
    expect(plan.targets.newWordTarget).toBe(0);
    expect(plan.completed.new).toBe(1);
    expect(await db.recallReviews.count()).toBe(1);
  });

  it('未修改字段不会覆盖其他标签页的更新', async () => {
    const user = userEvent.setup();
    await seedDictionary([{ word: 'apple', translation: 'n. 苹果' }]);
    const book = await createWordbook('跨页计划本');
    await addWordbookWords(book.id, ['word:v1:apple']);

    renderApp('/');
    const { dialog, newInput } = await openHomePlanDialog(user);

    // 模拟其他标签页同时修改了复习上限与拼写目标
    const liveGen = await getDataGeneration();
    const currentSpelling = await spellingSessions.getDailySpellingPlan();
    await updateDailyRecallPlan({ reviewTarget: 77 }, currentSpelling.studyDate, liveGen);
    await spellingSessions.updateDailySpellingPlan(18, currentSpelling.studyDate, liveGen);

    // 当前标签页只改新词目标为 11 并保存
    await user.clear(newInput);
    await user.type(newInput, '11');
    await user.click(within(dialog).getByRole('button', { name: '保存计划' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '每日计划' })).toBeNull());

    const recallAfter = await getDailyRecallPlan();
    const spellingAfter = await spellingSessions.getDailySpellingPlan();
    expect(recallAfter.targets).toEqual({ newWordTarget: 11, reviewTarget: 77 });
    expect(spellingAfter.spellingTarget).toBe(18);
  });

  it('背诵成功但拼写失败时展示部分保存、保留拼写草稿并重读结果，重试只提交拼写不重复覆盖背诵', async () => {
    const user = userEvent.setup();
    await seedDictionary([{ word: 'apple', translation: 'n. 苹果' }]);
    const book = await createWordbook('部分保存本');
    await addWordbookWords(book.id, ['word:v1:apple']);

    const realRecall = dailyRecallPlanService.updateDailyRecallPlan;
    const realSpelling = spellingSessions.updateDailySpellingPlan;
    const recallSpy = vi.spyOn(dailyRecallPlanService, 'updateDailyRecallPlan').mockImplementation(realRecall);
    let failOnce = true;
    const spellingSpy = vi.spyOn(spellingSessions, 'updateDailySpellingPlan').mockImplementation(
      async (target, day, gen) => {
        if (failOnce) {
          failOnce = false;
          throw new Error('模拟拼写写入临时失败');
        }
        return realSpelling(target, day, gen);
      },
    );

    renderApp('/');
    const { dialog, newInput, reviewInput, spellingInput } = await openHomePlanDialog(user);

    await user.clear(newInput);
    await user.type(newInput, '14');
    await user.clear(reviewInput);
    await user.type(reviewInput, '88');
    await user.clear(spellingInput);
    await user.type(spellingInput, '30');

    await user.click(within(dialog).getByRole('button', { name: '保存计划' }));

    // 弹窗保持打开，清晰说明已保存背诵、未保存拼写，且不伪装回滚
    expect(await within(dialog).findByText(/已保存：今日新词目标、今日复习上限/)).toBeTruthy();
    expect(within(dialog).getByText(/未保存：每日拼写目标/)).toBeTruthy();
    expect(within(dialog).getByText(/不会回滚/)).toBeTruthy();
    expect(spellingInput.value).toBe('30');
    expect(within(dialog).getByText('已完成 0 · 当前目标 14')).toBeTruthy();
    expect(within(dialog).getByText('已完成 0 · 当前上限 88')).toBeTruthy();

    // 验证此时背诵已真实持久化，拼写尚未持久化
    expect((await getDailyRecallPlan()).targets).toEqual({ newWordTarget: 14, reviewTarget: 88 });
    expect((await spellingSessions.getDailySpellingPlan()).spellingTarget).toBe(0);

    // 模拟另一个标签页此时把新词目标改为 19，再在本弹窗重试未保存的拼写目标
    await realRecall({ newWordTarget: 19 });
    await user.click(within(dialog).getByRole('button', { name: '重试未保存项' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: '每日计划' })).toBeNull());
    // 背诵写服务没有被第二次调用，也不会把 19 覆盖回 14
    expect(recallSpy).toHaveBeenCalledTimes(1);
    expect(spellingSpy).toHaveBeenCalledTimes(2);
    expect((await getDailyRecallPlan()).targets).toEqual({ newWordTarget: 19, reviewTarget: 88 });
    expect((await spellingSessions.getDailySpellingPlan()).spellingTarget).toBe(30);
  });

  it('第一步背诵失败时中止且不执行拼写事务，保留全部草稿', async () => {
    const user = userEvent.setup();
    await seedDictionary([{ word: 'apple', translation: 'n. 苹果' }]);
    const book = await createWordbook('双失败本');
    await addWordbookWords(book.id, ['word:v1:apple']);

    vi.spyOn(dailyRecallPlanService, 'updateDailyRecallPlan').mockRejectedValueOnce(new Error('模拟背诵事务失败'));
    const spellingSpy = vi.spyOn(spellingSessions, 'updateDailySpellingPlan');

    renderApp('/');
    const { dialog, newInput, spellingInput } = await openHomePlanDialog(user);
    await user.clear(newInput);
    await user.type(newInput, '9');
    await user.clear(spellingInput);
    await user.type(spellingInput, '16');

    await user.click(within(dialog).getByRole('button', { name: '保存计划' }));
    expect(await within(dialog).findByText(/保存失败（未保存：今日新词目标、每日拼写目标）/)).toBeTruthy();
    expect(spellingSpy).not.toHaveBeenCalled();
    expect(newInput.value).toBe('9');
    expect(spellingInput.value).toBe('16');
  });

  it('保存期间修改学习日边界导致跨学习日：绝不自动写入新学习日，刷新后由用户重新确认或放弃', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 8, 5, 30, 0));

    const user = userEvent.setup();
    await seedDictionary([{ word: 'apple', translation: 'n. 苹果' }]);
    const book = await createWordbook('边界跨日本');
    await addWordbookWords(book.id, ['word:v1:apple']);

    renderApp('/');
    const { dialog, newInput } = await openHomePlanDialog(user);
    expect(within(dialog).getByText(/当前学习日：2026-12-08/)).toBeTruthy();

    await user.clear(newInput);
    await user.type(newInput, '13');

    // 在 05:30 将学习日边界从 04:00 (240) 改为 06:00 (360) -> 当前学习日变为 2026-12-07
    await updateSettings({ dayBoundaryMinutes: 360 });
    await user.click(within(dialog).getByRole('button', { name: '保存计划' }));

    expect(await within(dialog).findByText(/已进入新的学习日（2026-12-07）/)).toBeTruthy();
    expect(within(dialog).getByText(/当前学习日：2026-12-07/)).toBeTruthy();
    // 尚未写入新学习日
    expect((await getDailyRecallPlan()).targets.newWordTarget).toBe(20);
    // 用户明确确认后写入
    await user.click(within(dialog).getByRole('button', { name: '保存计划' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '每日计划' })).toBeNull());
    expect((await getDailyRecallPlan()).targets.newWordTarget).toBe(13);
  });

  it('完整恢复后拒绝旧代次写入，不借用新代次继续提交旧草稿', async () => {
    const user = userEvent.setup();
    await seedDictionary([{ word: 'apple', translation: 'n. 苹果' }]);
    const book = await createWordbook('恢复代次本');
    await addWordbookWords(book.id, ['word:v1:apple']);
    const exported = await exportBackup();
    const validated = await validateBackup(exported.text);
    const prep = await prepareRestore(validated);

    renderApp('/');
    const { dialog, newInput } = await openHomePlanDialog(user);
    await user.clear(newInput);
    await user.type(newInput, '42');

    // 模拟外部/无广播完整恢复（持久代次递增，当前标签页未重载）
    const genBefore = await getDataGeneration();
    await db.runtimeState.put({ id: 'generation', value: genBefore + 1 });
    const genAfter = await getDataGeneration();
    expect(genAfter).toBe(genBefore + 1);

    // 尝试保存 -> 必须被拒绝且锁定，不会借用新代次写入 42
    await user.click(within(dialog).getByRole('button', { name: '保存计划' }));
    expect(await within(dialog).findByText(/数据已恢复，旧操作未执行/)).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: '保存计划' }) as HTMLButtonElement).disabled).toBe(true);
    expect((await getDailyRecallPlan()).targets.newWordTarget).toBe(20);

    // 校验旧代次的 prep 也同样被 restoreBackup 拒绝
    const staleRestore = await restoreBackup(prep, true).catch((err: unknown) => err);
    expect(staleRestore).toBeTruthy();
  });

  it('保存期间防重复点击且 Sheet busy 保护阻断 Escape、遮罩点击与关闭按钮', async () => {
    const user = userEvent.setup();
    await seedDictionary([{ word: 'apple', translation: 'n. 苹果' }]);
    const book = await createWordbook('防重与模态保护本');
    await addWordbookWords(book.id, ['word:v1:apple']);

    let releaseWrite!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    const realRecall = dailyRecallPlanService.updateDailyRecallPlan;
    const recallSpy = vi
      .spyOn(dailyRecallPlanService, 'updateDailyRecallPlan')
      .mockImplementation(async (patch, day, gen) => {
        await gate;
        return realRecall(patch, day, gen);
      });

    renderApp('/');
    const { dialog, newInput } = await openHomePlanDialog(user);
    await user.clear(newInput);
    await user.type(newInput, '22');

    const submitBtn = within(dialog).getByRole('button', { name: '保存计划' });
    fireEvent.click(submitBtn);
    fireEvent.click(submitBtn);
    fireEvent.click(submitBtn);

    await waitFor(() => expect(recallSpy).toHaveBeenCalledTimes(1));

    // busy 期间 Escape、遮罩点击、关闭按钮均不能关闭弹窗
    fireEvent.keyDown(document, { key: 'Escape' });
    const closeBtn = within(dialog).getByRole('button', { name: '关闭' }) as HTMLButtonElement;
    expect(closeBtn.disabled).toBe(true);
    fireEvent.click(closeBtn);
    if (dialog.parentElement) fireEvent.click(dialog.parentElement);
    expect(screen.getByRole('dialog', { name: '每日计划' })).toBeTruthy();

    await act(async () => {
      releaseWrite();
    });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '每日计划' })).toBeNull());
    expect(recallSpy).toHaveBeenCalledTimes(1);
    expect((await getDailyRecallPlan()).targets.newWordTarget).toBe(22);
  });

  it('首页新词/复习、拼写页与设置页均使用同一编辑器并聚焦对应字段', async () => {
    const user = userEvent.setup();
    await seedDictionary([{ word: 'apple', translation: 'n. 苹果' }]);
    const book = await createWordbook('三入口本');
    await addWordbookWords(book.id, ['word:v1:apple']);

    // 1. 首页复习入口 -> 聚焦今日复习上限
    const homeView = renderApp('/');
    const fromReview = await openHomePlanDialog(user, '修改今日复习计划');
    await waitFor(() => expect(document.activeElement).toBe(fromReview.reviewInput));
    homeView.unmount();

    // 2. 拼写页入口 -> 聚焦每日拼写目标
    const spellingView = renderApp('/spelling');
    await screen.findByText(/未设每日目标/);
    const editGoalBtn = screen.getByRole('button', { name: '编辑每日拼写目标' });
    await waitFor(() => expect((editGoalBtn as HTMLButtonElement).disabled).toBe(false));
    await user.click(editGoalBtn);
    const spellingDialog = await screen.findByRole('dialog', { name: '每日计划' });
    const spellingInput = within(spellingDialog).getByLabelText('每日拼写目标') as HTMLInputElement;
    await waitFor(() => expect(spellingInput.disabled).toBe(false));
    await waitFor(() => expect(document.activeElement).toBe(spellingInput));
    spellingView.unmount();

    // 3. 设置页入口 -> 聚焦今日新词目标
    renderApp('/settings');
    await user.click(await screen.findByRole('button', { name: /每日计划/ }));
    const settingsDialog = await screen.findByRole('dialog', { name: '每日计划' });
    const settingsNewInput = within(settingsDialog).getByLabelText('今日新词目标') as HTMLInputElement;
    await waitFor(() => expect(settingsNewInput.disabled).toBe(false));
    await waitFor(() => expect(document.activeElement).toBe(settingsNewInput));
  });

  it('首页今日巩固准确展示无候选、有候选、今日未完成轮次与往日未完成断点，且不将候选与历史断点相加', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 8, 10, 0, 0));

    await seedDictionary([
      { word: 'apple', translation: 'n. 苹果' },
      { word: 'banana', translation: 'n. 香蕉' },
    ]);
    const book = await createWordbook('巩固状态本');
    await addWordbookWords(book.id, ['word:v1:apple', 'word:v1:banana']);

    // 1. 无候选、无未完成轮次
    const view1 = renderApp('/');
    expect(await screen.findByText('今天还没有可巩固的单词')).toBeTruthy();
    view1.unmount();

    // 2. 背诵 1 词 -> 有 1 个今日可巩固候选
    const recall = await startRecallSession(book.id);
    if (recall?.state !== 'ready') throw new Error('expected ready session');
    await rateRecall({
      sessionId: recall.session.id,
      operationId: recall.current.operationId,
      rating: 'Easy',
      activeDurationMs: 1000,
    });

    const view2 = renderApp('/');
    expect(await screen.findByText('可巩固 1 词')).toBeTruthy();
    view2.unmount();

    // 3. 创建今日未完成巩固轮次 -> 区分今日候选与未完成轮次
    const candidates = await consolidationSessions.getConsolidationCandidates();
    await consolidationSessions.startConsolidationSession(
      {
        wordbookId: book.id,
        studyDate: candidates.studyDate,
        selection: 'all',
        order: 'wordbook',
      },
      candidates.generation,
    );

    const view3 = renderApp('/');
    expect(await screen.findByText('可巩固 1 词 · 有未完成的巩固轮次')).toBeTruthy();
    view3.unmount();

    // 4. 推进到次日 -> 昨日未完成巩固变为往日断点，今日无新背诵候选，绝不相加为 1 词
    vi.setSystemTime(new Date(2026, 11, 9, 10, 0, 0));
    renderApp('/');
    expect(await screen.findByText('有往日未完成的巩固断点')).toBeTruthy();
    expect(screen.queryByText(/可巩固/)).toBeNull();
  });

  it('巩固读取失败不阻塞主背诵入口，不伪造 0 词，且支持轻量重试恢复', async () => {
    const user = userEvent.setup();
    await seedDictionary([{ word: 'apple', translation: 'n. 苹果' }]);
    const book = await createWordbook('巩固容错本');
    await addWordbookWords(book.id, ['word:v1:apple']);

    const realGetCandidates = consolidationSessions.getConsolidationCandidates;
    let shouldFail = true;
    vi.spyOn(consolidationSessions, 'getConsolidationCandidates').mockImplementation(async (opts) => {
      if (shouldFail) {
        throw new Error('模拟巩固读取失败');
      }
      return realGetCandidates(opts);
    });

    renderApp('/');
    // 主背诵入口立即可用
    const startBtn = await screen.findByRole('button', { name: '开始背词' });
    expect((startBtn as HTMLButtonElement).disabled).toBe(false);
    // 显示状态读取失败与重试按钮，不伪造 0 词
    expect(await screen.findByText('状态读取失败')).toBeTruthy();
    expect(screen.queryByText('今天还没有可巩固的单词')).toBeNull();

    shouldFail = false;
    await user.click(screen.getByRole('button', { name: '重试读取今日巩固状态' }));
    expect(await screen.findByText('今天还没有可巩固的单词')).toBeTruthy();
  });

  it('快速切本 A->B->A 与迟到读取下，屏蔽旧词本巩固结果且不展示旧学习日数据', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 8, 10, 0, 0));

    await seedDictionary([
      { word: 'apple', translation: 'n. 苹果' },
      { word: 'banana', translation: 'n. 香蕉' },
    ]);
    const bookA = await createWordbook('词本 A');
    const bookB = await createWordbook('词本 B');
    await addWordbookWords(bookA.id, ['word:v1:apple']);
    await addWordbookWords(bookB.id, ['word:v1:banana']);

    // 只在词本 A 背诵 1 词
    const recall = await startRecallSession(bookA.id);
    if (recall?.state !== 'ready') throw new Error('expected ready session');
    await rateRecall({
      sessionId: recall.session.id,
      operationId: recall.current.operationId,
      rating: 'Easy',
      activeDurationMs: 1000,
    });

    const realGetCandidates = consolidationSessions.getConsolidationCandidates;
    let releaseStaleA!: () => void;
    const staleGate = new Promise<void>((resolve) => {
      releaseStaleA = resolve;
    });
    let interceptFirstA = true;
    vi.spyOn(consolidationSessions, 'getConsolidationCandidates').mockImplementation(async (opts) => {
      const result = await realGetCandidates(opts);
      if (interceptFirstA && result.wordbookId === bookA.id) {
        interceptFirstA = false;
        await staleGate;
      }
      return result;
    });

    renderApp('/');
    expect(await screen.findByLabelText('切换当前单词本：词本 A')).toBeTruthy();

    // 在词本 A 的巩固请求尚未返回时切换到词本 B
    fireEvent.click(screen.getByLabelText('切换当前单词本：词本 A'));
    fireEvent.click(await screen.findByRole('option', { name: '词本 B' }));
    expect(await screen.findByLabelText('切换当前单词本：词本 B')).toBeTruthy();
    expect(await screen.findByText('今天还没有可巩固的单词')).toBeTruthy();

    // 放行词本 A 的迟到响应 -> 必须被丢弃，不能覆盖词本 B 的状态
    await act(async () => {
      releaseStaleA();
    });
    expect(screen.getByText('今天还没有可巩固的单词')).toBeTruthy();
    expect(screen.queryByText('可巩固 1 词')).toBeNull();

    // 切回词本 A -> 展示词本 A 的可巩固 1 词
    await setActiveWordbook(bookA.id);
    act(() => setVisibility('visible'));
    expect(await screen.findByLabelText('切换当前单词本：词本 A')).toBeTruthy();
    expect(await screen.findByText('可巩固 1 词')).toBeTruthy();

    // 跨学习日后回到前台 -> 刷新为新学习日状态（无候选），绝不残留昨日数据
    vi.setSystemTime(new Date(2026, 11, 9, 10, 0, 0));
    act(() => setVisibility('visible'));
    expect(await screen.findByText('今天还没有可巩固的单词')).toBeTruthy();
  });
});
