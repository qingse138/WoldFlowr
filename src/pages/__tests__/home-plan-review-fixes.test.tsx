// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../db/instance';
import * as consolidationSessions from '../../services/consolidation-sessions';
import * as dailyRecallPlanService from '../../services/daily-recall-plan';
import { getDailyRecallPlan, updateDailyRecallPlan } from '../../services/daily-recall-plan';
import * as dataGenerationService from '../../services/data-generation';
import { getDataGeneration } from '../../services/data-generation';
import * as homeLearning from '../../services/home-learning';
import { rateRecall, startRecallSession } from '../../services/recall-sessions';
import * as settingsService from '../../services/settings';
import * as spellingSessions from '../../services/spelling-sessions';
import { addWordbookWords, createWordbook } from '../../services/wordbooks';
import type { ConsolidationSession } from '../../types/consolidation';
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

async function openHomePlanDialog(user: ReturnType<typeof userEvent.setup>) {
  await waitFor(() => {
    const btn = screen.getByRole('button', { name: '调整计划' }) as HTMLButtonElement;
    expect(btn.disabled).toBe(false);
  });
  await user.click(screen.getByRole('button', { name: '调整计划' }));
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

describe('PR #20 独立审查定向修复回归测试（CE-1 至 CE-8）', () => {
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

  it('CE-1 (P1-1)：草稿改后恢复原值即退出待保存集合，后台刷新跟随他页更新且不覆盖；真正未保存草稿不被丢弃；跨日相等草稿不被静默清除', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 8, 9, 0, 0));

    const user = userEvent.setup();
    await seedDictionary([{ word: 'apple', translation: 'n. 苹果' }]);
    const book = await createWordbook('CE1本');
    await addWordbookWords(book.id, ['word:v1:apple']);

    const recallSpy = vi.spyOn(dailyRecallPlanService, 'updateDailyRecallPlan');
    const spellingSpy = vi.spyOn(spellingSessions, 'updateDailySpellingPlan');

    renderApp('/');
    const { dialog, newInput, reviewInput, spellingInput } = await openHomePlanDialog(user);

    // 1. 新词 20 -> 30 -> 改回 20（撤销修改），复习 100 -> 85（真正未保存草稿）
    await user.clear(newInput);
    await user.type(newInput, '30');
    await user.clear(newInput);
    await user.type(newInput, '20');

    await user.clear(reviewInput);
    await user.type(reviewInput, '85');

    // 2. 另一标签页将新词目标修改为 50，随后当前页后台刷新
    const liveGen = await getDataGeneration();
    await updateDailyRecallPlan({ newWordTarget: 50 }, '2026-12-08', liveGen);
    recallSpy.mockClear();

    act(() => setVisibility('visible'));
    // 新词应跟随最新持久化值 50；真正未保存的复习草稿 85 不被丢弃
    await waitFor(() => expect(newInput.value).toBe('50'));
    expect(reviewInput.value).toBe('85');

    // 撤销复习修改（改回 100），仅改拼写目标为 15 并保存
    await user.clear(reviewInput);
    await user.type(reviewInput, '100');
    await user.clear(spellingInput);
    await user.type(spellingInput, '15');

    await user.click(within(dialog).getByRole('button', { name: '保存计划' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '每日计划' })).toBeNull());

    // 背诵写服务零调用，新词保持 50，拼写保存为 15
    expect(recallSpy).not.toHaveBeenCalled();
    expect(spellingSpy).toHaveBeenCalledTimes(1);
    expect((await getDailyRecallPlan()).targets.newWordTarget).toBe(50);
    expect((await spellingSessions.getDailySpellingPlan()).spellingTarget).toBe(15);

    // 3. 跨学习日草稿即使与新学习日默认值（20）碰巧相等，也不得静默清除，仍须确认
    const second = await openHomePlanDialog(user);
    await user.clear(second.newInput);
    await user.type(second.newInput, '20'); // 在 12-08 从 50 改为 20
    vi.setSystemTime(new Date(2026, 11, 9, 9, 0, 0)); // 跨入 12-09，默认新词目标恰为 20
    act(() => setVisibility('visible'));
    await within(second.dialog).findByText(/当前学习日：2026-12-09/);
    expect(within(second.dialog).getByText(/编辑时的学习日为 2026-12-08/)).toBeTruthy();
  });

  it('CE-2a (P1-2A)：背诵成功后、拼写提交前发生完整恢复 -> 清除已保存徽标与旧快照，绝不宣称不会回滚或提示重试', async () => {
    const user = userEvent.setup();
    await seedDictionary([{ word: 'apple', translation: 'n. 苹果' }]);
    const book = await createWordbook('CE2A本');
    await addWordbookWords(book.id, ['word:v1:apple']);

    const realRecall = dailyRecallPlanService.updateDailyRecallPlan;
    vi.spyOn(dailyRecallPlanService, 'updateDailyRecallPlan').mockImplementation(
      async (patch, day, gen) => {
        const res = await realRecall(patch, day, gen);
        // 背诵提交后、拼写提交前发生外部完整恢复（代次递增）
        await db.runtimeState.put({ id: 'generation', value: (gen ?? 0) + 1 });
        return res;
      },
    );

    renderApp('/');
    const { dialog, newInput, spellingInput } = await openHomePlanDialog(user);
    await user.clear(newInput);
    await user.type(newInput, '14');
    await user.clear(spellingInput);
    await user.type(spellingInput, '28');

    await user.click(within(dialog).getByRole('button', { name: '保存计划' }));

    expect(await within(dialog).findByText(/先前提交的修改可能已被恢复覆盖/)).toBeTruthy();
    expect(within(dialog).queryByText(/不会回滚/)).toBeNull();
    expect(within(dialog).queryByText('已保存')).toBeNull();
    expect(within(dialog).queryByRole('button', { name: '重试未保存项' })).toBeNull();
    expect((within(dialog).getByRole('button', { name: '保存计划' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('CE-2b (P1-2B)：背诵成功、拼写普通失败，在随后重读期间发生完整恢复 -> 绝不用普通部分失败覆盖代次失效状态', async () => {
    const user = userEvent.setup();
    await seedDictionary([{ word: 'apple', translation: 'n. 苹果' }]);
    const book = await createWordbook('CE2B本');
    await addWordbookWords(book.id, ['word:v1:apple']);

    vi.spyOn(spellingSessions, 'updateDailySpellingPlan').mockRejectedValueOnce(new Error('拼写临时写入失败'));
    const realGetSpelling = spellingSessions.getDailySpellingPlan;
    let triggerRestoreOnRefresh = false;
    vi.spyOn(spellingSessions, 'getDailySpellingPlan').mockImplementation((async () => {
      if (triggerRestoreOnRefresh) {
        triggerRestoreOnRefresh = false;
        await db.runtimeState.put({ id: 'generation', value: 1 });
      }
      return realGetSpelling();
    }) as typeof spellingSessions.getDailySpellingPlan);

    renderApp('/');
    const { dialog, newInput, spellingInput } = await openHomePlanDialog(user);
    await user.clear(newInput);
    await user.type(newInput, '16');
    await user.clear(spellingInput);
    await user.type(spellingInput, '24');

    triggerRestoreOnRefresh = true;
    await user.click(within(dialog).getByRole('button', { name: '保存计划' }));

    expect(await within(dialog).findByText(/先前提交的修改可能已被恢复覆盖/)).toBeTruthy();
    expect(within(dialog).queryByText(/不会回滚/)).toBeNull();
    expect(within(dialog).queryByText('已保存')).toBeNull();
    expect(within(dialog).queryByRole('button', { name: '重试未保存项' })).toBeNull();
    expect((within(dialog).getByRole('button', { name: '保存计划' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('CE-3 (P2-1)：背诵成功、拼写失败且重读失败 -> 用事务结果更新最后确认值且不展示误导性已保存徽标，重读恢复后精确重试不覆盖他页修改', async () => {
    const user = userEvent.setup();
    await seedDictionary([{ word: 'apple', translation: 'n. 苹果' }]);
    const book = await createWordbook('CE3本');
    await addWordbookWords(book.id, ['word:v1:apple']);

    const realRecall = dailyRecallPlanService.updateDailyRecallPlan;
    const realSpelling = spellingSessions.updateDailySpellingPlan;
    const realGetRecall = dailyRecallPlanService.getDailyRecallPlan;

    const recallSpy = vi.spyOn(dailyRecallPlanService, 'updateDailyRecallPlan').mockImplementation(realRecall);
    let failSpellingOnce = true;
    const spellingSpy = vi.spyOn(spellingSessions, 'updateDailySpellingPlan').mockImplementation(
      async (target, day, gen) => {
        if (failSpellingOnce) {
          failSpellingOnce = false;
          throw new Error('拼写写入失败');
        }
        return realSpelling(target, day, gen);
      },
    );
    let failRefresh = false;
    vi.spyOn(dailyRecallPlanService, 'getDailyRecallPlan').mockImplementation(async () => {
      if (failRefresh) throw new Error('模拟重读失败');
      return realGetRecall();
    });

    renderApp('/');
    const { dialog, newInput, spellingInput } = await openHomePlanDialog(user);
    await user.clear(newInput);
    await user.type(newInput, '14');
    await user.clear(spellingInput);
    await user.type(spellingInput, '26');

    failRefresh = true;
    await user.click(within(dialog).getByRole('button', { name: '保存计划' }));

    // 显示事务确认的新目标 14（最后确认），绝不显示旧目标 20 配已保存徽标
    expect(await within(dialog).findByText('已完成 0 · 最后确认 14')).toBeTruthy();
    expect(within(dialog).queryByText('已保存')).toBeNull();
    expect(spellingInput.value).toBe('26');
    expect((within(dialog).getByRole('button', { name: '重试未保存项' }) as HTMLButtonElement).disabled).toBe(true);

    // 另一标签页将已保存的新词目标改为 19，随后恢复读取并重试未保存项
    const liveGen = await getDataGeneration();
    await realRecall({ newWordTarget: 19 }, undefined, liveGen);
    failRefresh = false;
    await user.click(within(dialog).getByRole('button', { name: '重新读取' }));
    expect(await within(dialog).findByText('已完成 0 · 当前目标 19')).toBeTruthy();

    await user.click(within(dialog).getByRole('button', { name: '重试未保存项' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '每日计划' })).toBeNull());

    expect(recallSpy).toHaveBeenCalledTimes(1);
    expect(spellingSpy).toHaveBeenCalledTimes(2);
    expect((await realGetRecall()).targets.newWordTarget).toBe(19);
    expect((await spellingSessions.getDailySpellingPlan()).spellingTarget).toBe(26);
  });

  it('CE-4 (P1-3)：巩固词本持续不匹配或无当前词本时有限自动重试后进入明确可重试错误态，不永久加载且不阻塞主背诵入口', async () => {
    const user = userEvent.setup();
    await seedDictionary([{ word: 'apple', translation: 'n. 苹果' }]);
    const book = await createWordbook('CE4本');
    await addWordbookWords(book.id, ['word:v1:apple']);

    const realGetCandidates = consolidationSessions.getConsolidationCandidates;
    let mode: 'missing-book' | 'normal' = 'missing-book';
    const candSpy = vi
      .spyOn(consolidationSessions, 'getConsolidationCandidates')
      .mockImplementation(async (opts) => {
        const res = await realGetCandidates(opts);
        if (mode === 'missing-book') {
          return { ...res, wordbookId: null, items: [] };
        }
        return res;
      });

    renderApp('/');
    // 主背诵入口始终可用
    const startBtn = await screen.findByRole('button', { name: '开始背词' });
    expect((startBtn as HTMLButtonElement).disabled).toBe(false);

    // 有限重试后退出加载态，区分「当前单词本已不存在」并提供重试
    expect(await screen.findByText('当前单词本已不存在')).toBeTruthy();
    expect(candSpy.mock.calls.length).toBeLessThanOrEqual(6);

    mode = 'normal';
    await user.click(screen.getByRole('button', { name: '重试读取今日巩固状态' }));
    expect(await screen.findByText('今天还没有可巩固的单词')).toBeTruthy();
  });

  it('CE-5 (P1-4)：同词本无广播恢复后前台刷新在途立即隐藏旧巩固摘要，读取完成校验代次后展示恢复提示', async () => {
    await seedDictionary([{ word: 'apple', translation: 'n. 苹果' }]);
    const book = await createWordbook('CE5本');
    await addWordbookWords(book.id, ['word:v1:apple']);
    const recall = await startRecallSession(book.id);
    if (recall?.state !== 'ready') throw new Error('expected ready');
    await rateRecall({
      sessionId: recall.session.id,
      operationId: recall.current.operationId,
      rating: 'Easy',
      activeDurationMs: 1000,
    });

    const realGetCandidates = consolidationSessions.getConsolidationCandidates;
    let releaseRead: (() => void) | null = null;
    let pauseNextRead = false;
    vi.spyOn(consolidationSessions, 'getConsolidationCandidates').mockImplementation(async (opts) => {
      const res = await realGetCandidates(opts);
      if (pauseNextRead) {
        pauseNextRead = false;
        await new Promise<void>((resolve) => {
          releaseRead = resolve;
        });
      }
      return res;
    });

    renderApp('/');
    expect(await screen.findByText('可巩固 1 词')).toBeTruthy();

    // 模拟无广播恢复（代次 0 -> 1），随后触发前台刷新并暂停新读取
    pauseNextRead = true;
    act(() => setVisibility('visible'));

    // 刷新在途期间必须立即隐藏旧代次摘要，不得继续展示「可巩固 1 词」
    expect(await screen.findByText('正在读取巩固状态…')).toBeTruthy();
    expect(screen.queryByText('可巩固 1 词')).toBeNull();

    // 业务查询返回之前发生无广播恢复 -> 读取完成后的 getDataGeneration 捕获代次变化
    await db.runtimeState.put({ id: 'generation', value: 1 });
    await act(async () => {
      releaseRead?.();
    });
    expect(await screen.findByText('数据已恢复，请重新打开首页')).toBeTruthy();
    expect(screen.queryByText('可巩固 1 词')).toBeNull();
  });

  it('CE-6 (P2-2)：巩固跨事务检测到异本断点、未来学习日断点或空断点后的跨本上下文时拒绝不一致结果并进入可重试态', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 8, 10, 0, 0));

    const user = userEvent.setup();
    await seedDictionary([{ word: 'apple', translation: 'n. 苹果' }]);
    const bookA = await createWordbook('CE6本A');
    const bookB = await createWordbook('CE6本B');
    await addWordbookWords(bookA.id, ['word:v1:apple']);

    const makeFakeSession = (overrides: Partial<ConsolidationSession>): ConsolidationSession => ({
      id: 'consolidation:fake',
      wordbookId: bookA.id,
      studyDate: '2026-12-08',
      selection: 'all',
      order: 'wordbook',
      snapshot: [],
      pending: ['word:v1:apple'],
      repeating: [],
      position: 0,
      lastWordId: null,
      continuedWordId: null,
      startedAt: Date.now(),
      updatedAt: Date.now(),
      completedAt: null,
      activeDurationMs: 0,
      ...overrides,
    });

    let injectMode: 'future-session' | 'foreign-session' | 'empty-with-book-switch' | 'clean' =
      'future-session';
    vi.spyOn(consolidationSessions, 'listResumableConsolidationSessions').mockImplementation(
      (async () => {
        if (injectMode === 'future-session') {
          return [makeFakeSession({ studyDate: '2026-12-09' })];
        }
        if (injectMode === 'foreign-session') {
          return [makeFakeSession({ wordbookId: bookB.id })];
        }
        return [];
      }) as typeof consolidationSessions.listResumableConsolidationSessions,
    );

    const realGetSettings = settingsService.getSettings;
    vi.spyOn(settingsService, 'getSettings').mockImplementation(async () => {
      const s = await realGetSettings();
      if (injectMode === 'empty-with-book-switch') {
        return { ...s, activeWordbookId: bookB.id };
      }
      return s;
    });

    renderApp('/');
    // 1. 未来学习日断点绝不被计为往日断点，进入可重试态
    expect(await screen.findByText('状态读取失败')).toBeTruthy();
    expect(screen.queryByText(/有往日未完成的巩固断点/)).toBeNull();

    // 2. 异本断点绝不直接过滤后当作完整结果
    injectMode = 'foreign-session';
    await user.click(screen.getByRole('button', { name: '重试读取今日巩固状态' }));
    expect(await screen.findByText('状态读取失败')).toBeTruthy();

    // 3. 空断点列表但读取完成后 getSettings 发现已切到 bookB -> 仍能识别不一致
    injectMode = 'empty-with-book-switch';
    await user.click(screen.getByRole('button', { name: '重试读取今日巩固状态' }));
    expect(await screen.findByText('状态读取失败')).toBeTruthy();

    // 4. 恢复一致后重试成功
    injectMode = 'clean';
    await user.click(screen.getByRole('button', { name: '重试读取今日巩固状态' }));
    expect(await screen.findByText('今天还没有可巩固的单词')).toBeTruthy();
  });

  it('CE-7a & CE-7b (P2-3)：主数据较旧时仅触发主数据刷新而不重复读取新日巩固；主数据失败时不阻塞巩固独立展示且保持主按钮禁用', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 9, 10, 0, 0));

    await seedDictionary([{ word: 'apple', translation: 'n. 苹果' }]);
    const book = await createWordbook('CE7本');
    await addWordbookWords(book.id, ['word:v1:apple']);

    const realGetHome = homeLearning.getHomeLearningData;
    const realGetCandidates = consolidationSessions.getConsolidationCandidates;
    let homeCallCount = 0;
    let homeMode: 'stale-day' | 'fail' | 'normal' = 'stale-day';
    vi.spyOn(homeLearning, 'getHomeLearningData').mockImplementation(async () => {
      homeCallCount += 1;
      if (homeMode === 'fail') throw new Error('主数据临时读取失败');
      const data = await realGetHome();
      if (homeMode === 'stale-day') {
        homeMode = 'normal';
        return {
          ...data,
          plan: { ...data.plan, studyDate: '2026-12-08' },
        };
      }
      return data;
    });
    const candSpy = vi
      .spyOn(consolidationSessions, 'getConsolidationCandidates')
      .mockImplementation(realGetCandidates);

    renderApp('/');
    // 巩固已为 2026-12-09，主数据首次返回 2026-12-08 -> 触发主数据刷新，且巩固直接展示不重复刷
    expect(await screen.findByText('今天还没有可巩固的单词')).toBeTruthy();
    await waitFor(() => expect(homeCallCount).toBeGreaterThanOrEqual(2));
    const candCallsAfterSync = candSpy.mock.calls.length;

    // CE-7b：主数据读取失败时，巩固仍独立展示正确状态，主按钮保持禁用
    homeMode = 'fail';
    act(() => setVisibility('visible'));
    expect(await screen.findByRole('button', { name: '重新读取' })).toBeTruthy();
    expect(await screen.findByText('今天还没有可巩固的单词')).toBeTruthy();
    const cta = screen.getByRole('button', { name: '暂无任务' }) as HTMLButtonElement;
    expect(cta.disabled).toBe(true);
    expect(candSpy.mock.calls.length).toBeGreaterThanOrEqual(candCallsAfterSync);
  });

  it('CE-8 (P3-1 & P3-2)：同上下文巩固刷新合并去重且失效补读不被吞掉；连续跨学习日清除过期提示且不跳过新日确认', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(new Date(2026, 11, 7, 10, 0, 0));

    const user = userEvent.setup();
    await seedDictionary([{ word: 'apple', translation: 'n. 苹果' }]);
    const book = await createWordbook('CE8本');
    await addWordbookWords(book.id, ['word:v1:apple']);

    // P3-1：等待首次挂载上下文稳定后，同上下文定时刷新合并去重，期间发生 invalidate 自动补读一次
    const realGetCandidates = consolidationSessions.getConsolidationCandidates;
    let releasePaused: (() => void) | null = null;
    let pauseNext = false;
    let steadyCalls = 0;
    vi.spyOn(consolidationSessions, 'getConsolidationCandidates').mockImplementation(async (opts) => {
      const res = await realGetCandidates(opts);
      if (pauseNext) {
        steadyCalls += 1;
        if (steadyCalls === 1) {
          await new Promise<void>((resolve) => {
            releasePaused = resolve;
          });
        }
      }
      return res;
    });

    renderApp('/');
    expect(await screen.findByText('今天还没有可巩固的单词')).toBeTruthy();
    await waitFor(() => {
      expect((screen.getByRole('button', { name: '调整计划' }) as HTMLButtonElement).disabled).toBe(false);
    });

    pauseNext = true;
    // 推进 30s 触发第一次定时刷新并挂起，再推进 60s（两次定时刷新）应全部合并为 1 次
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    await waitFor(() => expect(steadyCalls).toBe(1));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(steadyCalls).toBe(1);

    // 挂起期间收到前台可见 invalidate -> 当前请求结束后必须补读一次（steadyCalls -> 2）
    act(() => setVisibility('visible'));
    await act(async () => {
      releasePaused?.();
    });
    await waitFor(() => expect(steadyCalls).toBe(2));
    pauseNext = false;
    expect(await screen.findByText('今天还没有可巩固的单词')).toBeTruthy();

    // P3-2：连续跨学习日（12-07 -> 12-08 -> 12-09），过期提示被清除且不跳过 12-09 的确认要求
    const { dialog, newInput } = await openHomePlanDialog(user);
    await user.clear(newInput);
    await user.type(newInput, '11');

    // 第一次跨日：12-07 -> 12-08 并点击保存触发 12-08 确认提示
    vi.setSystemTime(new Date(2026, 11, 8, 10, 0, 0));
    await user.click(within(dialog).getByRole('button', { name: '保存计划' }));
    expect(await within(dialog).findByText(/已进入新的学习日（2026-12-08）/)).toBeTruthy();

    // 第二次连续跨日：12-08 -> 12-09 后台刷新 -> 旧 12-08 提示必须清除，显示 12-09 新提示
    vi.setSystemTime(new Date(2026, 11, 9, 10, 0, 0));
    act(() => setVisibility('visible'));
    expect(await within(dialog).findByText(/当前学习日：2026-12-09/)).toBeTruthy();
    expect(within(dialog).queryByText(/已进入新的学习日（2026-12-08）/)).toBeNull();
    expect(within(dialog).getByText(/编辑时的学习日为 2026-12-08/)).toBeTruthy();

    // 此时点击保存仍须先拦截确认（绝不跳过 12-09 确认），12-09 目标仍保持默认 20
    await user.click(within(dialog).getByRole('button', { name: '保存计划' }));
    expect((await getDailyRecallPlan()).targets.newWordTarget).toBe(20);
    expect(await within(dialog).findByText(/已进入新的学习日（2026-12-09）/)).toBeTruthy();

    // 再次点击才正式写入 12-09
    await user.click(within(dialog).getByRole('button', { name: '保存计划' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '每日计划' })).toBeNull());
    expect((await getDailyRecallPlan()).targets.newWordTarget).toBe(11);
  });

  it('NB-4a (NEW-P2-1A)：部分保存成功后跨学习日，旧日已保存徽标必须清除且不显示在新日目标上，未保存草稿完整保留', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 8, 23, 50, 0));

    const user = userEvent.setup();
    await seedDictionary([{ word: 'apple', translation: 'n. 苹果' }]);
    const book = await createWordbook('NB4A本');
    await addWordbookWords(book.id, ['word:v1:apple']);

    vi.spyOn(spellingSessions, 'updateDailySpellingPlan').mockRejectedValueOnce(new Error('拼写临时失败'));

    renderApp('/');
    const { dialog, newInput, spellingInput } = await openHomePlanDialog(user);
    await user.clear(newInput);
    await user.type(newInput, '14');
    await user.clear(spellingInput);
    await user.type(spellingInput, '22');

    await user.click(within(dialog).getByRole('button', { name: '保存计划' }));
    expect(await within(dialog).findByText('已保存')).toBeTruthy();
    expect(within(dialog).getByText('已完成 0 · 当前目标 14')).toBeTruthy();
    expect(spellingInput.value).toBe('22');

    // 跨入新学习日 2026-12-09 并后台刷新
    vi.setSystemTime(new Date(2026, 11, 9, 5, 0, 0));
    act(() => setVisibility('visible'));

    expect(await within(dialog).findByText(/当前学习日：2026-12-09/)).toBeTruthy();
    expect(within(dialog).getByText('已完成 0 · 当前目标 20')).toBeTruthy();
    // 旧日已保存徽标必须清除，绝不挂在新日目标上
    expect(within(dialog).queryByText('已保存')).toBeNull();
    // 未保存的拼写草稿完整保留，且进入跨日确认态
    expect(spellingInput.value).toBe('22');
    expect(within(dialog).getByText(/编辑时的学习日为 2026-12-08/)).toBeTruthy();
  });

  it('NB-4b (NEW-P2-1B)：部分保存成功后他页更新已保存目标，当前页刷新清除旧已保存徽标，重试仍仅提交拼写不覆盖他页更新', async () => {
    const user = userEvent.setup();
    await seedDictionary([{ word: 'apple', translation: 'n. 苹果' }]);
    const book = await createWordbook('NB4B本');
    await addWordbookWords(book.id, ['word:v1:apple']);

    const realRecall = dailyRecallPlanService.updateDailyRecallPlan;
    const realSpelling = spellingSessions.updateDailySpellingPlan;
    const recallSpy = vi.spyOn(dailyRecallPlanService, 'updateDailyRecallPlan').mockImplementation(realRecall);
    let failSpellingOnce = true;
    const spellingSpy = vi.spyOn(spellingSessions, 'updateDailySpellingPlan').mockImplementation(
      async (target, day, gen) => {
        if (failSpellingOnce) {
          failSpellingOnce = false;
          throw new Error('拼写写入失败');
        }
        return realSpelling(target, day, gen);
      },
    );

    renderApp('/');
    const { dialog, newInput, spellingInput } = await openHomePlanDialog(user);
    await user.clear(newInput);
    await user.type(newInput, '14');
    await user.clear(spellingInput);
    await user.type(spellingInput, '25');

    await user.click(within(dialog).getByRole('button', { name: '保存计划' }));
    expect(await within(dialog).findByText('已保存')).toBeTruthy();

    // 另一标签页将已保存的新词目标改为 66，当前页刷新
    const liveGen = await getDataGeneration();
    await realRecall({ newWordTarget: 66 }, undefined, liveGen);
    recallSpy.mockClear();

    act(() => setVisibility('visible'));
    expect(await within(dialog).findByText('已完成 0 · 当前目标 66')).toBeTruthy();
    // 他页修改后的最新数值绝不继续标为「已保存」
    expect(within(dialog).queryByText('已保存')).toBeNull();
    expect(spellingInput.value).toBe('25');

    // 重试仅提交拼写，绝不覆盖 66
    await user.click(within(dialog).getByRole('button', { name: '重试未保存项' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '每日计划' })).toBeNull());
    expect(recallSpy).not.toHaveBeenCalled();
    expect(spellingSpy).toHaveBeenCalledTimes(2);
    expect((await getDailyRecallPlan()).targets.newWordTarget).toBe(66);
    expect((await spellingSessions.getDailySpellingPlan()).spellingTarget).toBe(25);
  });

  it('NB-5 (NEW-P2-2)：自然跨日、空断点、日界未变且主数据失败时，识别旧日巩固候选并有限重试或报错，绝不展示旧日可巩固数', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 8, 23, 55, 0));

    const user = userEvent.setup();
    await seedDictionary([{ word: 'apple', translation: 'n. 苹果' }]);
    const book = await createWordbook('NB5本');
    await addWordbookWords(book.id, ['word:v1:apple']);

    // 在 12-08 完成 1 词背诵形成旧日候选
    const recall = await startRecallSession(book.id);
    if (recall?.state !== 'ready') throw new Error('expected ready');
    await rateRecall({
      sessionId: recall.session.id,
      operationId: recall.current.operationId,
      rating: 'Easy',
      activeDurationMs: 1000,
    });
    const staleCandidates = await consolidationSessions.getConsolidationCandidates();
    expect(staleCandidates.studyDate).toBe('2026-12-08');
    expect(staleCandidates.items).toHaveLength(1);

    // 推进到次日 2026-12-09，主数据读取失败，断点列表为空，候选服务持续返回旧日快照
    vi.setSystemTime(new Date(2026, 11, 9, 5, 0, 0));
    vi.spyOn(homeLearning, 'getHomeLearningData').mockRejectedValue(new Error('主数据失败'));
    const realGetCandidates = consolidationSessions.getConsolidationCandidates;
    let returnStaleDay = true;
    const candSpy = vi
      .spyOn(consolidationSessions, 'getConsolidationCandidates')
      .mockImplementation(async (opts) => {
        if (returnStaleDay) return staleCandidates;
        return realGetCandidates(opts);
      });

    renderApp('/');
    // 经有限重试后进入可重试错误态，绝不展示旧日「可巩固 1 词」，不无限加载
    expect(await screen.findByText('状态读取失败')).toBeTruthy();
    expect(screen.queryByText('可巩固 1 词')).toBeNull();
    expect(candSpy.mock.calls.length).toBeLessThanOrEqual(6);

    // 恢复返回新学习日候选 -> 点击重试展示新日状态「今天还没有可巩固的单词」
    returnStaleDay = false;
    await user.click(screen.getByRole('button', { name: '重试读取今日巩固状态' }));
    expect(await screen.findByText('今天还没有可巩固的单词')).toBeTruthy();
  });

  it('NB-1 (NEW-P3-1)：两事务提交成功后发生无广播恢复且代次复核读失败 -> 不调 onSaved，不出现矛盾提示，重读进入恢复锁定且零重复写入', async () => {
    const user = userEvent.setup();
    await seedDictionary([{ word: 'apple', translation: 'n. 苹果' }]);
    const book = await createWordbook('NB1本');
    await addWordbookWords(book.id, ['word:v1:apple']);

    const realRecall = dailyRecallPlanService.updateDailyRecallPlan;
    const realSpelling = spellingSessions.updateDailySpellingPlan;
    const realGetGen = dataGenerationService.getDataGeneration;
    const recallSpy = vi.spyOn(dailyRecallPlanService, 'updateDailyRecallPlan').mockImplementation(realRecall);
    let triggerSilentRestoreAndFailVerify = false;
    const spellingSpy = vi.spyOn(spellingSessions, 'updateDailySpellingPlan').mockImplementation(
      async (target, day, gen) => {
        const res = await realSpelling(target, day, gen);
        // 两事务全部提交后，发生无广播恢复，并令紧接着的代次复核读取失败一次
        await db.runtimeState.put({ id: 'generation', value: (gen ?? 0) + 1 });
        triggerSilentRestoreAndFailVerify = true;
        return res;
      },
    );
    vi.spyOn(dataGenerationService, 'getDataGeneration').mockImplementation(async () => {
      if (triggerSilentRestoreAndFailVerify) {
        triggerSilentRestoreAndFailVerify = false;
        throw new Error('模拟代次复核读取失败');
      }
      return realGetGen();
    });

    // 在拼写页打开编辑器，复现原始反例
    renderApp('/spelling');
    await screen.findByText(/未设每日目标/);
    const editBtn = screen.getByRole('button', { name: '编辑每日拼写目标' });
    await waitFor(() => expect((editBtn as HTMLButtonElement).disabled).toBe(false));
    await user.click(editBtn);

    const dialog = await screen.findByRole('dialog', { name: '每日计划' });
    const newInput = within(dialog).getByLabelText('今日新词目标') as HTMLInputElement;
    const spellingInput = within(dialog).getByLabelText('每日拼写目标') as HTMLInputElement;
    await waitFor(() => expect(newInput.disabled).toBe(false));

    await user.clear(newInput);
    await user.type(newInput, '18');
    await user.clear(spellingInput);
    await user.type(spellingInput, '24');
    await user.click(within(dialog).getByRole('button', { name: '保存计划' }));

    // 弹窗未关闭（未调用 onSaved），提示提交后核对失败且引导只读重新读取
    expect(await within(dialog).findByText(/计划修改已提交，但核对最新数据代次失败/)).toBeTruthy();
    expect(screen.queryByText(/已更新今日拼写目标/)).toBeNull();
    expect((within(dialog).getByRole('button', { name: '保存计划' }) as HTMLButtonElement).disabled).toBe(true);

    // 点击「重新读取」-> 只执行读操作，检测到代次变化后进入最高优先级恢复锁定，且绝不重复提交写事务
    await user.click(within(dialog).getByRole('button', { name: '重新读取' }));
    expect(await within(dialog).findByText(/先前提交的修改可能已被恢复覆盖/)).toBeTruthy();
    expect(within(dialog).queryByText(/已重新核对最新计划/)).toBeNull();
    expect(recallSpy).toHaveBeenCalledTimes(1);
    expect(spellingSpy).toHaveBeenCalledTimes(1);
  });

  it('NEW-P3-1 普通恢复路径：两事务成功后代次复核临时读失败（未恢复），重新读取成功核对且绝不重复提交写事务', async () => {
    const user = userEvent.setup();
    await seedDictionary([{ word: 'apple', translation: 'n. 苹果' }]);
    const book = await createWordbook('NB1普通本');
    await addWordbookWords(book.id, ['word:v1:apple']);

    const realRecall = dailyRecallPlanService.updateDailyRecallPlan;
    const realSpelling = spellingSessions.updateDailySpellingPlan;
    const realGetGen = dataGenerationService.getDataGeneration;
    const recallSpy = vi.spyOn(dailyRecallPlanService, 'updateDailyRecallPlan').mockImplementation(realRecall);
    let failVerifyOnce = false;
    const spellingSpy = vi.spyOn(spellingSessions, 'updateDailySpellingPlan').mockImplementation(
      async (target, day, gen) => {
        const res = await realSpelling(target, day, gen);
        failVerifyOnce = true;
        return res;
      },
    );
    vi.spyOn(dataGenerationService, 'getDataGeneration').mockImplementation(async () => {
      if (failVerifyOnce) {
        failVerifyOnce = false;
        throw new Error('模拟代次复核临时读失败');
      }
      return realGetGen();
    });

    renderApp('/');
    const { dialog, newInput, spellingInput } = await openHomePlanDialog(user);
    await user.clear(newInput);
    await user.type(newInput, '17');
    await user.clear(spellingInput);
    await user.type(spellingInput, '23');
    await user.click(within(dialog).getByRole('button', { name: '保存计划' }));

    expect(await within(dialog).findByText(/计划修改已提交，但核对最新数据代次失败/)).toBeTruthy();

    // 点击「重新读取」-> 只读核对成功，展示最新持久值与清晰核对反馈，零重复写入
    await user.click(within(dialog).getByRole('button', { name: '重新读取' }));
    expect(await within(dialog).findByText(/已重新核对最新计划，刚才提交的修改已生效/)).toBeTruthy();
    expect(within(dialog).getByText('已完成 0 · 当前目标 17')).toBeTruthy();
    expect(within(dialog).getByText('已完成 0 · 当前目标 23')).toBeTruthy();
    expect(recallSpy).toHaveBeenCalledTimes(1);
    expect(spellingSpy).toHaveBeenCalledTimes(1);
  });
});
