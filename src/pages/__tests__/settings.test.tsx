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

    // Unimplemented phase 2-4 controls must not be shown
    expect(screen.queryByText(/FSRS/)).toBeNull();
    expect(screen.queryByText(/每日计划/)).toBeNull();
    expect(screen.queryByText(/备份/)).toBeNull();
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
