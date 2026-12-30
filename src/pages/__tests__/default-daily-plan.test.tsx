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
import { getSettings, updateSettings } from '../../services/settings';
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

  it('DF-1..DF-7, DF-12, DF-14: 写后核对真实比对（DPX-13/单字段/三字段/应用今天他页改/不应用他页改/无关设置/20-100-0与null区分/核对后前台刷新/无写入）', async () => {
    function deferred<T = void>() {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((res) => {
        resolve = res;
      });
      return { promise, resolve };
    }

    const user = userEvent.setup();
    renderApp('/settings');
    const { dialog, newInput, reviewInput, spellingInput, applyCheckbox } = await openDefaultPlanDialog(user);
    const saveBtn = within(dialog).getByRole('button', { name: '保存默认计划' });
    const realGet = defaultPlanSvc.getDefaultDailyPlan;

    // DF-14: No-op reset when already system default -> accurate no-change feedback, ZERO writes
    const snapBeforeNoop = await snapshotAll16();
    const saveSpyNoop = vi.spyOn(defaultPlanSvc, 'saveDefaultDailyPlan');
    await user.click(within(dialog).getByRole('button', { name: '恢复系统默认值' }));
    await within(dialog).findByText(/当前已是系统默认值（20 \/ 100 \/ 0），无需修改/);
    expect(saveSpyNoop).not.toHaveBeenCalled();
    expect(await snapshotAll16()).toEqual(snapBeforeNoop);
    saveSpyNoop.mockRestore();

    // DF-1 & DF-3 (original DPX-13): commit 55 -> post-commit read hangs -> peer modifies all 3 fields to 99/299/49 ->
    // MUST NOT show green "已保存", MUST show alert describing external change while inputs reflect 99/299/49!
    const writeSpy1 = vi.spyOn(defaultPlanSvc, 'saveDefaultDailyPlan');
    const entered1 = deferred();
    const gate1 = deferred();
    const getSpy1 = vi.spyOn(defaultPlanSvc, 'getDefaultDailyPlan').mockImplementationOnce(async () => {
      entered1.resolve();
      await gate1.promise;
      return realGet();
    });
    fireEvent.change(newInput, { target: { value: '55' } });
    const click1 = user.click(saveBtn);
    await entered1.promise;
    await defaultPlanSvc.saveDefaultDailyPlan(
      {
        defaultTargets: { newWordTarget: 99, reviewTarget: 299, spellingTarget: 49 },
        applyToToday: false,
        expectedStudyDate: '2028-02-28',
      },
      0,
    );
    gate1.resolve();
    await click1;
    getSpy1.mockRestore();

    const alert1 = await within(dialog).findByRole('alert');
    expect(alert1.textContent).toContain('此前修改已提交，但每日默认计划随后发生变化，当前显示最新设置。');
    expect(within(dialog).queryByText(/已保存每日默认计划/)).toBeNull();
    expect(newInput.value).toBe('99');
    expect(reviewInput.value).toBe('299');
    expect(spellingInput.value).toBe('49');
    expect(writeSpy1).toHaveBeenCalledTimes(2); // 1 UI write + 1 peer write
    writeSpy1.mockRestore();

    // DF-2: Peer modifies ONLY 1 field (spellingTarget) during post-commit read -> still detected as changed!
    const entered2 = deferred();
    const gate2 = deferred();
    const getSpy2 = vi.spyOn(defaultPlanSvc, 'getDefaultDailyPlan').mockImplementationOnce(async () => {
      entered2.resolve();
      await gate2.promise;
      return realGet();
    });
    fireEvent.change(newInput, { target: { value: '60' } });
    const click2 = user.click(saveBtn);
    await entered2.promise;
    await defaultPlanSvc.saveDefaultDailyPlan(
      {
        defaultTargets: { newWordTarget: 60, reviewTarget: 299, spellingTarget: 51 },
        applyToToday: false,
        expectedStudyDate: '2028-02-28',
      },
      0,
    );
    gate2.resolve();
    await click2;
    getSpy2.mockRestore();
    expect((await within(dialog).findByRole('alert')).textContent).toContain(
      '此前修改已提交，但每日默认计划随后发生变化，当前显示最新设置。',
    );
    expect(spellingInput.value).toBe('51');

    // DF-4: applyToToday=true, default matches, but peer overwrites today's plan -> accurate warning!
    const entered4 = deferred();
    const gate4 = deferred();
    const getSpy4 = vi.spyOn(defaultPlanSvc, 'getDefaultDailyPlan').mockImplementationOnce(async () => {
      entered4.resolve();
      await gate4.promise;
      return realGet();
    });
    await user.click(applyCheckbox);
    fireEvent.change(newInput, { target: { value: '42' } });
    const click4 = user.click(saveBtn);
    await entered4.promise;
    await updateDailyRecallPlan({ newWordTarget: 15, reviewTarget: 80 }, '2028-02-28', 0);
    gate4.resolve();
    await click4;
    getSpy4.mockRestore();
    expect((await within(dialog).findByRole('alert')).textContent).toContain(
      '默认计划已保存，今日计划随后发生变化，当前显示最新设置。',
    );

    // DF-5: applyToToday=false, default matches, peer modifies today's plan -> does NOT falsely fail default and does NOT claim "今日计划保持不变"!
    const entered5 = deferred();
    const gate5 = deferred();
    const getSpy5 = vi.spyOn(defaultPlanSvc, 'getDefaultDailyPlan').mockImplementationOnce(async () => {
      entered5.resolve();
      await gate5.promise;
      return realGet();
    });
    expect(applyCheckbox.checked).toBe(false);
    fireEvent.change(newInput, { target: { value: '43' } });
    const click5 = user.click(saveBtn);
    await entered5.promise;
    await updateDailyRecallPlan({ newWordTarget: 18, reviewTarget: 85 }, '2028-02-28', 0);
    gate5.resolve();
    await click5;
    getSpy5.mockRestore();
    const status5 = await within(dialog).findByRole('status');
    expect(status5.textContent).toContain('已保存每日默认计划');
    expect(status5.textContent).toContain('今日计划另有更新');
    expect(status5.textContent).not.toContain('今日计划保持不变');

    // DF-6: Only unrelated setting (theme) changes during post-commit read -> still confirmed saved cleanly!
    const entered6 = deferred();
    const gate6 = deferred();
    const getSpy6 = vi.spyOn(defaultPlanSvc, 'getDefaultDailyPlan').mockImplementationOnce(async () => {
      entered6.resolve();
      await gate6.promise;
      return realGet();
    });
    fireEvent.change(newInput, { target: { value: '44' } });
    const click6 = user.click(saveBtn);
    await entered6.promise;
    await updateSettings({ theme: 'dark' }, 0);
    gate6.resolve();
    await click6;
    getSpy6.mockRestore();
    expect((await within(dialog).findByRole('status')).textContent).toContain('已保存每日默认计划，今日计划保持不变');

    // DF-12: After verified success, peer modifies defaults and foreground refresh fires -> stale green notice updates to alert!
    await defaultPlanSvc.saveDefaultDailyPlan(
      {
        defaultTargets: { newWordTarget: 77, reviewTarget: 177, spellingTarget: 17 },
        applyToToday: false,
        expectedStudyDate: '2028-02-28',
      },
      0,
    );
    fireEvent.focus(window);
    await waitFor(() => {
      expect(within(dialog).getByRole('alert').textContent).toContain(
        '此前修改已提交，但每日默认计划随后发生变化，当前显示最新设置。',
      );
    });
    expect(newInput.value).toBe('77');

    // DF-7: Distinguish explicit 20/100/0 from system default null!
    // User explicitly saves 20/100/0 while peer resets to null during post-commit read -> MUST report external change!
    const entered7 = deferred();
    const gate7 = deferred();
    const getSpy7 = vi.spyOn(defaultPlanSvc, 'getDefaultDailyPlan').mockImplementationOnce(async () => {
      entered7.resolve();
      await gate7.promise;
      return realGet();
    });
    fireEvent.change(newInput, { target: { value: '20' } });
    fireEvent.change(reviewInput, { target: { value: '100' } });
    fireEvent.change(spellingInput, { target: { value: '0' } });
    const click7 = user.click(saveBtn);
    await entered7.promise;
    await defaultPlanSvc.saveDefaultDailyPlan(
      {
        defaultTargets: null,
        applyToToday: false,
        expectedStudyDate: '2028-02-28',
      },
      0,
    );
    gate7.resolve();
    await click7;
    getSpy7.mockRestore();
    expect((await within(dialog).findByRole('alert')).textContent).toContain(
      '此前修改已提交，但每日默认计划随后发生变化，当前显示最新设置。',
    );
    expect((await getSettings()).defaultDailyTargets).toBeNull();
  });

  it('DF-8..DF-11, DF-13: 首次写后读失败、手动重核期他页再改、核对期跨日、代次不可用后完整恢复与关闭重开迟到读隔离', async () => {
    function deferred<T = void>() {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((res) => {
        resolve = res;
      });
      return { promise, resolve };
    }

    const user = userEvent.setup();
    renderApp('/settings');
    const first = await openDefaultPlanDialog(user);
    const saveBtn = within(first.dialog).getByRole('button', { name: '保存默认计划' });
    const realGet = defaultPlanSvc.getDefaultDailyPlan;

    // DF-8 & DF-9: First post-commit read fails -> manual recheck in flight while peer modifies defaults ->
    // zero duplicate writes and accurate divergence alert!
    const writeSpy = vi.spyOn(defaultPlanSvc, 'saveDefaultDailyPlan');
    const recheckEntered = deferred();
    const recheckGate = deferred();
    const getSpy = vi
      .spyOn(defaultPlanSvc, 'getDefaultDailyPlan')
      .mockRejectedValueOnce(new Error('first post-commit read fail'))
      .mockImplementationOnce(async () => {
        recheckEntered.resolve();
        await recheckGate.promise;
        return realGet();
      });

    fireEvent.change(first.newInput, { target: { value: '52' } });
    await user.click(saveBtn);
    await within(first.dialog).findByText(/设置已经提交，但暂时无法核对最新状态/);
    expect(writeSpy).toHaveBeenCalledTimes(1);

    const recheckClick = user.click(within(first.dialog).getByRole('button', { name: '重新核对' }));
    await recheckEntered.promise;
    // Peer overwrites default while manual recheck is pending
    await defaultPlanSvc.saveDefaultDailyPlan(
      {
        defaultTargets: { newWordTarget: 88, reviewTarget: 188, spellingTarget: 18 },
        applyToToday: false,
        expectedStudyDate: '2028-02-28',
      },
      0,
    );
    recheckGate.resolve();
    await recheckClick;
    getSpy.mockRestore();
    expect(writeSpy).toHaveBeenCalledTimes(2); // 1 UI + 1 peer, ZERO duplicate UI writes!
    expect((await within(first.dialog).findByText(/此前修改已提交，但每日默认计划随后发生变化/)).textContent).toBeTruthy();
    expect(first.newInput.value).toBe('88');
    writeSpy.mockRestore();

    // DF-10: Study date rolls over during post-commit verify -> distinguishes commit studyDate (02-28) vs new studyDate (02-29)
    const entered10 = deferred();
    const gate10 = deferred();
    const getSpy10 = vi.spyOn(defaultPlanSvc, 'getDefaultDailyPlan').mockImplementationOnce(async () => {
      entered10.resolve();
      await gate10.promise;
      return realGet();
    });
    fireEvent.change(first.newInput, { target: { value: '58' } });
    const click10 = user.click(saveBtn);
    await entered10.promise;
    vi.setSystemTime(new Date(2028, 1, 29, 10, 0, 0)); // rolls over to 2028-02-29!
    gate10.resolve();
    await click10;
    getSpy10.mockRestore();
    const status10 = await within(first.dialog).findByRole('status');
    expect(status10.textContent).toContain('2028-02-28');
    expect(status10.textContent).toContain('2028-02-29');

    // DF-13: Close and reopen while slow read from previous open is still pending -> late read must NOT pollute reopened editor!
    const lateReadEntered = deferred();
    const lateReadGate = deferred();
    const getSpy13 = vi.spyOn(defaultPlanSvc, 'getDefaultDailyPlan').mockImplementationOnce(async () => {
      lateReadEntered.resolve();
      await lateReadGate.promise;
      return {
        studyDate: '2028-02-28',
        generation: 0,
        defaultTargets: { newWordTarget: 999, reviewTarget: 999, spellingTarget: 999 },
        effectiveDefaultTargets: { newWordTarget: 999, reviewTarget: 999, spellingTarget: 999 },
        todayTargets: { newWordTarget: 999, reviewTarget: 999, spellingTarget: 999 },
        hasTodayOverride: true,
      };
    });
    fireEvent.focus(window);
    await lateReadEntered.promise;
    // Close first dialog and reopen a fresh second dialog
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '每日默认计划' })).toBeNull());
    const reopened = await openDefaultPlanDialog(user);
    expect(reopened.newInput.value).toBe('58');
    expect(reopened.applyCheckbox.checked).toBe(false);
    // Resolve stale read from closed first dialog
    await act(async () => {
      lateReadGate.resolve();
    });
    expect(reopened.newInput.value).toBe('58');
    getSpy13.mockRestore();

    // DF-11: generation-unavailable during post-commit verify (strictly read-only, never misreports restored),
    // followed by real silent restore -> manual recheck transitions to highest-priority generation-changed terminal state!
    const restore = await prepareSilentRestore();
    const writeSpy11 = vi.spyOn(defaultPlanSvc, 'saveDefaultDailyPlan');
    const getSpy11 = vi
      .spyOn(defaultPlanSvc, 'getDefaultDailyPlan')
      .mockRejectedValueOnce(new DataGenerationError('generation-unavailable'))
      .mockImplementation(realGet);
    fireEvent.change(reopened.newInput, { target: { value: '63' } });
    await user.click(within(reopened.dialog).getByRole('button', { name: '保存默认计划' }));
    await within(reopened.dialog).findByText(/设置已经提交，但暂时无法核对最新状态/);
    expect(within(reopened.dialog).queryByText(/数据已恢复/)).toBeNull();
    expect(writeSpy11).toHaveBeenCalledTimes(1);

    await restore();
    const afterRestoreSnap = await snapshotAll16();
    await user.click(within(reopened.dialog).getByRole('button', { name: '重新核对' }));
    await within(reopened.dialog).findByText(/数据已恢复，旧操作未执行或已失效/);
    expect((within(reopened.dialog).getByRole('button', { name: '保存默认计划' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(writeSpy11).toHaveBeenCalledTimes(1); // ZERO duplicate writes!
    expect(await snapshotAll16()).toEqual(afterRestoreSnap);
    writeSpy11.mockRestore();
    getSpy11.mockRestore();
  });
});
