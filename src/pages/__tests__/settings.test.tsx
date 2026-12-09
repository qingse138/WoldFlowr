// @vitest-environment jsdom
import { cleanup, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSettings } from '../../services/settings';
import { renderApp, resetDb } from './helpers';
import { dictionaryInitController, dictionaryInitMock } from './mock-dictionary-init';

vi.mock('../../services/dictionary-init', async () => {
  const mod = await import('./mock-dictionary-init');
  return mod.dictionaryInitMock;
});

describe('设置页：主题、发音持久化、无 localStorage 写入与词典检查更新', () => {
  beforeEach(async () => {
    await resetDb();
    dictionaryInitController.reset({
      availability: {
        status: 'available',
        activeVersion: 'ecdict-05ed8d6e5d377d5e',
      },
      progress: {
        phase: 'ready',
        version: 'ecdict-05ed8d6e5d377d5e',
        activeVersion: 'ecdict-05ed8d6e5d377d5e',
        totalEntries: 38243,
        completedEntries: 38243,
        totalShards: 8,
        completedShards: 8,
        shardId: null,
        attempt: null,
      },
    });
    delete document.documentElement.dataset.theme;
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('切换主题和发音偏好持久化到 IndexedDB，且不写入 localStorage', async () => {
    const user = userEvent.setup();
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');

    renderApp('/settings');

    // Switch theme to dark
    const darkRadio = await screen.findByRole('radio', { name: '深色' });
    await vi.waitFor(() => expect((darkRadio as HTMLButtonElement).disabled).toBe(false));
    await user.click(darkRadio);

    await vi.waitFor(() => {
      expect(document.documentElement.dataset.theme).toBe('dark');
    });
    expect((await getSettings()).theme).toBe('dark');

    // Switch theme to light
    await user.click(screen.getByRole('radio', { name: '浅色' }));
    await vi.waitFor(() => {
      expect(document.documentElement.dataset.theme).toBe('light');
    });
    expect((await getSettings()).theme).toBe('light');

    // Switch pronunciation to en-US
    await user.click(screen.getByRole('radio', { name: '美音 (en-US)' }));
    await vi.waitFor(async () => {
      expect((await getSettings()).pronunciation).toBe('en-US');
    });

    // Must never use localStorage as a second settings store
    expect(setItemSpy).not.toHaveBeenCalled();

    // Unimplemented phase 3-4 controls must not be shown
    expect(screen.queryByText(/拼写/)).toBeNull();
    expect(screen.queryByText(/统计/)).toBeNull();
    expect(screen.queryByRole('button', { name: /备份/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /备份/ })).toBeNull();
    expect(screen.getByText(/备份功能上线前，请仅使用测试词本/)).toBeTruthy();
  });

  it('支持修改 FSRS 期望记忆保持率、学习日切换时间与跨词本到期复习开关，且不写入 localStorage', async () => {
    const user = userEvent.setup();
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');

    renderApp('/settings');

    const retentionSelect = (await screen.findByLabelText('FSRS 期望记忆保持率')) as HTMLSelectElement;
    await vi.waitFor(() => expect(retentionSelect.disabled).toBe(false));
    expect(retentionSelect.value).toBe('0.9');
    expect(screen.getByText(/调整后对后续评分生效，不会立即重排已有卡片的到期时间/)).toBeTruthy();

    await user.selectOptions(retentionSelect, '0.85');
    await vi.waitFor(async () => {
      expect((await getSettings()).desiredRetention).toBe(0.85);
    });

    const boundarySelect = screen.getByLabelText('学习日切换时间') as HTMLSelectElement;
    expect(boundarySelect.value).toBe('240');
    await user.selectOptions(boundarySelect, '300');
    await vi.waitFor(async () => {
      expect((await getSettings()).dayBoundaryMinutes).toBe(300);
    });

    const acrossSwitch = screen.getByRole('switch', { name: '复习所有单词本的到期单词' });
    expect(acrossSwitch.getAttribute('aria-checked')).toBe('false');
    await user.click(acrossSwitch);
    await vi.waitFor(async () => {
      expect((await getSettings()).reviewAcrossWordbooks).toBe(true);
      expect(acrossSwitch.getAttribute('aria-checked')).toBe('true');
    });

    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it('显示词典版本、ECDICT 授权信息，并支持点击检查更新', async () => {
    const user = userEvent.setup();
    renderApp('/settings');

    expect(await screen.findByText('ecdict-05ed8d6e5d377d5e')).toBeTruthy();
    expect(screen.getByText('38,243 条')).toBeTruthy();
    expect(screen.getByText(/Copyright \(c\) 2025 Linwei/)).toBeTruthy();

    const beforeCalls = dictionaryInitMock.initializeDictionary.mock.calls.length;
    await user.click(screen.getByRole('button', { name: '检查更新' }));
    expect(dictionaryInitMock.initializeDictionary.mock.calls.length).toBe(beforeCalls + 1);
  });

  it('P3-3：当前浏览器不支持 Web Speech API 时禁用试听按钮', async () => {
    const origSynth = Object.getOwnPropertyDescriptor(window, 'speechSynthesis');
    delete (window as { speechSynthesis?: unknown }).speechSynthesis;
    try {
      renderApp('/settings');
      expect(await screen.findByText('当前浏览器不支持语音朗读')).toBeTruthy();
      const previewBtn = screen.getByRole('button', { name: '试听' }) as HTMLButtonElement;
      expect(previewBtn.disabled).toBe(true);
    } finally {
      if (origSynth) {
        Object.defineProperty(window, 'speechSynthesis', origSynth);
      }
    }
  });
});
