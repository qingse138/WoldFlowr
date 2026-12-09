// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePresentationTimer } from '../usePresentationTimer';

function setDocumentVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: state,
  });
  document.dispatchEvent(new Event('visibilitychange'));
}

describe('usePresentationTimer 前台可见性学习计时', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 8, 10, 0, 0));
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
  });

  it('页面隐藏时暂停计时，恢复可见后继续累计，切换 operationId 时重置', () => {
    const { result, rerender } = renderHook(
      ({ operationId, paused }: { operationId: string | null; paused?: boolean }) =>
        usePresentationTimer({ operationId, paused }),
      { initialProps: { operationId: 'op-1', paused: false } },
    );

    // 前台展示 4 秒
    vi.setSystemTime(new Date(2026, 11, 8, 10, 0, 4));
    act(() => {
      setDocumentVisibility('hidden');
    });

    // 后台停留 30 秒不应计入
    vi.setSystemTime(new Date(2026, 11, 8, 10, 0, 34));
    act(() => {
      setDocumentVisibility('visible');
    });

    // 再在前台停留 3.5 秒 -> 合计 7500ms
    vi.setSystemTime(new Date(2026, 11, 8, 10, 0, 37, 500));
    expect(result.current.snapshotAndPause()).toBe(7500);

    // snapshotAndPause 后暂停，时间继续推进不会再累加
    vi.setSystemTime(new Date(2026, 11, 8, 10, 0, 50));
    expect(result.current.snapshotAndPause()).toBe(7500);

    // 切换到新 operationId 重置计时
    rerender({ operationId: 'op-2', paused: false });
    vi.setSystemTime(new Date(2026, 11, 8, 10, 0, 52));
    expect(result.current.snapshotAndPause()).toBe(2000);
  });

  it('提交锁定期间 paused=true 暂停计时，若提交失败恢复 paused=false 后继续累计', () => {
    const { result, rerender } = renderHook(
      ({ operationId, paused }: { operationId: string | null; paused?: boolean }) =>
        usePresentationTimer({ operationId, paused }),
      { initialProps: { operationId: 'op-retry', paused: false } },
    );

    vi.setSystemTime(new Date(2026, 11, 8, 10, 0, 2));
    rerender({ operationId: 'op-retry', paused: true });

    // 提交中经过 10 秒不计入
    vi.setSystemTime(new Date(2026, 11, 8, 10, 0, 12));
    rerender({ operationId: 'op-retry', paused: false });

    // 恢复后又看 1.5 秒 -> 共 3500ms
    vi.setSystemTime(new Date(2026, 11, 8, 10, 0, 13, 500));
    expect(result.current.snapshotAndPause()).toBe(3500);
  });
});
