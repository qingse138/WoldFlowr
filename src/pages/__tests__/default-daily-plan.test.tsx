// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { userTableNames } from '../../db/database';
import { db } from '../../db/instance';
import { createWordId } from '../../lib/word-identity';
import { createBackupService } from '../../services/backup';
import { getDailyRecallPlan, updateDailyRecallPlan } from '../../services/daily-recall-plan';
import { DataGenerationError, readDataGeneration } from '../../services/data-generation';
import * as defaultPlanSvc from '../../services/default-daily-plan';
import { getSettings } from '../../services/settings';
import { getDailySpellingPlan, updateDailySpellingPlan } from '../../services/spelling-sessions';
import { addWordbookWords, createWordbook } from '../../services/wordbooks';
import { renderApp, resetDb, seedDictionary } from './helpers';
import { dictionaryInitController } from './mock-dictionary-init';

vi.mock('../../services/dictionary-init', async () => (await import('./mock-dictionary-init')).dictionaryInitMock);

async function snapshotAll16() {
  expect(userTableNames).toHaveLength(13);
  const userTables = Object.fromEntries(
    await Promise.all(userTableNames.map(async (name) => [name, await db[name].toArray()] as const)),
  );
  const runtimeState = await db.runtimeState.toArray();
  const dictionary = await db.dictionary.toArray();
  const dictionaryImports = await db.dictionaryImports.toArray();
  return { userTables, runtimeState, dictionary, dictionaryImports };
}

async function prepareSilentRestore() {
  const service = createBackupService(db);
  const validated = await service.validateBackup((await service.exportBackup()).text);
  return async () => {
    const prep = await service.prepareRestore(validated, await readDataGeneration(db));
    expect((await service.restoreBackup(prep, true)).status).toBe('restored');
  };
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2028, 1, 28, 12, 0, 0));
  await resetDb();
  await db.runtimeState.put({ id: 'generation', value: 0 });
  const version = await seedDictionary([
    { word: 'apple', translation: 'n. 苹果' },
    { word: 'banana', translation: 'n. 香蕉' },
  ]);
  dictionaryInitController.reset({ availability: { status: 'available', activeVersion: version } });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function openDefaultPlanDialog(user: ReturnType<typeof userEvent.setup>) {
  const trigger = await screen.findByRole('button', { name: /每日默认计划/ });
  await user.click(trigger);
  const dialog = await screen.findByRole('dialog', { name: '每日默认计划' });
  const newInput = within(dialog).getByLabelText('每日新词目标') as HTMLInputElement;
  const reviewInput = within(dialog).getByLabelText('每日复习上限') as HTMLInputElement;
  const spellingInput = within(dialog).getByLabelText('每日拼写目标') as HTMLInputElement;
  const applyCheckbox = within(dialog).getByLabelText('同时应用到今天') as HTMLInputElement;
  await waitFor(() => expect(newInput.disabled).toBe(false));
  return { trigger, dialog, newInput, reviewInput, spellingInput, applyCheckbox };
}

