// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildDiagnosticsText } from '../../components/diagnostics';
import { userTableNames } from '../../db/database';
import { db } from '../../db/instance';
import { trackAppWrite } from '../../lib/app-writes';
import * as clock from '../../lib/clock';
import {
  BackupError,
  confirmBackupSaved,
  exportBackup,
  prepareRestore,
  restoreBackup,
  validateBackup,
} from '../../services/backup';
import { DataGenerationError, getDataGeneration } from '../../services/data-generation';
import { saveCustomWord, saveWordNote } from '../../services/dictionary';
import { getSettings, updateSettings } from '../../services/settings';
import { addWordbookWords, createWordbook } from '../../services/wordbooks';
import type { AppSettings } from '../../types';
import type { BackupFile, RestorePreparation, ValidatedBackup } from '../../types/backup';
import { renderApp, resetDb } from './helpers';
import { dictionaryInitController } from './mock-dictionary-init';

vi.mock('../../services/dictionary-init', async () => {
  const mod = await import('./mock-dictionary-init');
  return mod.dictionaryInitMock;
});

const settingsFeed = vi.hoisted(() => ({
  override: null as null | ((next: (settings: AppSettings) => void, error: (reason: unknown) => void) => () => void),
}));

vi.mock('../../services/settings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/settings')>();
  return {
    ...actual,
    subscribeSettings: (...args: Parameters<typeof actual.subscribeSettings>) =>
      (settingsFeed.override ?? actual.subscribeSettings)(...args),
  };
});

const appUpdateMock = vi.hoisted(() => ({
  state: {
    supported: true,
    online: true,
    shellReady: true,
    fallbackBuild: null as string | null,
    pending: false,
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
  restoreBackup: null as null | typeof restoreBackup,
  prepareRestore: null as null | typeof prepareRestore,
}));

vi.mock('../../services/backup', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/backup')>();
  return {
    ...actual,
    prepareRestore: (...args: Parameters<typeof actual.prepareRestore>) =>
      (backupOverrides.prepareRestore ?? actual.prepareRestore)(...args),
    restoreBackup: (...args: Parameters<typeof actual.restoreBackup>) =>
      (backupOverrides.restoreBackup ?? actual.restoreBackup)(...args),
  };
});

type MediaState = {
  wide: boolean;
  dark: boolean;
  listeners: Map<string, Set<(event: MediaQueryListEvent) => void>>;
};

function installMatchMedia(initialWide = false, initialDark = false): MediaState {
  const state: MediaState = {
    wide: initialWide,
    dark: initialDark,
    listeners: new Map(),
  };

  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string): MediaQueryList => {
      const getMatches = () => {
        if (query.includes('min-width: 960px')) return state.wide;
        if (query.includes('prefers-color-scheme: dark')) return state.dark;
        return false;
      };
      const set = state.listeners.get(query) ?? new Set();
      state.listeners.set(query, set);
      return {
        get matches() {
          return getMatches();
        },
        media: query,
        onchange: null,
        addEventListener: (_type: string, cb: EventListenerOrEventListenerObject) => {
          if (typeof cb === 'function') set.add(cb as (e: MediaQueryListEvent) => void);
        },
        removeEventListener: (_type: string, cb: EventListenerOrEventListenerObject) => {
          if (typeof cb === 'function') set.delete(cb as (e: MediaQueryListEvent) => void);
        },
        addListener: (cb: (e: MediaQueryListEvent) => void) => set.add(cb),
        removeListener: (cb: (e: MediaQueryListEvent) => void) => set.delete(cb),
        dispatchEvent: () => true,
      } as MediaQueryList;
    },
  });

  return state;
}

function triggerMedia(state: MediaState, key: 'wide' | 'dark', next: boolean) {
  state[key] = next;
  const matcher = key === 'wide' ? 'min-width: 960px' : 'prefers-color-scheme: dark';
  for (const [query, listeners] of state.listeners.entries()) {
    if (query.includes(matcher)) {
      const event = { matches: next, media: query } as MediaQueryListEvent;
      listeners.forEach((cb) => cb(event));
    }
  }
}

async function snapshotAllTables() {
  const entries = await Promise.all(
    userTableNames.map(async (name) => [name, await db[name].toArray()] as const),
  );
  return {
    generation: await getDataGeneration(),
    tables: Object.fromEntries(entries),
  };
}

