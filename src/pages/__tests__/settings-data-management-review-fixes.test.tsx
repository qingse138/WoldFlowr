// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { userTableNames } from '../../db/database';
import { db } from '../../db/instance';
import { hasAppWrites, trackAppWrite } from '../../lib/app-writes';
import {
  confirmBackupSaved,
  exportBackup,
  prepareRestore,
  restoreBackup,
} from '../../services/backup';
import { DataGenerationError, getDataGeneration } from '../../services/data-generation';
import { getSettings, updateSettings } from '../../services/settings';
import type { BackupFile, RestorePreparation } from '../../types/backup';
import { renderApp, resetDb } from './helpers';
import { dictionaryInitController } from './mock-dictionary-init';

vi.mock('../../services/dictionary-init', async () => {
  const mod = await import('./mock-dictionary-init');
  return mod.dictionaryInitMock;
});

const appUpdateMock = vi.hoisted(() => ({
  state: {
    supported: true,
    online: true,
    shellReady: true,
    fallbackBuild: null as string | null,
    pending: true,
    deferred: false,
    checking: 'idle' as 'idle' | 'checking' | 'current' | 'failed',
    applying: false,
    error: null as string | null,
  },
  listeners: new Set<() => void>(),
  applyAppUpdate: vi.fn(async () => {}),
  checkAppUpdate: vi.fn(async () => {}),
  deferAppUpdate: vi.fn(() => {}),
}));

vi.mock('../../services/app-updates', () => ({
  startAppUpdates: () => () => {},
  getAppUpdateState: () => appUpdateMock.state,
  subscribeAppUpdates: (listener: () => void) => {
    appUpdateMock.listeners.add(listener);
    return () => {
      appUpdateMock.listeners.delete(listener);
    };
  },
  applyAppUpdate: (...args: unknown[]) => appUpdateMock.applyAppUpdate(...(args as [])),
  checkAppUpdate: (...args: unknown[]) => appUpdateMock.checkAppUpdate(...(args as [])),
  deferAppUpdate: (...args: unknown[]) => appUpdateMock.deferAppUpdate(...(args as [])),
}));

const backupOverrides = vi.hoisted(() => ({
  exportBackup: null as null | typeof exportBackup,
  confirmBackupSaved: null as null | typeof confirmBackupSaved,
  prepareRestore: null as null | typeof prepareRestore,
  restoreBackup: null as null | typeof restoreBackup,
  actualConfirmBackupSaved: null as null | typeof confirmBackupSaved,
}));

vi.mock('../../services/backup', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/backup')>();
  backupOverrides.actualConfirmBackupSaved = actual.confirmBackupSaved;
  return {
    ...actual,
    exportBackup: (...args: Parameters<typeof actual.exportBackup>) =>
      (backupOverrides.exportBackup ?? actual.exportBackup)(...args),
    confirmBackupSaved: (...args: Parameters<typeof actual.confirmBackupSaved>) =>
      (backupOverrides.confirmBackupSaved ?? actual.confirmBackupSaved)(...args),
    prepareRestore: (...args: Parameters<typeof actual.prepareRestore>) =>
      (backupOverrides.prepareRestore ?? actual.prepareRestore)(...args),
    restoreBackup: (...args: Parameters<typeof actual.restoreBackup>) =>
      (backupOverrides.restoreBackup ?? actual.restoreBackup)(...args),
  };
});

async function snapshotAllTables() {
  const entries = await Promise.all(
    userTableNames.map(async (name) => [name, await db[name].toArray()] as const),
  );
  return {
    generation: await getDataGeneration(),
    tables: Object.fromEntries(entries),
  };
}

function makeDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('PR #23 独立审查定向修复回归测试（P2-1 / P3-1 / P3-2 / P3-3）', () => {
  const origCanShare = Object.getOwnPropertyDescriptor(navigator, 'canShare');
  const origShare = Object.getOwnPropertyDescriptor(navigator, 'share');
  const origStorage = Object.getOwnPropertyDescriptor(navigator, 'storage');
  const origCreateObjectURL = URL.createObjectURL;
  const origRevokeObjectURL = URL.revokeObjectURL;

  beforeEach(async () => {
    await resetDb();
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: 'ecdict-v1-review' },
      progress: {
        phase: 'ready',
        version: 'ecdict-v1-review',
        activeVersion: 'ecdict-v1-review',
        totalEntries: 38243,
        completedEntries: 38243,
        totalShards: 8,
        completedShards: 8,
        shardId: null,
        attempt: null,
      },
    });
    backupOverrides.exportBackup = null;
    backupOverrides.confirmBackupSaved = null;
    backupOverrides.prepareRestore = null;
    backupOverrides.restoreBackup = null;
    appUpdateMock.state = {
      supported: true,
      online: true,
      shellReady: true,
      fallbackBuild: null,
      pending: true,
      deferred: false,
      checking: 'idle',
      applying: false,
      error: null,
    };
    appUpdateMock.applyAppUpdate.mockReset();
    appUpdateMock.applyAppUpdate.mockResolvedValue(undefined);
    URL.createObjectURL = vi.fn(() => 'blob:mock-review-fix');
    URL.revokeObjectURL = vi.fn();
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => false });
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: {
        persisted: vi.fn(async () => false),
        persist: vi.fn(async () => true),
      },
    });
    window.scrollTo = vi.fn();
  });

  afterEach(() => {
    cleanup();
    backupOverrides.exportBackup = null;
    backupOverrides.confirmBackupSaved = null;
    backupOverrides.prepareRestore = null;
    backupOverrides.restoreBackup = null;
    if (origCanShare) Object.defineProperty(navigator, 'canShare', origCanShare);
    if (origShare) Object.defineProperty(navigator, 'share', origShare);
    if (origStorage) Object.defineProperty(navigator, 'storage', origStorage);
    URL.createObjectURL = origCreateObjectURL;
    URL.revokeObjectURL = origRevokeObjectURL;
    vi.restoreAllMocks();
  });

  describe('P2-1（CE-1）：备份提醒间隔草稿恢复原值不覆盖他页修改', () => {
    it('CE-1a：7→14→7 后退出脏草稿，他页改为 30 时自动跟随 30 且零写入', async () => {
      const user = userEvent.setup();
      renderApp('/settings?panel=backup');
      const panel = within(await screen.findByRole('region', { name: '数据备份与恢复' }));
      const input = (await panel.findByLabelText('备份提醒间隔（天）')) as HTMLInputElement;
      const saveBtn = panel.getByRole('button', { name: '保存提醒间隔' }) as HTMLButtonElement;

      await waitFor(() => expect(input.value).toBe('7'));
      expect(saveBtn.disabled).toBe(true);

      // 7 -> 14
      await user.clear(input);
      await user.type(input, '14');
      expect(input.value).toBe('14');
      expect(saveBtn.disabled).toBe(false);

      // 14 -> 7（恢复原值立即退出脏草稿）
      await user.clear(input);
      await user.type(input, '7');
      expect(input.value).toBe('7');
      expect(saveBtn.disabled).toBe(true);
      expect(panel.queryByRole('button', { name: '取消' })).toBeNull();

      // 他页将 backupReminderDays 改为 30
      await updateSettings({ backupReminderDays: 30 }, await getDataGeneration());
      const afterPeer = await snapshotAllTables();

      // 本页自动跟随 30，保存按钮保持禁用，数据库保持 30 不被覆盖
      await waitFor(() => expect(input.value).toBe('30'));
      expect(saveBtn.disabled).toBe(true);
      expect(panel.queryByText(/其他页面已将提醒间隔更新/)).toBeNull();
      expect(await snapshotAllTables()).toEqual(afterPeer);
    });

    it('CE-1b & CE-1d：7→14 期间他页改为 30，保留真实草稿 14，再改草稿/改旧值/取消/改匹配 30 行为正确', async () => {
      const user = userEvent.setup();
      renderApp('/settings?panel=backup');
      const panel = within(await screen.findByRole('region', { name: '数据备份与恢复' }));
      const input = (await panel.findByLabelText('备份提醒间隔（天）')) as HTMLInputElement;
      const saveBtn = panel.getByRole('button', { name: '保存提醒间隔' }) as HTMLButtonElement;

      await waitFor(() => expect(input.value).toBe('7'));

      // 7 -> 14
      await user.clear(input);
      await user.type(input, '14');

      // 他页改为 30 -> 真实草稿 14 保留，并显示冲突提示
      await updateSettings({ backupReminderDays: 30 }, await getDataGeneration());
      expect(await panel.findByText(/其他页面已将提醒间隔更新为每 30 天/)).toBeTruthy();
      expect(input.value).toBe('14');
      expect(saveBtn.disabled).toBe(false);

      // 改回旧原值 7（与当前持久化 30 不同）-> 仍视为脏草稿且保留冲突提示
      await user.clear(input);
      await user.type(input, '7');
      expect(input.value).toBe('7');
      expect(saveBtn.disabled).toBe(false);
      expect(panel.getByText(/其他页面已将提醒间隔更新为每 30 天/)).toBeTruthy();

      // 改为 21 -> 仍保留冲突提示
      await user.clear(input);
      await user.type(input, '21');
      expect(input.value).toBe('21');
      expect(panel.getByText(/其他页面已将提醒间隔更新为每 30 天/)).toBeTruthy();

      // 改为当前最新持久化值 30 -> 解决冲突并退出脏草稿，零写入
      const beforeMatch = await snapshotAllTables();
      await user.clear(input);
      await user.type(input, '30');
      expect(input.value).toBe('30');
      expect(saveBtn.disabled).toBe(true);
      expect(panel.queryByText(/其他页面已将提醒间隔更新/)).toBeNull();
      expect(await snapshotAllTables()).toEqual(beforeMatch);

      // 再次编辑为 45 后点击取消 -> 恢复最新持久化值 30
      await user.clear(input);
      await user.type(input, '45');
      expect(input.value).toBe('45');
      await user.click(panel.getByRole('button', { name: '取消' }));
      expect(input.value).toBe('30');
      expect(saveBtn.disabled).toBe(true);
      expect((await getSettings()).backupReminderDays).toBe(30);
    });

    it('CE-1c：空值、非法输入、前导零恢复原值及无修改保存均零写入', async () => {
      const user = userEvent.setup();
      renderApp('/settings?panel=backup');
      const panel = within(await screen.findByRole('region', { name: '数据备份与恢复' }));
      const input = (await panel.findByLabelText('备份提醒间隔（天）')) as HTMLInputElement;
      const saveBtn = panel.getByRole('button', { name: '保存提醒间隔' }) as HTMLButtonElement;

      await waitFor(() => expect(input.value).toBe('7'));
      const baseline = await snapshotAllTables();

      // 前导零 07 按数值语义等同于原值 7 -> 立即退出脏草稿，不得产生虚假修改
      fireEvent.change(input, { target: { value: '07' } });
      expect(saveBtn.disabled).toBe(true);
      expect(input.value).toBe('7');

      // 空值保留草稿，提交校验报错且零写入
      await user.clear(input);
      expect(saveBtn.disabled).toBe(false);
      await user.click(saveBtn);
      expect(await panel.findByText('请输入大于 0 的整数天数。')).toBeTruthy();

      // 0 和负数均被拒绝且零写入
      fireEvent.change(input, { target: { value: '0' } });
      await user.click(saveBtn);
      expect(await panel.findByText('请输入大于 0 的整数天数。')).toBeTruthy();

      fireEvent.change(input, { target: { value: '-5' } });
      await user.click(saveBtn);
      expect(await panel.findByText('请输入大于 0 的整数天数。')).toBeTruthy();

      // 后台他页改为 12 时，当前无效输入草稿不被静默覆盖
      await updateSettings({ backupReminderDays: 12 }, await getDataGeneration());
      expect(await panel.findByText(/其他页面已将提醒间隔更新为每 12 天/)).toBeTruthy();
      expect(input.value).toBe('-5');

      // 恢复到新的有效值 12 -> 立即退出脏草稿，数据库保持 12 零额外写入
      const afterPeer = await snapshotAllTables();
      fireEvent.change(input, { target: { value: '12' } });
      expect(saveBtn.disabled).toBe(true);
      expect(await snapshotAllTables()).toEqual(afterPeer);
      expect((await getSettings()).backupReminderDays).toBe(12);
      expect(baseline.tables.wordbooks).toEqual(afterPeer.tables.wordbooks);
    });

    it('CE-1e：无广播完整恢复后旧页面不得提交提醒设置且进入锁定态', async () => {
      const user = userEvent.setup();
      renderApp('/settings?panel=backup');
      const panel = within(await screen.findByRole('region', { name: '数据备份与恢复' }));
      const input = (await panel.findByLabelText('备份提醒间隔（天）')) as HTMLInputElement;
      const saveBtn = panel.getByRole('button', { name: '保存提醒间隔' }) as HTMLButtonElement;

      await waitFor(() => expect(input.value).toBe('7'));

      // 模拟无广播推进持久代次（等同于他页完成完整恢复）
      await db.runtimeState.put({ id: 'generation', value: (await getDataGeneration()) + 1 });
      const afterRestore = await snapshotAllTables();

      await user.clear(input);
      await user.type(input, '19');
      await user.click(saveBtn);

      expect(await panel.findByRole('alert')).toBeTruthy();
      expect(panel.getByText(/当前页面持有的旧数据代次已失效/)).toBeTruthy();
      expect(saveBtn.disabled).toBe(true);
      expect(input.disabled).toBe(true);
      expect(await snapshotAllTables()).toEqual(afterRestore);
      expect((await getSettings()).backupReminderDays).toBe(7);
    });
  });

  describe('P3-1（CE-7）：更新确认框打开后新增在途写操作保护', () => {
    it('CE-7a / 7c / 7d：打开确认框后新增写操作禁用确认但允许安全取消，写操作成功或失败结算后恢复确认', async () => {
      const user = userEvent.setup();
      renderApp('/settings?panel=about');

      const openBtn = await screen.findByRole('button', { name: '立即更新' });
      await user.click(openBtn);
      const dialog = await screen.findByRole('dialog', { name: '确认更新 WordFlow' });
      const confirmBtn = within(dialog).getByRole('button', { name: '已保存，更新' }) as HTMLButtonElement;
      const cancelBtn = within(dialog).getByRole('button', { name: '返回' }) as HTMLButtonElement;
      expect(confirmBtn.disabled).toBe(false);

      // CE-7a：确认框已打开后新增挂起写操作 -> 确认按钮禁用且展示提示，确认框不提前关闭
      const write1 = makeDeferred<void>();
      const pending1 = trackAppWrite(() => write1.promise)();
      await waitFor(() => expect(confirmBtn.disabled).toBe(true));
      expect(within(dialog).getByText(/正在执行保存、导入或恢复操作，请等待完成后再确认更新/)).toBeTruthy();

      // CE-7d：等待期间「返回」按钮保持可用，Escape 可安全退出确认框
      expect(cancelBtn.disabled).toBe(false);
      await user.keyboard('{Escape}');
      expect(screen.queryByRole('dialog', { name: '确认更新 WordFlow' })).toBeNull();
      expect(appUpdateMock.applyAppUpdate).not.toHaveBeenCalled();

      // 结算第一个写操作（失败结算也能正确恢复状态）
      write1.reject(new Error('write failed'));
      await expect(pending1).rejects.toThrow('write failed');
      await waitFor(() => expect(hasAppWrites()).toBe(false));

      // 重新打开确认框，再挂起第二个写操作并成功结算 -> CE-7c 恢复确认能力
      await user.click(screen.getByRole('button', { name: '立即更新' }));
      const dialog2 = await screen.findByRole('dialog', { name: '确认更新 WordFlow' });
      const confirmBtn2 = within(dialog2).getByRole('button', { name: '已保存，更新' }) as HTMLButtonElement;
      const write2 = makeDeferred<void>();
      const pending2 = trackAppWrite(() => write2.promise)();
      await waitFor(() => expect(confirmBtn2.disabled).toBe(true));

      write2.resolve();
      await pending2;
      await waitFor(() => expect(confirmBtn2.disabled).toBe(false));
      expect(within(dialog2).queryByText(/正在执行保存、导入或恢复操作/)).toBeNull();

      await user.click(confirmBtn2);
      expect(appUpdateMock.applyAppUpdate).toHaveBeenCalledTimes(1);
    });

    it('CE-7b & CE-7e：同事件循环新增写操作点击确认零调用且不关弹窗；重复点击仅安装一次', async () => {
      const user = userEvent.setup();
      const applyDeferred = makeDeferred<void>();
      appUpdateMock.applyAppUpdate.mockImplementation(() => applyDeferred.promise);

      renderApp('/settings?panel=about');
      await user.click(await screen.findByRole('button', { name: '立即更新' }));
      const dialog = await screen.findByRole('dialog', { name: '确认更新 WordFlow' });
      const confirmBtn = within(dialog).getByRole('button', { name: '已保存，更新' }) as HTMLButtonElement;

      // CE-7b：同一同步事件循环中启动 trackAppWrite 并立刻点击确认按钮（尚未重渲染）
      const write = makeDeferred<void>();
      let pendingWrite!: Promise<void>;
      act(() => {
        pendingWrite = trackAppWrite(() => write.promise)();
        fireEvent.click(confirmBtn);
      });
      expect(appUpdateMock.applyAppUpdate).not.toHaveBeenCalled();
      expect(screen.getByRole('dialog', { name: '确认更新 WordFlow' })).toBeTruthy();

      // 释放写操作后连续两次同步点击确认 -> CE-7e 仅调用一次 applyAppUpdate
      write.resolve();
      await pendingWrite;
      await waitFor(() => expect(confirmBtn.disabled).toBe(false));

      act(() => {
        fireEvent.click(confirmBtn);
        fireEvent.click(confirmBtn);
      });
      expect(appUpdateMock.applyAppUpdate).toHaveBeenCalledTimes(1);
      applyDeferred.resolve();
      await applyDeferred.promise;
    });
  });

  describe('P3-2（CE-6）：精确区分 generation-changed、generation-unavailable 与普通存储故障', () => {
    it('CE-6a / 6b / 6c / 6d / 6e：两类代次异常提示无矛盾且均禁写，普通错误不误报，syncWarning 保留', async () => {
      const user = userEvent.setup();
      const realFile = await exportBackup();
      const makeGoodFile = () => {
        const f = new File([realFile.text], 'good.json', { type: 'application/json' });
        Object.defineProperty(f, 'text', { value: async () => realFile.text });
        return f;
      };
      const baseline = await snapshotAllTables();

      // CE-6b：generation-unavailable 准确引导关闭旧页/更新重试，绝不宣称「旧数据代次已失效」
      backupOverrides.prepareRestore = vi
        .fn()
        .mockRejectedValueOnce(new DataGenerationError('generation-unavailable'));
      renderApp('/settings?panel=backup');
      let panel = within(await screen.findByRole('region', { name: '数据备份与恢复' }));
      fireEvent.change(panel.getByLabelText('备份文件'), { target: { files: [makeGoodFile()] } });
      await user.click(await panel.findByRole('button', { name: '生成恢复前保护备份' }));

      expect(await panel.findByRole('alert')).toBeTruthy();
      expect(panel.getByRole('alert').textContent).toContain('无法确认本地数据代次');
      expect(panel.getByText(/当前无法确认本地数据代次，暂不允许执行备份确认、恢复或设置写入/)).toBeTruthy();
      expect(panel.queryByText(/旧数据代次已失效/)).toBeNull();
      expect((panel.getByRole('button', { name: '完整备份' }) as HTMLButtonElement).disabled).toBe(true);
      expect((panel.getByRole('button', { name: '选择备份文件恢复' }) as HTMLButtonElement).disabled).toBe(true);
      expect(await snapshotAllTables()).toEqual(baseline);

      // CE-6a：generation-changed 正确提示已恢复/旧代次失效并锁定
      cleanup();
      backupOverrides.prepareRestore = vi
        .fn()
        .mockRejectedValueOnce(new DataGenerationError('generation-changed'));
      renderApp('/settings?panel=backup');
      panel = within(await screen.findByRole('region', { name: '数据备份与恢复' }));
      fireEvent.change(panel.getByLabelText('备份文件'), { target: { files: [makeGoodFile()] } });
      await user.click(await panel.findByRole('button', { name: '生成恢复前保护备份' }));

      expect(await panel.findByRole('alert')).toBeTruthy();
      expect(panel.getByRole('alert').textContent).toContain('数据已恢复，旧操作未执行');
      expect(panel.getByText(/当前页面持有的旧数据代次已失效/)).toBeTruthy();
      expect(panel.queryByText(/当前无法确认本地数据代次/)).toBeNull();
      expect((panel.getByRole('button', { name: '完整备份' }) as HTMLButtonElement).disabled).toBe(true);
      expect(await snapshotAllTables()).toEqual(baseline);

      // CE-6c：普通存储异常不误报代次变化，也不进入代次锁定
      cleanup();
      backupOverrides.prepareRestore = vi.fn().mockRejectedValueOnce(new DOMException('QuotaExceeded', 'QuotaExceededError'));
      renderApp('/settings?panel=backup');
      panel = within(await screen.findByRole('region', { name: '数据备份与恢复' }));
      fireEvent.change(panel.getByLabelText('备份文件'), { target: { files: [makeGoodFile()] } });
      await user.click(await panel.findByRole('button', { name: '生成恢复前保护备份' }));

      expect(await panel.findByText('无法生成当前数据的保护备份，请重试。')).toBeTruthy();
      expect(panel.queryByText(/旧数据代次已失效/)).toBeNull();
      expect(panel.queryByText(/当前无法确认本地数据代次/)).toBeNull();
      expect((panel.getByRole('button', { name: '完整备份' }) as HTMLButtonElement).disabled).toBe(false);
      expect(await snapshotAllTables()).toEqual(baseline);

      // CE-6e：恢复成功且 syncWarning 为 true 仍明确提示恢复已完成且不诱导重复恢复
      backupOverrides.prepareRestore = null;
      backupOverrides.restoreBackup = vi.fn().mockResolvedValueOnce({ status: 'restored', syncWarning: true });
      await user.click(panel.getByRole('button', { name: '生成恢复前保护备份' }));
      await user.click(await panel.findByRole('button', { name: '保存备份文件' }));
      await user.click(await panel.findByRole('button', { name: '我已保存保护备份' }));
      const dialog = await screen.findByRole('dialog', { name: '确认全量替换当前数据' });
      await user.click(within(dialog).getByRole('button', { name: '确认替换并恢复' }));
      expect(await panel.findByText(/备份已恢复，数据已成功提交.*无需重复执行恢复/)).toBeTruthy();
    });
  });

  describe('P3-3（CE-2）：普通备份身份与异步回调防御性加固', () => {
    it('CE-2a / 2b / 2g：同名不同内容的两份备份绝不继承交付与确认资格，普通父组件重渲染保留交付状态', async () => {
      const user = userEvent.setup();
      const sameName = 'wordflow-backup-frozen.json';
      const frozenTime = 1_798_000_000_000;
      const file1: BackupFile = Object.freeze({ filename: sameName, text: '{"v":1}', exportedAt: frozenTime });
      const file2: BackupFile = Object.freeze({ filename: sameName, text: '{"v":2}', exportedAt: frozenTime });

      backupOverrides.exportBackup = vi.fn().mockResolvedValueOnce(file1).mockResolvedValueOnce(file2);
      const confirmSpy = vi.fn(async () => {});
      backupOverrides.confirmBackupSaved = confirmSpy;

      renderApp('/settings?panel=backup');
      const panel = within(await screen.findByRole('region', { name: '数据备份与恢复' }));

      // 生成第一份备份并交付
      await user.click(panel.getByRole('button', { name: '完整备份' }));
      await user.click(await panel.findByRole('button', { name: '保存备份文件' }));
      expect(await panel.findByRole('button', { name: '我已保存完整备份' })).toBeTruthy();

      // CE-2g：父组件普通重渲染（输入提醒间隔触发状态更新）不丢失当前有效交付状态
      const reminderInput = panel.getByLabelText('备份提醒间隔（天）');
      await user.clear(reminderInput);
      await user.type(reminderInput, '10');
      expect(panel.getByRole('button', { name: '我已保存完整备份' })).toBeTruthy();
      expect(panel.getByText(/已发起下载/)).toBeTruthy();

      // CE-2a & CE-2b：生成第二份同名但不同内容的备份 -> 绝不继承已交付状态与确认按钮
      await user.click(panel.getByRole('button', { name: '完整备份' }));
      await waitFor(() => {
        expect(panel.queryByRole('button', { name: '我已保存完整备份' })).toBeNull();
      });
      expect(panel.queryByText(/已发起下载/)).toBeNull();
      expect(confirmSpy).not.toHaveBeenCalled();

      // 交付第二份并确认 -> 传入的是 file2 而非 file1
      await user.click(panel.getByRole('button', { name: '保存备份文件' }));
      await user.click(await panel.findByRole('button', { name: '我已保存完整备份' }));
      expect(confirmSpy).toHaveBeenCalledWith(file2, true);
    });

    it('CE-2c & CE-2d：第一份分享挂起期间生成第二份，第一份迟到成功或迟到取消/失败均不污染第二份', async () => {
      const user = userEvent.setup();
      const sameName = 'wordflow-backup-race.json';
      const file1: BackupFile = Object.freeze({ filename: sameName, text: '{"id":1}', exportedAt: 1_798_000_000_000 });
      const file2: BackupFile = Object.freeze({ filename: sameName, text: '{"id":2}', exportedAt: 1_798_000_000_000 });
      const file3: BackupFile = Object.freeze({ filename: sameName, text: '{"id":3}', exportedAt: 1_798_000_000_000 });
      backupOverrides.exportBackup = vi
        .fn()
        .mockResolvedValueOnce(file1)
        .mockResolvedValueOnce(file2)
        .mockResolvedValueOnce(file3);

      const share1 = makeDeferred<void>();
      const share2 = makeDeferred<void>();
      const shareMock = vi
        .fn()
        .mockImplementationOnce(() => share1.promise)
        .mockImplementationOnce(() => share2.promise);
      Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true });
      Object.defineProperty(navigator, 'share', { configurable: true, value: shareMock });

      renderApp('/settings?panel=backup');
      const panel = within(await screen.findByRole('region', { name: '数据备份与恢复' }));

      // 1. 生成备份 1 并开始分享（挂起）
      await user.click(panel.getByRole('button', { name: '完整备份' }));
      await user.click(await panel.findByRole('button', { name: '保存备份文件' }));
      expect(shareMock).toHaveBeenCalledTimes(1);

      // 2. 在分享 1 挂起时生成备份 2
      await user.click(panel.getByRole('button', { name: '完整备份' }));
      expect(panel.queryByRole('button', { name: '我已保存完整备份' })).toBeNull();

      // CE-2c：分享 1 迟到成功 -> 绝不能让备份 2 变成已交付或显示确认按钮，且不更新 lastBackupAt
      await act(async () => {
        share1.resolve();
        await share1.promise;
      });
      expect(panel.queryByRole('button', { name: '我已保存完整备份' })).toBeNull();
      expect(panel.queryByText(/分享窗口已关闭/)).toBeNull();
      expect((await getSettings()).lastBackupAt).toBeNull();

      // 3. 备份 2 开始分享（挂起），期间生成备份 3，然后分享 2 迟到被取消 (AbortError)
      await user.click(panel.getByRole('button', { name: '保存备份文件' }));
      expect(shareMock).toHaveBeenCalledTimes(2);
      await user.click(panel.getByRole('button', { name: '完整备份' }));

      // CE-2d：分享 2 迟到取消/失败 -> 绝不污染备份 3（无过期提示、无改用下载、无确认按钮）
      await act(async () => {
        share2.reject(new DOMException('canceled', 'AbortError'));
        await share2.promise.catch(() => {});
      });
      expect(panel.queryByText(/分享已取消/)).toBeNull();
      expect(panel.queryByRole('button', { name: '改用下载' })).toBeNull();
      expect(panel.queryByRole('button', { name: '我已保存完整备份' })).toBeNull();
      expect((await getSettings()).lastBackupAt).toBeNull();
    });

    it('CE-2e：分享期间切换面板离页不污染新页面；已明确确认的合法写入卸载后继续完成', async () => {
      const user = userEvent.setup();
      const shareDeferred = makeDeferred<void>();
      Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true });
      Object.defineProperty(navigator, 'share', { configurable: true, value: vi.fn(() => shareDeferred.promise) });

      renderApp('/settings?panel=backup');
      const panel = within(await screen.findByRole('region', { name: '数据备份与恢复' }));

      await user.click(panel.getByRole('button', { name: '完整备份' }));
      await user.click(await panel.findByRole('button', { name: '保存备份文件' }));

      // 返回设置首页并切到外观面板（卸载 DataBackupSettings 与 BackupFileActions）
      await user.click(screen.getByRole('button', { name: '返回' }));
      await user.click(screen.getByRole('button', { name: /^外观/ }));
      expect(await screen.findByRole('region', { name: '外观设置' })).toBeTruthy();

      // 旧分享迟到成功 -> 不报错、不污染外观面板、不更新 lastBackupAt
      await act(async () => {
        shareDeferred.resolve();
        await shareDeferred.promise;
      });
      expect(screen.queryByText(/分享窗口已关闭/)).toBeNull();
      expect((await getSettings()).lastBackupAt).toBeNull();

      // 合法明确确认后的在途写入在组件卸载后不得被中断，并保持 trackAppWrite 保护
      cleanup();
      Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => false });
      const confirmGate = makeDeferred<void>();
      let completedWrite = false;
      backupOverrides.confirmBackupSaved = trackAppWrite(async (file: BackupFile, confirmed: true) => {
        await confirmGate.promise;
        await backupOverrides.actualConfirmBackupSaved!(file, confirmed);
        completedWrite = true;
      });

      const realFile = await exportBackup();
      backupOverrides.exportBackup = vi.fn().mockResolvedValueOnce(realFile);

      renderApp('/settings?panel=backup');
      const panel2 = within(await screen.findByRole('region', { name: '数据备份与恢复' }));
      await user.click(panel2.getByRole('button', { name: '完整备份' }));
      await user.click(await panel2.findByRole('button', { name: '保存备份文件' }));
      await user.click(await panel2.findByRole('button', { name: '我已保存完整备份' }));

      expect(hasAppWrites()).toBe(true);
      // 离开备份面板卸载组件
      await user.click(screen.getByRole('button', { name: '返回' }));
      expect(hasAppWrites()).toBe(true);

      confirmGate.resolve();
      await waitFor(() => expect(completedWrite).toBe(true));
      await waitFor(() => expect(hasAppWrites()).toBe(false));
    });

    it('CE-2f：保护备份连续过期两次且同名，每次均强制重新保存与确认', async () => {
      const user = userEvent.setup();
      const realFile = await exportBackup();
      const goodFile = new File([realFile.text], 'restore-source.json', { type: 'application/json' });
      Object.defineProperty(goodFile, 'text', { value: async () => realFile.text });

      const sameProtectionName = 'wordflow-before-restore-same.json';
      const prep1: RestorePreparation = Object.freeze({
        protectionBackup: Object.freeze({ filename: sameProtectionName, text: realFile.text, exportedAt: 1_798_000_000_001 }),
      });
      const prep2: RestorePreparation = Object.freeze({
        protectionBackup: Object.freeze({ filename: sameProtectionName, text: realFile.text, exportedAt: 1_798_000_000_002 }),
      });
      const prep3: RestorePreparation = Object.freeze({
        protectionBackup: Object.freeze({ filename: sameProtectionName, text: realFile.text, exportedAt: 1_798_000_000_003 }),
      });

      backupOverrides.prepareRestore = vi.fn().mockResolvedValueOnce(prep1);
      backupOverrides.restoreBackup = vi
        .fn()
        .mockResolvedValueOnce({ status: 'confirmation-expired', preparation: prep2 })
        .mockResolvedValueOnce({ status: 'confirmation-expired', preparation: prep3 })
        .mockResolvedValueOnce({ status: 'restored' });

      renderApp('/settings?panel=backup');
      const panel = within(await screen.findByRole('region', { name: '数据备份与恢复' }));
      fireEvent.change(panel.getByLabelText('备份文件'), { target: { files: [goodFile] } });
      await user.click(await panel.findByRole('button', { name: '生成恢复前保护备份' }));

      // 第 1 次保护备份 -> 确认过期
      await user.click(await panel.findByRole('button', { name: '保存备份文件' }));
      await user.click(await panel.findByRole('button', { name: '我已保存保护备份' }));
      await user.click(within(await screen.findByRole('dialog', { name: '确认全量替换当前数据' })).getByRole('button', { name: '确认替换并恢复' }));
      expect(await panel.findByText(/原确认已失效/)).toBeTruthy();
      expect(panel.queryByRole('button', { name: '我已保存保护备份' })).toBeNull();

      // 第 2 次同名保护备份 -> 再次确认过期
      await user.click(panel.getByRole('button', { name: '保存备份文件' }));
      await user.click(await panel.findByRole('button', { name: '我已保存保护备份' }));
      await user.click(within(await screen.findByRole('dialog', { name: '确认全量替换当前数据' })).getByRole('button', { name: '确认替换并恢复' }));
      expect(await panel.findByText(/原确认已失效/)).toBeTruthy();
      expect(panel.queryByRole('button', { name: '我已保存保护备份' })).toBeNull();

      // 第 3 次同名保护备份 -> 重新保存并成功恢复
      await user.click(panel.getByRole('button', { name: '保存备份文件' }));
      await user.click(await panel.findByRole('button', { name: '我已保存保护备份' }));
      await user.click(within(await screen.findByRole('dialog', { name: '确认全量替换当前数据' })).getByRole('button', { name: '确认替换并恢复' }));
      expect(await panel.findByText(/备份已恢复，全部用户数据已替换并重新加载/)).toBeTruthy();
      expect(backupOverrides.restoreBackup).toHaveBeenCalledTimes(3);
    });
  });
});