describe('8D-3a-Fix-1 每日默认计划界面与并发回归 (DP-1..DP-30 & A4)', () => {
  it('DP-1..DP-5, DP-9..DP-11, DP-16, DP-17: 清晰区分默认与今日计划、勾选默认不记住、跨页同步与恢复系统默认', async () => {
    const user = userEvent.setup();
    const book = await createWordbook('考研核心');
    await addWordbookWords(book.id, [createWordId('apple'), createWordId('banana')]);

    // SettingsPage shows both distinct entries
    const view1 = renderApp('/settings');
    expect(await screen.findByRole('button', { name: /每日计划（仅今天）/ })).toBeTruthy();
    expect(await screen.findByRole('button', { name: /每日默认计划.*系统默认（20 \/ 100 \/ 0）/ })).toBeTruthy();

    // Open DefaultDailyPlanEditor: applyToToday unchecked by default, system defaults 20/100/0 clearly shown
    const first = await openDefaultPlanDialog(user);
    expect(first.newInput.value).toBe('20');
    expect(first.reviewInput.value).toBe('100');
    expect(first.spellingInput.value).toBe('0');
    expect(first.applyCheckbox.checked).toBe(false);
    expect(within(first.dialog).getByText(/新的学习日将自动使用这些目标/)).toBeTruthy();
    expect(within(first.dialog).getByText(/新词 20 \/ 复习上限 100 \/ 拼写 0（20 \/ 100 \/ 0）/)).toBeTruthy();

    // DP-2: Save custom 50/200/30 WITHOUT applyToToday -> today remains 20/100/0
    fireEvent.change(first.newInput, { target: { value: '50' } });
    fireEvent.change(first.reviewInput, { target: { value: '200' } });
    fireEvent.change(first.spellingInput, { target: { value: '30' } });
    await user.click(within(first.dialog).getByRole('button', { name: '保存默认计划' }));
    await within(first.dialog).findByText(/已保存每日默认计划，今日计划保持不变/);
    expect((await getSettings()).defaultDailyTargets).toEqual({
      newWordTarget: 50,
      reviewTarget: 200,
      spellingTarget: 30,
    });
    expect((await getDailyRecallPlan()).targets).toEqual({ newWordTarget: 20, reviewTarget: 100 });
    expect((await getDailySpellingPlan()).spellingTarget).toBe(0);

    // Close and verify focus returns safely to trigger
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '每日默认计划' })).toBeNull());
    expect(document.activeElement).toBe(first.trigger);

    // DP-5: Re-open, check applyToToday, save 45/180/25 -> applies to today AND resets checkbox on next open
    const second = await openDefaultPlanDialog(user);
    expect(second.applyCheckbox.checked).toBe(false);
    await user.click(second.applyCheckbox);
    expect(second.applyCheckbox.checked).toBe(true);
    fireEvent.change(second.newInput, { target: { value: '45' } });
    fireEvent.change(second.reviewInput, { target: { value: '180' } });
    fireEvent.change(second.spellingInput, { target: { value: '25' } });
    await user.click(within(second.dialog).getByRole('button', { name: '保存默认计划' }));
    await within(second.dialog).findByText(/已保存每日默认计划，并同步应用到今天/);
    // Checkbox resets to unchecked right after save and after reopen
    expect(second.applyCheckbox.checked).toBe(false);
    await user.keyboard('{Escape}');

    const third = await openDefaultPlanDialog(user);
    expect(third.applyCheckbox.checked).toBe(false);
    // DP-9: Reset to system default without applyToToday -> defaultDailyTargets=null, today stays 45/180/25
    await user.click(within(third.dialog).getByRole('button', { name: '恢复系统默认值' }));
    await within(third.dialog).findByText(/已恢复系统默认值（20 \/ 100 \/ 0），今日计划保持不变/);
    expect((await getSettings()).defaultDailyTargets).toBeNull();
    expect((await getDailyRecallPlan()).targets).toEqual({ newWordTarget: 45, reviewTarget: 180 });
    expect((await getDailySpellingPlan()).spellingTarget).toBe(25);

    // DP-10: Reset with applyToToday checked -> today becomes 20/100/0
    await user.click(third.applyCheckbox);
    await user.click(within(third.dialog).getByRole('button', { name: '恢复系统默认值' }));
    await within(third.dialog).findByText(/已恢复系统默认值（20 \/ 100 \/ 0），并同步应用到今天/);
    expect((await getDailyRecallPlan()).targets).toEqual({ newWordTarget: 20, reviewTarget: 100 });
    expect((await getDailySpellingPlan()).spellingTarget).toBe(0);
    view1.unmount();

    // DP-16 & DP-17: Re-open on Home & Spelling reflects synced values; DailyPlanEditor states it won't change default
    const homeView = renderApp('/');
    expect(await screen.findByText(/今日新词 0 \/ 20（剩余 20）/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '调整计划' }));
    const todayDialog = await screen.findByRole('dialog', { name: '每日计划' });
    expect(within(todayDialog).getByText(/不会改变今后的每日默认计划/)).toBeTruthy();
    homeView.unmount();
  });

  it('A4 输入校验矩阵：0、正整数、前后空格、负数、小数、空输入、超安全整数、非法粘贴文本、连续编辑与 IME 组合输入', async () => {
    const user = userEvent.setup();
    renderApp('/settings');
    const { dialog, newInput, reviewInput, spellingInput } = await openDefaultPlanDialog(user);
    const saveBtn = within(dialog).getByRole('button', { name: '保存默认计划' });
    const before = await snapshotAll16();

    // Negative, decimal, empty, unsafe integer, illegal paste -> all rejected with zero writes
    for (const bad of ['-5', '1.5', '', '   ', '9007199254740992', 'abc123']) {
      fireEvent.change(newInput, { target: { value: bad } });
      await user.click(saveBtn);
      await within(dialog).findByText(/请先修正标红的输入项后再保存/);
      expect(await snapshotAll16()).toEqual(before);
    }

    // IME Enter during composition does NOT submit
    const saveSpy = vi.spyOn(defaultPlanSvc, 'saveDefaultDailyPlan');
    fireEvent.change(newInput, { target: { value: '30' } });
    fireEvent.keyDown(newInput, { key: 'Enter', isComposing: true });
    expect(saveSpy).not.toHaveBeenCalled();

    // Whitespace-padded valid numbers & 0 -> trimmed and saved cleanly
    fireEvent.change(newInput, { target: { value: '  0  ' } });
    fireEvent.change(reviewInput, { target: { value: ' 0 ' } });
    fireEvent.change(spellingInput, { target: { value: ' 0 ' } });
    await user.click(saveBtn);
    await within(dialog).findByText(/已保存每日默认计划/);
    expect((await getSettings()).defaultDailyTargets).toEqual({
      newWordTarget: 0,
      reviewTarget: 0,
      spellingTarget: 0,
    });
  });

  it('DP-18, DP-19, DP-20, DP-21, DP-23, DP-24, DP-29: 双页冲突、无广播恢复、代次不可用、写后读失败只读重核、同事件循环双击/回车与跨日重确认', async () => {
    const user = userEvent.setup();
    renderApp('/settings');
    const { dialog, newInput, applyCheckbox } = await openDefaultPlanDialog(user);
    const saveBtn = within(dialog).getByRole('button', { name: '保存默认计划' });

    // DP-18: Peer modifies defaultDailyTargets -> no silent overwrite, preserves draft
    await defaultPlanSvc.saveDefaultDailyPlan(
      {
        defaultTargets: { newWordTarget: 28, reviewTarget: 90, spellingTarget: 12 },
        applyToToday: false,
        expectedStudyDate: '2028-02-28',
        expectedDefaultTargets: null,
      },
      0,
    );
    fireEvent.change(newInput, { target: { value: '66' } });
    await user.click(saveBtn);
    await within(dialog).findByText(/其他页面已修改每日默认计划/);
    expect(newInput.value).toBe('66');
    expect((await getSettings()).defaultDailyTargets?.newWordTarget).toBe(28);

    // DP-19: Peer modifies today's plan -> with applyToToday checked, rejects unconfirmed overwrite
    await updateDailyRecallPlan({ newWordTarget: 14, reviewTarget: 60 }, '2028-02-28', 0);
    await user.click(applyCheckbox);
    await user.click(saveBtn);
    await within(dialog).findByText(/其他页面已修改今日计划/);
    expect((await getDailyRecallPlan()).targets.newWordTarget).toBe(14);

    // DP-24: Same-event-loop double click & double Enter -> only ONE saveDefaultDailyPlan call!
    let releaseSave!: () => void;
    const saveGate = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    const realSave = defaultPlanSvc.saveDefaultDailyPlan;
    const saveSpy = vi.spyOn(defaultPlanSvc, 'saveDefaultDailyPlan').mockImplementationOnce(async (inp, gen) => {
      const result = await realSave(inp, gen);
      await saveGate;
      return result;
    });
    const form = newInput.closest('form')!;
    act(() => {
      fireEvent.click(saveBtn);
      fireEvent.click(saveBtn);
      fireEvent.submit(form);
    });
    await waitFor(() => expect(saveSpy).toHaveBeenCalledTimes(1));
    await act(async () => {
      releaseSave();
    });
    await within(dialog).findByText(/已保存每日默认计划，并同步应用到今天/);
    expect(saveSpy).toHaveBeenCalledTimes(1);
    saveSpy.mockRestore();

    // DP-23: Post-commit read failure -> accurate message, read-only re-verify, ZERO duplicate writes!
    const writeSpy = vi.spyOn(defaultPlanSvc, 'saveDefaultDailyPlan');
    const origGet = defaultPlanSvc.getDefaultDailyPlan;
    const getSpy = vi.spyOn(defaultPlanSvc, 'getDefaultDailyPlan').mockRejectedValueOnce(
      new Error('transient read error'),
    );
    fireEvent.change(newInput, { target: { value: '77' } });
    await user.click(saveBtn);
    await within(dialog).findByText(/设置已经提交，但暂时无法核对最新状态/);
    expect(writeSpy).toHaveBeenCalledTimes(1);
    expect((saveBtn as HTMLButtonElement).disabled).toBe(true);

    // Click read-only "重新核对" -> zero extra writes!
    getSpy.mockImplementation(origGet);
    await user.click(within(dialog).getByRole('button', { name: '重新核对' }));
    await within(dialog).findByText(/已重新核对最新状态/);
    expect(writeSpy).toHaveBeenCalledTimes(1);
    writeSpy.mockRestore();
    getSpy.mockRestore();

    // DP-29: Study-date rollover -> preserves draft, shows rollover alert, requires explicit re-confirmation
    fireEvent.change(newInput, { target: { value: '88' } });
    vi.setSystemTime(new Date(2028, 1, 29, 10, 0, 0));
    await user.click(saveBtn);
    await within(dialog).findByText(/已进入新的学习日（2028-02-29）/);
    expect(newInput.value).toBe('88');
    expect((await getSettings()).defaultDailyTargets?.newWordTarget).toBe(77); // NOT auto-replayed!
    await user.click(saveBtn);
    await within(dialog).findByText(/已保存每日默认计划/);
    expect((await getSettings()).defaultDailyTargets?.newWordTarget).toBe(88);

    // DP-21: generation-unavailable does NOT falsely report data restored
    const getGenUnavailSpy = vi
      .spyOn(defaultPlanSvc, 'saveDefaultDailyPlan')
      .mockRejectedValueOnce(new DataGenerationError('generation-unavailable'));
    fireEvent.change(newInput, { target: { value: '91' } });
    await user.click(saveBtn);
    const alert = await within(dialog).findByText(/无法确认本地数据代次，未执行保存/);
    expect(alert.textContent).not.toContain('数据已恢复');
    getGenUnavailSpy.mockRestore();
    await user.click(within(dialog).getByRole('button', { name: '重新核对' }));
    await waitFor(() => expect((saveBtn as HTMLButtonElement).disabled).toBe(false));

    // DP-20: Silent full restore -> highest-priority generationBlocked terminal state
    const restore = await prepareSilentRestore();
    await restore();
    const afterRestore = await snapshotAll16();
    fireEvent.change(newInput, { target: { value: '99' } });
    await user.click(saveBtn);
    await within(dialog).findByText(/数据已恢复，旧操作未执行/);
    expect((saveBtn as HTMLButtonElement).disabled).toBe(true);
    expect(await snapshotAll16()).toEqual(afterRestore);
  });

  it('DP-30: 同时存在自定义默认目标和未提交今日计划草稿时互不污染', async () => {
    const user = userEvent.setup();
    const book = await createWordbook('双草稿测试本');
    await addWordbookWords(book.id, [createWordId('apple')]);
    await updateDailySpellingPlan(5, '2028-02-28', 0);

    // Open today plan editor and keep uncommitted draft while saving default in background (simulating peer tab)
    renderApp('/');
    const editBtn = await screen.findByRole('button', { name: '调整计划' });
    await waitFor(() => expect((editBtn as HTMLButtonElement).disabled).toBe(false));
    await user.click(editBtn);
    const todayDialog = await screen.findByRole('dialog', { name: '每日计划' });
    const todayNewInput = within(todayDialog).getByLabelText('今日新词目标') as HTMLInputElement;
    await waitFor(() => expect(todayNewInput.disabled).toBe(false));

    // Uncommitted today draft = 15
    fireEvent.change(todayNewInput, { target: { value: '15' } });

    // Peer saves default targets 55/190/25 without applying to today
    await defaultPlanSvc.saveDefaultDailyPlan(
      {
        defaultTargets: { newWordTarget: 55, reviewTarget: 190, spellingTarget: 25 },
        applyToToday: false,
        expectedStudyDate: '2028-02-28',
        expectedDefaultTargets: null,
      },
      0,
    );

    // Foreground refresh on today's editor keeps uncommitted draft '15' and does NOT overwrite defaultDailyTargets on save
    fireEvent.focus(window);
    expect(todayNewInput.value).toBe('15');
    await user.click(within(todayDialog).getByRole('button', { name: '保存计划' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '每日计划' })).toBeNull());

    expect((await getDailyRecallPlan()).targets.newWordTarget).toBe(15);
    expect((await getSettings()).defaultDailyTargets).toEqual({
      newWordTarget: 55,
      reviewTarget: 190,
      spellingTarget: 25,
    });
  });
});