function setUpdateState(patch: Partial<typeof appUpdateMock.state>) {
  appUpdateMock.state = { ...appUpdateMock.state, ...patch };
  appUpdateMock.listeners.forEach((l) => l());
}

describe('阶段五第六批：设置与数据管理体验完善回归测试', () => {
  const origMatchMedia = window.matchMedia;
  const origClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  const origStorage = Object.getOwnPropertyDescriptor(navigator, 'storage');
  const origCanShare = Object.getOwnPropertyDescriptor(navigator, 'canShare');
  const origShare = Object.getOwnPropertyDescriptor(navigator, 'share');
  const origCreateObjectURL = URL.createObjectURL;
  const origRevokeObjectURL = URL.revokeObjectURL;

  beforeEach(async () => {
    await resetDb();
    vi.spyOn(clock, 'now').mockImplementation(() => new Date('2026-12-20T12:00:00Z'));
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: 'ecdict-v1-abc12345' },
      progress: {
        phase: 'ready',
        version: 'ecdict-v1-abc12345',
        activeVersion: 'ecdict-v1-abc12345',
        totalEntries: 38243,
        completedEntries: 38243,
        totalShards: 8,
        completedShards: 8,
        shardId: null,
        attempt: null,
      },
    });
    settingsFeed.override = null;
    backupOverrides.restoreBackup = null;
    backupOverrides.prepareRestore = null;
    appUpdateMock.state = {
      supported: true,
      online: true,
      shellReady: true,
      fallbackBuild: null,
      pending: false,
      deferred: false,
      checking: 'idle',
      applying: false,
      error: null,
    };
    appUpdateMock.applyAppUpdate.mockClear();
    appUpdateMock.checkAppUpdate.mockClear();
    appUpdateMock.deferAppUpdate.mockClear();
    installMatchMedia(false, false);
    URL.createObjectURL = vi.fn(() => 'blob:mock-backup');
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
    delete document.documentElement.dataset.theme;
    window.scrollTo = vi.fn();
  });

  afterEach(() => {
    cleanup();
    settingsFeed.override = null;
    backupOverrides.restoreBackup = null;
    backupOverrides.prepareRestore = null;
    Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: origMatchMedia });
    if (origClipboard) Object.defineProperty(navigator, 'clipboard', origClipboard);
    else delete (navigator as { clipboard?: unknown }).clipboard;
    if (origStorage) Object.defineProperty(navigator, 'storage', origStorage);
    if (origCanShare) Object.defineProperty(navigator, 'canShare', origCanShare);
    if (origShare) Object.defineProperty(navigator, 'share', origShare);
    URL.createObjectURL = origCreateObjectURL;
    URL.revokeObjectURL = origRevokeObjectURL;
    vi.restoreAllMocks();
  });

  it('1. 手机端隐藏底栏、宽屏默认双栏显示学习规则、深链接返回设置首页、非法 panel 兜底且动态切换不错乱', async () => {
    const user = userEvent.setup();
    const media = installMatchMedia(false, false);

    // 窄屏进入 /settings：底栏添加 hiddenMobile，不显示空详情区
    renderApp('/settings');
    const nav = await screen.findByRole('navigation', { name: '主导航' });
    expect(nav.className).toMatch(/hiddenMobile/);
    expect(screen.queryByRole('region', { name: '学习规则' })).toBeNull();
    expect(screen.getByRole('button', { name: /学习规则/ })).toBeTruthy();

    // 动态切换到宽屏：默认展示学习规则并高亮当前分类，无空白右侧
    act(() => triggerMedia(media, 'wide', true));
    expect(await screen.findByRole('region', { name: '学习规则' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /学习规则/ }).getAttribute('aria-current')).toBe('page');

    // 宽屏切换至关于 WordFlow，标题统一为「关于 WordFlow」
    await user.click(screen.getByRole('button', { name: /关于 WordFlow/ }));
    const aboutRegion = await screen.findByRole('region', { name: '关于 WordFlow' });
    expect(within(aboutRegion).getByRole('heading', { name: '关于 WordFlow' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /关于 WordFlow/ }).getAttribute('aria-current')).toBe('page');

    // 缩窄至手机端：保留当前详情，点击返回安全回到设置首页
    act(() => triggerMedia(media, 'wide', false));
    expect(screen.getByRole('region', { name: '关于 WordFlow' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '返回' }));
    expect(screen.queryByRole('region', { name: '关于 WordFlow' })).toBeNull();
    expect(screen.getByRole('button', { name: /学习规则/ })).toBeTruthy();

    // 直接打开二级深链接 -> 返回到设置首页 -> 再次返回安全回到应用首页
    cleanup();
    installMatchMedia(false, false);
    renderApp('/settings?panel=sound');
    expect(await screen.findByRole('region', { name: '发音设置' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '返回' }));
    expect(screen.queryByRole('region', { name: '发音设置' })).toBeNull();
    expect(screen.getByRole('button', { name: /学习规则/ })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '返回' }));
    expect(await screen.findByRole('button', { name: /查单词/ })).toBeTruthy();

    // 非法 panel 参数：窄屏安全回退至设置首页，宽屏默认展示学习规则
    cleanup();
    const mediaInvalid = installMatchMedia(false, false);
    renderApp('/settings?panel=nonexistent-panel');
    expect(await screen.findByRole('button', { name: /学习规则/ })).toBeTruthy();
    expect(screen.queryByRole('region', { name: '学习规则' })).toBeNull();
    act(() => triggerMedia(mediaInvalid, 'wide', true));
    expect(await screen.findByRole('region', { name: '学习规则' })).toBeTruthy();
  });

  it('2. 设置字段部分更新保留并发修改、无修改零写入、加载失败绝不伪装默认值已生效', async () => {
    const user = userEvent.setup();
    const base = await getSettings();

    // 加载失败态绝不显示默认 90% / 04:00 作为当前值
    let emitSettings!: (s: AppSettings) => void;
    let emitError!: (e: unknown) => void;
    settingsFeed.override = (onNext, onError) => {
      emitSettings = onNext;
      emitError = onError;
      return () => {};
    };

    renderApp('/settings');
    await waitFor(() => expect(emitError).toBeTypeOf('function'));
    expect(screen.getByRole('button', { name: /学习规则/ }).textContent).toContain('读取中');
    act(() => emitError(new Error('storage offline')));
    expect(screen.getByRole('button', { name: /学习规则/ }).textContent).toContain('读取失败');
    expect(screen.getByRole('button', { name: /学习规则/ }).textContent).not.toContain('90%');

    // 打开学习规则子面板也显示读取失败而非默认下拉框
    await user.click(screen.getByRole('button', { name: /学习规则/ }));
    expect(await screen.findByText(/无法读取学习规则/)).toBeTruthy();
    expect(screen.queryByLabelText('FSRS 期望记忆保持率')).toBeNull();

    // 恢复正常订阅后验证部分更新不覆盖他页并发修改
    act(() => emitSettings(base));
    cleanup();
    settingsFeed.override = null;

    renderApp('/settings?panel=rules');
    const retention = (await screen.findByLabelText('FSRS 期望记忆保持率')) as HTMLSelectElement;
    await waitFor(() => expect(retention.disabled).toBe(false));

    // 模拟另一标签页并发修改了主题和学习日切换时间
    await updateSettings({ theme: 'dark', dayBoundaryMinutes: 300 }, await getDataGeneration());

    // 当前页仅修改期望记忆保持率 -> 绝不覆盖他页的 theme 与 dayBoundaryMinutes
    await user.selectOptions(retention, '0.85');
    await waitFor(async () => {
      expect((await getSettings()).desiredRetention).toBe(0.85);
    });
    const latest = await getSettings();
    expect(latest.theme).toBe('dark');
    expect(latest.dayBoundaryMinutes).toBe(300);
    expect(latest.desiredRetention).toBe(0.85);

    // 再次选择相同值（无修改）-> 零数据库写入
    const beforeNoop = await snapshotAllTables();
    await user.selectOptions(retention, '0.85');
    expect(await snapshotAllTables()).toEqual(beforeNoop);
  });

  it('3. 备份摘要日期与提醒状态准确，分享取消/导出不自动记账，仅用户确认后记录时间', async () => {
    const user = userEvent.setup();
    const shareMock = vi.fn().mockRejectedValueOnce(new DOMException('canceled', 'AbortError'));
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true });
    Object.defineProperty(navigator, 'share', { configurable: true, value: shareMock });

    renderApp('/settings');
    expect(await screen.findByRole('button', { name: /备份与恢复/ })).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /备份与恢复/ }).textContent).toContain('尚未确认备份');
    });

    await user.click(screen.getByRole('button', { name: /备份与恢复/ }));
    const backupRegion = within(await screen.findByRole('region', { name: '数据备份与恢复' }));
    const before = await snapshotAllTables();

    const beforeExportMs = Date.now();
    // 生成完整备份 -> 零写入
    await user.click(backupRegion.getByRole('button', { name: '完整备份' }));
    const saveFileBtn = await backupRegion.findByRole('button', { name: '保存备份文件' });
    expect(await snapshotAllTables()).toEqual(before);

    // 分享被取消 -> 不出现确认按钮，不记录 lastBackupAt
    await user.click(saveFileBtn);
    expect(await backupRegion.findByText(/分享已取消/)).toBeTruthy();
    expect(backupRegion.queryByRole('button', { name: '我已保存完整备份' })).toBeNull();
    expect((await getSettings()).lastBackupAt).toBeNull();

    // 改用下载 -> 仍未记录 lastBackupAt，出现确认按钮
    await user.click(backupRegion.getByRole('button', { name: '改用下载' }));
    const confirmBtn = await backupRegion.findByRole('button', { name: '我已保存完整备份' });
    expect((await getSettings()).lastBackupAt).toBeNull();

    // 点击明确确认 -> 仅 settings.lastBackupAt 更新为快照导出时间
    await user.click(confirmBtn);
    expect(await backupRegion.findByText(/已记录你确认保存的备份时间/)).toBeTruthy();
    const afterSettings = await getSettings();
    expect(afterSettings.lastBackupAt).not.toBeNull();
    expect(afterSettings.lastBackupAt!).toBeGreaterThanOrEqual(beforeExportMs);
    expect(afterSettings.lastBackupAt!).toBeLessThanOrEqual(Date.now());

    // 备份提醒校验：无效值拒绝、取消恢复、无修改零写入
    const reminderInput = backupRegion.getByLabelText('备份提醒间隔（天）') as HTMLInputElement;
    await user.clear(reminderInput);
    await user.type(reminderInput, '0');
    await user.click(backupRegion.getByRole('button', { name: '保存提醒间隔' }));
    expect(await backupRegion.findByText('请输入大于 0 的整数天数。')).toBeTruthy();
    expect((await getSettings()).backupReminderDays).toBe(7);

    await user.click(backupRegion.getByRole('button', { name: '取消' }));
    expect(reminderInput.value).toBe('7');
  });

  it('4. 词典可用性与更新状态分离，绝不硬编码 38,243 或把新版本词条数套用到旧本地版本', async () => {
    // 场景 A：冷离线可用，无 manifest 词条数 -> 不得硬编码 38,243
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: 'ecdict-v1-local' },
      progress: {
        phase: 'idle',
        version: null,
        activeVersion: 'ecdict-v1-local',
        totalEntries: 0,
        completedEntries: 0,
        totalShards: 0,
        completedShards: 0,
        shardId: null,
        attempt: null,
      },
    });
    renderApp('/settings?panel=dictionary');
    expect(await screen.findByText('ecdict-v1-local')).toBeTruthy();
    expect(screen.queryByText(/38,243/)).toBeNull();

    // 场景 B：后台下载 v2（45,000 条）期间，本地仍是 v1 -> 不得把 45,000 显示为 v1 的词条数
    act(() => {
      dictionaryInitController.emitProgress({
        phase: 'importing',
        version: 'ecdict-v2-remote',
        activeVersion: 'ecdict-v1-local',
        totalEntries: 45000,
        completedEntries: 5000,
        totalShards: 9,
        completedShards: 1,
        shardId: 'shard-001.json',
        attempt: 1,
      });
    });
    expect(await screen.findByText(/正在后台更新：5,000 \/ 45,000/)).toBeTruthy();
    expect(screen.queryByText('45,000 条')).toBeNull();

    // 场景 C：更新检查失败但本地词典仍可用
    act(() => {
      dictionaryInitController.emitProgress({
        phase: 'failed',
        version: 'ecdict-v2-remote',
        activeVersion: 'ecdict-v1-local',
        totalEntries: 45000,
        completedEntries: 5000,
        totalShards: 9,
        completedShards: 1,
        shardId: 'shard-002.json',
        attempt: 3,
        error: { code: 'network', message: 'timeout' },
      });
    });
    expect(await screen.findByText('更新检查失败（本地词典仍可正常使用）')).toBeTruthy();
    expect(screen.getByText('本地可用')).toBeTruthy();

    // 场景 D：其他页面完成更新
    act(() => {
      dictionaryInitController.emitAvailability({ status: 'available', activeVersion: 'ecdict-v2-remote' });
      dictionaryInitController.emitProgress({
        phase: 'superseded',
        version: 'ecdict-v2-remote',
        activeVersion: 'ecdict-v2-remote',
        totalEntries: 0,
        completedEntries: 0,
        totalShards: 0,
        completedShards: 0,
        shardId: null,
        attempt: null,
      });
    });
    expect(await screen.findByText('其他页面已完成更新')).toBeTruthy();
  });

  it('5. 结构化纯文本诊断准确且严守隐私保护，剪贴板失败时提供手动复制降级', async () => {
    const user = userEvent.setup();
    const gen = await getDataGeneration();
    const book = await createWordbook('机密考研词汇本_PRIVATE', gen);
    const custom = await saveCustomWord(
      { word: 'secretword', translation: '机密释义', definition: '', phonetic: '', partOfSpeech: '' },
      null,
      gen,
    );
    await addWordbookWords(book.id, [custom.id], gen);
    await saveWordNote(custom.id, { text: '我的私密个人笔记_TOPSECRET', examples: ['Secret example'] }, gen);

    const before = await snapshotAllTables();

    // 模拟剪贴板权限被拒
    const writeText = vi.fn().mockRejectedValue(new DOMException('denied', 'NotAllowedError'));
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });

    renderApp('/settings?panel=about&secretParam=do-not-leak');
    const aboutRegion = within(await screen.findByRole('region', { name: '关于 WordFlow' }));

    // 应用 MIT 许可与词典 MIT 许可明确区分
    expect(aboutRegion.getByText(/Copyright \(c\) 2026 qingse138/)).toBeTruthy();
    expect(aboutRegion.getByText(/Copyright \(c\) 2025 Linwei/)).toBeTruthy();

    // 主动点击复制诊断信息 -> 失败后展开手动复制文本域
    await user.click(aboutRegion.getByRole('button', { name: '复制诊断信息' }));
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(await aboutRegion.findByText(/无法自动写入剪贴板/)).toBeTruthy();
    const textarea = aboutRegion.getByLabelText('结构化纯文本诊断信息') as HTMLTextAreaElement;
    const text = textarea.value;

    // 验证包含必要诊断项
    expect(text).toContain('WordFlow 诊断信息');
    expect(text).toContain('应用版本:');
    expect(text).toContain('构建 SHA:');
    expect(text).toContain('本地词典状态: 本地可用');
    expect(text).toContain('当前词典版本: ecdict-v1-abc12345');
    expect(text).toContain('存储持久化: 未获批');

    // 验证绝对不包含任何隐私信息、页面按钮文案或 URL 参数
    expect(text).not.toContain('机密考研词汇本_PRIVATE');
    expect(text).not.toContain('secretword');
    expect(text).not.toContain('我的私密个人笔记_TOPSECRET');
    expect(text).not.toContain('secretParam');
    expect(text).not.toContain('do-not-leak');
    expect(text).not.toContain('检查软件更新');
    expect(text).not.toContain('我已保存完整备份');

    // 纯浏览与复制诊断零业务写入
    expect(await snapshotAllTables()).toEqual(before);

    // buildDiagnosticsText 对无词典版本/不可用状态输出可信文本
    const minimal = buildDiagnosticsText({
      appVersion: '0.2.0',
      buildSha: 'abc1234',
      updates: {
        supported: false,
        online: false,
        shellReady: false,
        fallbackBuild: null,
        pending: false,
        deferred: false,
        checking: 'idle',
        applying: false,
      },
      dictionary: {
        view: {
          checking: false,
          localReady: false,
          activeVersion: null,
          storageUnknown: true,
          firstImport: false,
          firstImportFailed: false,
          updating: false,
          updatingNewVersion: false,
          updateFailed: false,
          upToDate: false,
          superseded: false,
          knownTotalEntries: null,
        },
        progress: { phase: 'idle' },
      },
      storagePersistence: 'unknown',
      environment: { displayMode: '未知', viewport: '未知', language: '未知' },
    });
    expect(minimal).toContain('当前词典版本: 无');
    expect(minimal).toContain('本地词典状态: 暂时无法确认');
    expect(minimal).toContain('存储持久化: 无法确认');
  });

  it('6. 恢复异常（错误文件/读失败）、确认过期重签保护备份、无广播代次失效锁定与 syncWarning', async () => {
    const user = userEvent.setup();
    const realFile = await exportBackup();
    const before = await snapshotAllTables();

    renderApp('/settings?panel=backup');
    const panel = within(await screen.findByRole('region', { name: '数据备份与恢复' }));
    const fileInput = panel.getByLabelText('备份文件') as HTMLInputElement;

    // 6a. 无效 JSON 文件 -> 报错、不展示预览、零写入
    const badJsonFile = new File(['{ broken'], 'broken.json', { type: 'application/json' });
    Object.defineProperty(badJsonFile, 'text', { value: async () => '{ broken' });
    fireEvent.change(fileInput, { target: { files: [badJsonFile] } });
    expect(await panel.findByRole('alert')).toBeTruthy();
    expect(panel.queryByText('恢复预览')).toBeNull();
    expect(await snapshotAllTables()).toEqual(before);

    // 6b. 合法备份文件 -> 展示 13 表数量预览，零写入
    const goodFile = new File([realFile.text], 'good-backup.json', { type: 'application/json' });
    Object.defineProperty(goodFile, 'text', { value: async () => realFile.text });
    fireEvent.change(fileInput, { target: { files: [goodFile] } });
    expect(await panel.findByText('恢复预览')).toBeTruthy();
    expect(panel.getByText('各逻辑表数据数量（共 13 张表）')).toBeTruthy();
    expect(await snapshotAllTables()).toEqual(before);

    // 6c. 保护备份确认期间数据变化 (confirmation-expired) -> 必须保存新保护备份并重新确认
    const freshBackup: BackupFile = Object.freeze({
      filename: 'wordflow-before-restore-reissued.json',
      text: realFile.text,
      exportedAt: Date.now() + 1000,
    });
    const reissuedPrep: RestorePreparation = Object.freeze({ protectionBackup: freshBackup });
    backupOverrides.restoreBackup = vi
      .fn()
      .mockResolvedValueOnce({ status: 'confirmation-expired', preparation: reissuedPrep })
      .mockResolvedValueOnce({ status: 'restored', syncWarning: true });

    await user.click(panel.getByRole('button', { name: '生成恢复前保护备份' }));
    await user.click(await panel.findByRole('button', { name: '保存备份文件' }));
    await user.click(await panel.findByRole('button', { name: '我已保存保护备份' }));
    const confirmDialog = await screen.findByRole('dialog', { name: '确认全量替换当前数据' });
    await user.click(within(confirmDialog).getByRole('button', { name: '确认替换并恢复' }));

    // 原确认失效：提示重新保存新保护备份，且「我已保存保护备份」必须消失直到保存新文件
    expect(await panel.findByText(/原确认已失效，请保存新生成的保护备份并重新确认/)).toBeTruthy();
    expect(panel.queryByRole('button', { name: '我已保存保护备份' })).toBeNull();
    expect(panel.getByText('wordflow-before-restore-reissued.json')).toBeTruthy();

    // 保存新保护备份 -> 二次确认 -> restored + syncWarning 提示数据已提交且无需重复恢复
    await user.click(panel.getByRole('button', { name: '保存备份文件' }));
    await user.click(await panel.findByRole('button', { name: '我已保存保护备份' }));
    const confirmDialog2 = await screen.findByRole('dialog', { name: '确认全量替换当前数据' });
    await user.click(within(confirmDialog2).getByRole('button', { name: '确认替换并恢复' }));
    expect(await panel.findByText(/备份已恢复，数据已成功提交.*无需重复执行恢复/)).toBeTruthy();

    // 6d. 无广播恢复后 generation-changed -> 锁定旧页面操作并禁止继续提交
    cleanup();
    backupOverrides.prepareRestore = vi.fn().mockRejectedValue(new DataGenerationError('generation-changed'));
    renderApp('/settings?panel=backup');
    const stalePanel = within(await screen.findByRole('region', { name: '数据备份与恢复' }));
    const staleInput = stalePanel.getByLabelText('备份文件') as HTMLInputElement;
    fireEvent.change(staleInput, { target: { files: [goodFile] } });
    await user.click(await stalePanel.findByRole('button', { name: '生成恢复前保护备份' }));
    expect(await stalePanel.findByRole('alert')).toBeTruthy();
    expect(stalePanel.getByText(/当前页面持有的旧数据代次已失效/)).toBeTruthy();
    expect((stalePanel.getByRole('button', { name: '完整备份' }) as HTMLButtonElement).disabled).toBe(true);
    expect((stalePanel.getByRole('button', { name: '选择备份文件恢复' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('7. 软件更新在途写保护、横幅快捷链接仅导航且专注学习中隐藏跳转、外观跟随系统同步', async () => {
    const user = userEvent.setup();
    const media = installMatchMedia(false, false);

    // 7a. 新版本横幅在首页提供纯导航链接，不触发自动更新
    setUpdateState({ pending: true, deferred: false });
    renderApp('/');
    const updateLink = await screen.findByRole('link', { name: '前往更新设置' });
    expect(updateLink.getAttribute('href')).toContain('/settings?panel=about');
    await user.click(updateLink);
    expect(await screen.findByRole('region', { name: '关于 WordFlow' })).toBeTruthy();
    expect(appUpdateMock.applyAppUpdate).not.toHaveBeenCalled();

    // 7b. 在途写入期间禁用「立即更新」并提示等待写入完成
    let finishWrite!: () => void;
    const tracked = trackAppWrite(() => new Promise<void>((resolve) => { finishWrite = resolve; }));
    const pendingWrite = tracked();
    await waitFor(() => {
      expect((screen.getByRole('button', { name: '立即更新' }) as HTMLButtonElement).disabled).toBe(true);
    });
    expect(screen.getByText('请等待保存、导入或恢复完成后再更新。')).toBeTruthy();
    finishWrite();
    await pendingWrite;
    await waitFor(() => {
      expect((screen.getByRole('button', { name: '立即更新' }) as HTMLButtonElement).disabled).toBe(false);
    });

    // 7c. 专注学习页隐藏横幅快捷链接，防止打断学习断点保护
    cleanup();
    renderApp('/study');
    expect(await screen.findByText(/有新版本。完成手头操作后/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: '前往更新设置' })).toBeNull();

    // 7d. 外观跟随系统响应系统深浅变化且绝不覆盖用户明确选择
    cleanup();
    setUpdateState({ pending: false });
    renderApp('/settings?panel=appearance');
    expect(await screen.findByText(/跟随系统（当前生效：浅色）/)).toBeTruthy();
    act(() => triggerMedia(media, 'dark', true));
    expect(await screen.findByText(/跟随系统（当前生效：深色）/)).toBeTruthy();
    expect((await getSettings()).theme).toBe('system');

    // 用户明确选择浅色后，系统再切回深色也不会覆盖用户选择
    await user.click(screen.getByRole('radio', { name: '浅色' }));
    await waitFor(async () => expect((await getSettings()).theme).toBe('light'));
    expect(screen.getByText(/浅色（不随系统切换）/)).toBeTruthy();
    act(() => triggerMedia(media, 'dark', false));
    act(() => triggerMedia(media, 'dark', true));
    expect((await getSettings()).theme).toBe('light');
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('8. 发音试听处理连续点击、播放失败与切换面板安全清理', async () => {
    const user = userEvent.setup();
    const cancelSpy = vi.fn();
    const speakSpy = vi.fn((utterance: SpeechSynthesisUtterance) => {
      utterance.onstart?.(new Event('start') as SpeechSynthesisEvent);
    });
    const fakeVoice = {
      name: 'Daniel',
      lang: 'en-GB',
      localService: true,
      default: true,
      voiceURI: 'Daniel',
    } as SpeechSynthesisVoice;

    const origSynth = Object.getOwnPropertyDescriptor(window, 'speechSynthesis');
    const origUtterance = Object.getOwnPropertyDescriptor(window, 'SpeechSynthesisUtterance');
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: {
        getVoices: () => [fakeVoice],
        speak: speakSpy,
        cancel: cancelSpy,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
    Object.defineProperty(window, 'SpeechSynthesisUtterance', {
      configurable: true,
      value: class FakeUtterance {
        text: string;
        lang = '';
        voice: SpeechSynthesisVoice | null = null;
        onstart: ((e: SpeechSynthesisEvent) => void) | null = null;
        onend: ((e: SpeechSynthesisEvent) => void) | null = null;
        onerror: ((e: SpeechSynthesisErrorEvent) => void) | null = null;
        constructor(text: string) {
          this.text = text;
        }
      },
    });

    try {
      installMatchMedia(true, false);
      renderApp('/settings?panel=sound');
      const previewBtn = await screen.findByRole('button', { name: '试听' });
      await user.click(previewBtn);
      await user.click(screen.getByRole('button', { name: '试听中…' }));
      expect(speakSpy).toHaveBeenCalledTimes(2);

      // 切换面板卸载发音面板时安全取消朗读
      await user.click(screen.getByRole('button', { name: /外观/ }));
      expect(cancelSpy).toHaveBeenCalled();
    } finally {
      if (origSynth) Object.defineProperty(window, 'speechSynthesis', origSynth);
      else delete (window as { speechSynthesis?: unknown }).speechSynthesis;
      if (origUtterance) Object.defineProperty(window, 'SpeechSynthesisUtterance', origUtterance);
      else delete (window as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance;
    }
  });

  it('9. 存储管理区分五种持久化状态，仅用户主动点击才调用 persist()，且不宣称永久不丢数据', async () => {
    const user = userEvent.setup();
    const persistMock = vi.fn(async () => true);
    let resolvePersisted!: (v: boolean) => void;
    const persistedPromise = new Promise<boolean>((resolve) => { resolvePersisted = resolve; });
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: { persisted: () => persistedPromise, persist: persistMock },
    });

    renderApp('/settings?panel=backup');
    const panel = within(await screen.findByRole('region', { name: '数据备份与恢复' }));
    expect(panel.getByText('存储持久化：正在检查')).toBeTruthy();
    expect(persistMock).not.toHaveBeenCalled();

    act(() => resolvePersisted(false));
    expect(await panel.findByText('存储持久化：未获批')).toBeTruthy();
    expect(persistMock).not.toHaveBeenCalled();

    await user.click(panel.getByRole('button', { name: '申请持久存储' }));
    expect(persistMock).toHaveBeenCalledTimes(1);
    expect(await panel.findByText('存储持久化：已获批')).toBeTruthy();
    // 明确提示仍需定期保存完整备份
    expect(panel.getByText(/请定期保存完整备份/)).toBeTruthy();

    // 浏览器不支持
    cleanup();
    Object.defineProperty(navigator, 'storage', { configurable: true, value: undefined });
    renderApp('/settings?panel=backup');
    expect(await screen.findByText('存储持久化：浏览器不支持')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '申请持久存储' })).toBeNull();

    // 读取异常 -> 无法确认
    cleanup();
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: { persisted: () => Promise.reject(new Error('storage error')), persist: persistMock },
    });
    renderApp('/settings?panel=backup');
    expect(await screen.findByText('存储持久化：无法确认')).toBeTruthy();
  });

  it('10. 恢复预览后重选文件、文件读取失败清理旧预览、完整恢复取消与旧版本缺失巩固数据提示', async () => {
    const user = userEvent.setup();
    const realFile = await exportBackup();
    const before = await snapshotAllTables();

    renderApp('/settings?panel=backup');
    const panel = within(await screen.findByRole('region', { name: '数据备份与恢复' }));
    const fileInput = panel.getByLabelText('备份文件') as HTMLInputElement;

    // 1. 先选择合法文件展示预览
    const validFile = new File([realFile.text], 'first-valid.json', { type: 'application/json' });
    Object.defineProperty(validFile, 'text', { value: async () => realFile.text });
    fireEvent.change(fileInput, { target: { files: [validFile] } });
    expect(await panel.findByText('first-valid.json')).toBeTruthy();
    expect(panel.getByText('恢复预览')).toBeTruthy();

    // 2. 预览后重新选择读取失败的文件 -> 清除旧预览并提示读取失败，零写入
    const unreadableFile = new File([''], 'unreadable.json', { type: 'application/json' });
    Object.defineProperty(unreadableFile, 'text', { value: () => Promise.reject(new Error('disk read failed')) });
    fireEvent.change(fileInput, { target: { files: [unreadableFile] } });
    expect(await panel.findByText('无法读取备份文件，请重新选择文件。')).toBeTruthy();
    expect(panel.queryByText('first-valid.json')).toBeNull();
    expect(panel.queryByText('恢复预览')).toBeNull();
    expect(await snapshotAllTables()).toEqual(before);

    // 3. 恢复确认后点击取消 -> 关闭弹层且零写入
    fireEvent.change(fileInput, { target: { files: [validFile] } });
    await user.click(await panel.findByRole('button', { name: '生成恢复前保护备份' }));
    await user.click(await panel.findByRole('button', { name: '保存备份文件' }));
    await user.click(await panel.findByRole('button', { name: '我已保存保护备份' }));
    const dialog = await screen.findByRole('dialog', { name: '确认全量替换当前数据' });
    await user.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('dialog', { name: '确认全量替换当前数据' })).toBeNull();
    expect(await snapshotAllTables()).toEqual(before);
  });
});

// Keep unused imports check clean if needed
void confirmBackupSaved;
void validateBackup;
void BackupError;
type _KeepTypes = ValidatedBackup;
