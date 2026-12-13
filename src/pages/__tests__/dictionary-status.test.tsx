// @vitest-environment jsdom
import { act, cleanup, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lookupWord } from '../../services/dictionary';
import { renderApp, resetDb, seedDictionary } from './helpers';
import { dictionaryInitController, dictionaryInitMock } from './mock-dictionary-init';

vi.mock('../../services/dictionary-init', async () => {
  const mod = await import('./mock-dictionary-init');
  return mod.dictionaryInitMock;
});

describe('词典初始化状态与错误恢复', () => {
  beforeEach(async () => {
    await resetDb();
    dictionaryInitController.reset();
  });

  afterEach(() => {
    cleanup();
  });

  it('首次导入展示真实词条与分片进度，不编造数据', async () => {
    dictionaryInitController.reset({
      availability: { status: 'unavailable', activeVersion: null },
      progress: {
        phase: 'importing',
        version: 'ecdict-v1',
        activeVersion: null,
        totalEntries: 38243,
        completedEntries: 15000,
        totalShards: 8,
        completedShards: 3,
        shardId: 'shard-004',
        attempt: 1,
      },
    });

    renderApp('/');

    expect(await screen.findByText('正在准备离线词典')).toBeTruthy();
    expect(screen.getByText('15,000 / 38,243 词条 · 第 3/8 片')).toBeTruthy();
    const bar = screen.getByRole('progressbar', { name: '离线词典导入进度' });
    expect(bar.getAttribute('aria-valuenow')).toBe('15000');
    expect(bar.getAttribute('aria-valuemax')).toBe('38243');

    act(() => {
      dictionaryInitController.emitProgress({
        phase: 'importing',
        completedEntries: 38243,
        completedShards: 8,
      });
      dictionaryInitController.emitAvailability({
        status: 'available',
        activeVersion: 'ecdict-05ed8d6e5d377d5e',
      });
      dictionaryInitController.emitProgress({
        phase: 'ready',
        version: 'ecdict-05ed8d6e5d377d5e',
        activeVersion: 'ecdict-05ed8d6e5d377d5e',
      });
    });

    await userEvent.setup().click(screen.getByRole('button', { name: '设置' }));
    await userEvent.setup().click(screen.getByRole('button', { name: /^离线词典/ }));
    expect(
      await screen.findByText('离线词典可用 · 版本 ecdict-05ed8d6e · 38,243 词条'),
    ).toBeTruthy();
  });

  it('首次导入失败后展示错误信息并支持点击重试', async () => {
    const user = userEvent.setup();
    dictionaryInitController.reset({
      availability: { status: 'unavailable', activeVersion: null },
      progress: {
        phase: 'failed',
        version: 'ecdict-v1',
        activeVersion: null,
        totalEntries: 38243,
        completedEntries: 5000,
        totalShards: 8,
        completedShards: 1,
        shardId: 'shard-002',
        attempt: 3,
        error: { code: 'network', message: 'Failed to fetch shard-002' },
      },
      result: {
        status: 'failed',
        activeVersion: null,
        error: { code: 'network', message: 'Failed to fetch shard-002' },
      },
    });

    renderApp('/');

    expect(await screen.findByText('离线词典准备失败')).toBeTruthy();
    expect(screen.getByText('网络连接失败')).toBeTruthy();
    expect(screen.getByText('Failed to fetch shard-002')).toBeTruthy();

    const callsBefore = dictionaryInitMock.initializeDictionary.mock.calls.length;
    await user.click(screen.getByRole('button', { name: '重试' }));
    expect(dictionaryInitMock.initializeDictionary.mock.calls.length).toBe(callsBefore + 1);
  });

  it('StrictMode 挂载与卸载后所有词典订阅均正确退订，无泄漏', async () => {
    const view = renderApp('/', { strict: true });
    await screen.findByRole('button', { name: /查单词/ });

    expect(dictionaryInitController.activeAvailabilityListeners).toBe(1);
    expect(dictionaryInitController.activeProgressListeners).toBe(1);

    view.unmount();

    expect(dictionaryInitController.activeAvailabilityListeners).toBe(0);
    expect(dictionaryInitController.activeProgressListeners).toBe(0);
    expect(dictionaryInitController.availabilityUnsubSpies.every((fn) => fn.mock.calls.length === 1)).toBe(true);
    expect(dictionaryInitController.progressUnsubSpies.every((fn) => fn.mock.calls.length === 1)).toBe(true);
  });

  it('已有本地词典时后台更新失败不阻断查词', async () => {
    const user = userEvent.setup();
    const version = await seedDictionary([
      { word: 'abandon', phonetic: "ə'bændən", translation: 'vt. 放弃, 抛弃' },
    ]);

    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
      progress: {
        phase: 'failed',
        version: null,
        activeVersion: version,
        totalEntries: 0,
        completedEntries: 0,
        totalShards: 0,
        completedShards: 0,
        shardId: null,
        attempt: 3,
        error: { code: 'network', message: 'Failed to fetch manifest.json' },
      },
      result: {
        status: 'ready',
        activeVersion: version,
        updateError: { code: 'network', message: 'Failed to fetch manifest.json' },
      },
    });

    renderApp('/');

    expect(await screen.findByText(/离线词典可用/)).toBeTruthy();
    expect(screen.getByText('词典更新检查失败，不影响查词')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: /查单词/ }));
    const searchInput = await screen.findByLabelText('查词输入框');
    await user.type(searchInput, 'abandon');
    expect(await screen.findByText('vt. 放弃, 抛弃')).toBeTruthy();

    const lookup = await lookupWord('abandon');
    expect(lookup.kind).toBe('matched');
  });
});
