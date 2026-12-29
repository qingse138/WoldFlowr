// @vitest-environment jsdom
import { StrictMode, useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LearningRecordsExportPanel } from '../../components/LearningRecordsExportPanel';
import { WordbookExportSheet } from '../../components/WordbookExportSheet';
import { DataGenerationProvider } from '../../hooks/useDataGeneration';
import { userStore, userTableNames, type UserTableName } from '../../db/database';
import {
  activateDictionaryVersion,
  commitDictionaryShard,
  stageDictionaryVersion,
} from '../../db/dictionary-import';
import { db } from '../../db/instance';
import * as clock from '../../lib/clock';
import { createWordId, normalizeWordForMatch } from '../../lib/word-identity';
import * as dataGenerationService from '../../services/data-generation';
import { saveWordNote } from '../../services/dictionary';
import * as exportService from '../../services/export';
import { addWordbookWords, createWordbook } from '../../services/wordbooks';
import type { DictionaryEntry, WordId } from '../../types';
import { resetDb } from './helpers';

const FIXED_TIME = new Date(2028, 1, 15, 14, 30, 0);

function makeDictEntry(word: string, translation = `n. ${word}`): DictionaryEntry {
  return {
    id: createWordId(word),
    word,
    normalizedWord: normalizeWordForMatch(word),
    phonetic: `${word}-ph`,
    translation,
    definition: `def ${word}`,
    partOfSpeech: 'n',
    inflections: [{ label: '复数', form: `${word}s` }],
    tags: ['ky'],
    collins: 3,
    oxford: true,
  };
}

async function seedDict(words: DictionaryEntry[]) {
  await stageDictionaryVersion(db, undefined, 'test-dict-v1', [{ id: 's0', entryCount: words.length }]);
  await commitDictionaryShard(db, 'test-dict-v1', 's0', words);
  await activateDictionaryVersion(db, 'test-dict-v1');
}

async function snapshotAllTables() {
  const entries = await Promise.all(
    userTableNames.map(async (name: UserTableName) => [
      name,
      await db.table(userStore(name)).toArray(),
    ] as const),
  );
  return {
    generation: await dataGenerationService.getDataGeneration(),
    tables: Object.fromEntries(entries),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(async () => {
  await resetDb();
  localStorage.clear();
  sessionStorage.clear();
  vi.spyOn(clock, 'now').mockImplementation(() => FIXED_TIME);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete (navigator as unknown as Record<string, unknown>).share;
  delete (navigator as unknown as Record<string, unknown>).canShare;
});

describe('PR #24 审查修复：P2-1 前台复核在途交付保护（CE-7a–h，词本与学习记录双面板）', () => {
  it('CE-7a–h 单词本导出：在途阻断下载与同事件循环分享、重叠复核、普通读取失败重试、关闭/切本/StrictMode 与合法同步分享', async () => {
    const user = userEvent.setup();
    const alpha = makeDictEntry('alpha', '阿尔法');
    const beta = makeDictEntry('beta', '贝塔');
    await seedDict([alpha, beta]);
    const book1 = await createWordbook('复核词本A');
    const book2 = await createWordbook('复核词本B');
    await addWordbookWords(book1.id, [alpha.id]);
    await addWordbookWords(book2.id, [beta.id]);

    const shareCalls: File[] = [];
    const shareMock = vi.fn().mockImplementation((data: { files?: File[] }) => {
      if (data.files?.[0]) shareCalls.push(data.files[0]);
      return Promise.resolve();
    });
    Object.defineProperty(navigator, 'share', { configurable: true, value: shareMock });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true });

    const createUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test-wb');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const before = await snapshotAllTables();

    function SheetHarness() {
      const [open, setOpen] = useState(true);
      const [bookId, setBookId] = useState(book1.id);
      return (
        <StrictMode>
          <div>
            <button type="button" onClick={() => setOpen(false)}>
              close-sheet
            </button>
            <button type="button" onClick={() => setBookId(book2.id)}>
              switch-book
            </button>
            <WordbookExportSheet
              open={open}
              wordbookId={bookId}
              wordbookName={bookId === book1.id ? book1.name : book2.name}
              isActiveWordbook={true}
              onClose={() => setOpen(false)}
            />
          </div>
        </StrictMode>
      );
    }

    const { unmount } = render(
      <DataGenerationProvider restored={false}>
        <SheetHarness />
      </DataGenerationProvider>,
    );
    const dialog = await screen.findByRole('dialog', { name: '导出单词本' });
    await within(dialog).findByLabelText('TXT 导出预览');
    await user.click(within(dialog).getByRole('button', { name: '生成 TXT 文件' }));
    const currentResult = () => screen.getByRole('region', { name: '已生成的单词本导出文件' });
    await within(dialog).findByRole('region', { name: '已生成的单词本导出文件' });
    const shared = deferred<void>();

    // CE-7h: Legitimate share invokes navigator.share synchronously within click event.
    let syncCalled = false;
    shareMock.mockImplementationOnce(() => {
      syncCalled = true;
      return shared.promise;
    });
    fireEvent.click(within(currentResult()).getByRole('button', { name: '分享或保存文件' }));
    expect(syncCalled).toBe(true);
    expect(within(currentResult()).queryByRole('button', { name: '改用下载' })).toBeNull();
    await act(async () => {
      shared.resolve();
      await shared.promise;
    });
    await waitFor(() => {
      const region = within(currentResult());
      expect(region.getByText(/系统分享窗口已关闭/)).toBeTruthy();
      expect((region.getByRole('button', { name: '改用下载' }) as HTMLButtonElement).disabled).toBe(false);
    });
    const resultRegion = currentResult();
    shareMock.mockClear();
    createUrlSpy.mockClear();

    // CE-7a & CE-7b: Hold foreground getDataGeneration; dispatch focus & click BOTH share and fallback download in SAME event loop!
    const genDef1 = deferred<number>();
    const genSpy = vi.spyOn(dataGenerationService, 'getDataGeneration').mockReturnValueOnce(genDef1.promise);

    act(() => {
      window.dispatchEvent(new Event('focus'));
      // Same event loop click BEFORE React re-renders disabled prop:
      fireEvent.click(within(resultRegion).getByRole('button', { name: '分享或保存文件' }));
      fireEvent.click(within(resultRegion).getByRole('button', { name: '改用下载' }));
    });
    expect(shareMock).not.toHaveBeenCalled();
    expect(createUrlSpy).not.toHaveBeenCalled();
    expect((within(resultRegion).getByRole('button', { name: '分享或保存文件' }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(resultRegion).getByRole('button', { name: '改用下载' }) as HTMLButtonElement).disabled).toBe(true);

    // CE-7f: Trigger a second overlapping verification (pageshow) before first settles; resolve #1 FIRST -> MUST stay locked!
    const genDef2 = deferred<number>();
    genSpy.mockReturnValueOnce(genDef2.promise);
    act(() => {
      window.dispatchEvent(new Event('pageshow'));
    });

    await act(async () => {
      genDef1.resolve(before.generation);
      await Promise.resolve();
    });
    // Still locked because verification #2 is pending!
    expect((within(resultRegion).getByRole('button', { name: '分享或保存文件' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(resultRegion).getByRole('button', { name: '改用下载' }));
    expect(createUrlSpy).not.toHaveBeenCalled();

    // CE-7c: Now resolve #2 (same gen, same snapshot) -> unlocks without forcing regeneration!
    await act(async () => {
      genDef2.resolve(before.generation);
    });
    await waitFor(() => {
      expect((within(resultRegion).getByRole('button', { name: '分享或保存文件' }) as HTMLButtonElement).disabled).toBe(false);
    });
    fireEvent.click(within(resultRegion).getByRole('button', { name: '改用下载' }));
    expect(createUrlSpy).toHaveBeenCalledTimes(1);
    createUrlSpy.mockClear();

    // CE-7e: Ordinary read failure during foreground preview re-check keeps old file blocked until read-only retry succeeds!
    const origPreview = exportService.previewWordbookExport;
    const prevSpy = vi
      .spyOn(exportService, 'previewWordbookExport')
      .mockRejectedValueOnce(new Error('Transient IDB read error'));

    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(await within(dialog).findByText(/无法完成前台数据复核/)).toBeTruthy();
    expect((within(resultRegion).getByRole('button', { name: '分享或保存文件' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(resultRegion).getByRole('button', { name: '改用下载' }));
    expect(createUrlSpy).not.toHaveBeenCalled();

    // Retry succeeds -> old valid file becomes deliverable again.
    prevSpy.mockImplementation(origPreview);
    await user.click(within(dialog).getByRole('button', { name: '重新核对最新数据' }));
    await waitFor(() => {
      expect((within(resultRegion).getByRole('button', { name: '分享或保存文件' }) as HTMLButtonElement).disabled).toBe(false);
    });
    prevSpy.mockRestore();

    // CE-7g: Switch wordbook while a verification is in-flight -> late verification callback must NOT pollute book2!
    const lateShare = deferred<void>();
    shareMock.mockReturnValueOnce(lateShare.promise);
    fireEvent.click(within(currentResult()).getByRole('button', { name: '分享或保存文件' }));
    expect(shareMock).toHaveBeenCalledTimes(1);
    const lateGenDef = deferred<number>();
    genSpy.mockReturnValueOnce(lateGenDef.promise);
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await user.click(screen.getByRole('button', { name: 'switch-book' }));
    await within(dialog).findByText(/复核词本B/);
    await act(async () => {
      lateGenDef.reject(new Error('late error from book1'));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(within(dialog).getByLabelText('TXT 导出预览').textContent).toBe('beta');
    });
    expect(within(dialog).queryByText(/当前无法确认本地数据代次/)).toBeNull();

    // CE-7d: Silent restore (generation 0 -> 1) invalidates generated file & locks!
    await user.click(within(dialog).getByRole('button', { name: '生成 TXT 文件' }));
    await within(dialog).findByRole('region', { name: '已生成的单词本导出文件' });
    await act(async () => {
      lateShare.resolve();
      await lateShare.promise;
    });
    expect(within(currentResult()).queryByText(/系统分享窗口已关闭/)).toBeNull();
    expect(within(currentResult()).queryByRole('button', { name: '改用下载' })).toBeNull();
    genSpy.mockResolvedValueOnce(before.generation + 1);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(await within(dialog).findByText(/数据已发生完整恢复/)).toBeTruthy();
    expect(within(dialog).queryByRole('region', { name: '已生成的单词本导出文件' })).toBeNull();

    unmount();
    expect(await snapshotAllTables()).toEqual(before);
  });

  it('CE-7a–h 学习记录导出：前台复核在途阻断同事件循环下载/分享、重叠复核与普通读取失败重试', async () => {
    const user = userEvent.setup();
    const apple = makeDictEntry('apple');
    await seedDict([apple]);
    await db.recallReviews.add({
      id: 'rr-ce7',
      wordId: apple.id,
      sessionId: 'sess-ce7',
      studyDate: '2028-02-15',
      reviewedAt: +FIXED_TIME,
      task: 'new',
      rating: 'Good',
    });

    const shareMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'share', { configurable: true, value: shareMock });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true });
    const createUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test-rec');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const before = await snapshotAllTables();
    const { unmount } = render(
      <StrictMode>
        <DataGenerationProvider restored={false}>
          <LearningRecordsExportPanel />
        </DataGenerationProvider>
      </StrictMode>,
    );

    await screen.findByRole('table', { name: '学习记录 CSV 预览' });
    await user.click(screen.getByRole('button', { name: '生成 CSV 文件' }));
    const resultRegion = await screen.findByRole('region', { name: '已生成的学习记录导出文件' });

    // CE-7b: Same-event-loop focus + click share = ZERO share calls!
    const genDef1 = deferred<number>();
    const genSpy = vi.spyOn(dataGenerationService, 'getDataGeneration').mockReturnValueOnce(genDef1.promise);
    act(() => {
      window.dispatchEvent(new Event('focus'));
      fireEvent.click(within(resultRegion).getByRole('button', { name: '分享或保存文件' }));
    });
    expect(shareMock).not.toHaveBeenCalled();

    // CE-7f: Overlapping visibilitychange while focus is in-flight.
    const genDef2 = deferred<number>();
    genSpy.mockReturnValueOnce(genDef2.promise);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await act(async () => {
      genDef1.resolve(before.generation);
      await Promise.resolve();
    });
    expect((within(resultRegion).getByRole('button', { name: '分享或保存文件' }) as HTMLButtonElement).disabled).toBe(true);

    await act(async () => {
      genDef2.resolve(before.generation);
    });
    await waitFor(() => {
      expect((within(resultRegion).getByRole('button', { name: '分享或保存文件' }) as HTMLButtonElement).disabled).toBe(false);
    });

    // CE-7e: Ordinary preview failure during foreground verify keeps file paused until retry.
    const origRecPreview = exportService.previewLearningRecordsExport;
    const recPrevSpy = vi
      .spyOn(exportService, 'previewLearningRecordsExport')
      .mockRejectedValueOnce(new Error('Transient records read failure'));
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(await screen.findByText(/无法完成前台数据复核/)).toBeTruthy();
    expect((within(resultRegion).getByRole('button', { name: '分享或保存文件' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(resultRegion).getByRole('button', { name: '分享或保存文件' }));
    expect(shareMock).not.toHaveBeenCalled();

    recPrevSpy.mockImplementation(origRecPreview);
    await user.click(screen.getByRole('button', { name: '重新核对最新数据' }));
    await waitFor(() => {
      expect((within(resultRegion).getByRole('button', { name: '分享或保存文件' }) as HTMLButtonElement).disabled).toBe(false);
    });

    // CE-7h: Verified click invokes navigator.share synchronously.
    let syncShare = false;
    shareMock.mockImplementationOnce(() => {
      syncShare = true;
      return Promise.resolve();
    });
    fireEvent.click(within(resultRegion).getByRole('button', { name: '分享或保存文件' }));
    expect(syncShare).toBe(true);
    await within(resultRegion).findByText(/系统分享窗口已关闭/);

    // CE-7d: Silent restore locks and removes stale file.
    genSpy.mockResolvedValueOnce(before.generation + 1);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(await screen.findByText(/数据已发生完整恢复/)).toBeTruthy();
    expect(screen.queryByRole('region', { name: '已生成的学习记录导出文件' })).toBeNull();

    unmount();
    expect(createUrlSpy).not.toHaveBeenCalled();
    expect(await snapshotAllTables()).toEqual(before);
  });
});

describe('PR #24 审查修复：P2-2 部分导出授权精确绑定（CE-9a–h）', () => {
  it('CE-9a–h：缺失增减、同数量换词、超样本修改、生成前竞态、全恢复与普通刷新保留授权', async () => {
    const user = userEvent.setup();
    const w1 = makeDictEntry('alpha');
    const w2 = makeDictEntry('beta');
    const w3 = makeDictEntry('gamma');
    await seedDict([w1, w2, w3]);

    const book = await createWordbook('部分导出授权本');
    const missing: WordId[] = Array.from({ length: 8 }, (_, i) => createWordId(`ghost${i + 1}`));
    await db.wordbookMembers.bulkAdd([
      { wordbookId: book.id, wordId: w1.id, position: 0 },
      { wordbookId: book.id, wordId: w2.id, position: 1 },
      { wordbookId: book.id, wordId: w3.id, position: 2 },
      { wordbookId: book.id, wordId: missing[0], position: 3 },
    ]);

    function RerenderHarness() {
      const [tick, setTick] = useState(0);
      return (
        <div>
          <button type="button" onClick={() => setTick((t) => t + 1)}>
            parent-rerender-{tick}
          </button>
          <WordbookExportSheet
            open={true}
            wordbookId={book.id}
            wordbookName={book.name}
            isActiveWordbook={true}
            onClose={() => {}}
          />
        </div>
      );
    }

    render(
      <DataGenerationProvider restored={false}>
        <RerenderHarness />
      </DataGenerationProvider>,
    );
    const dialog = await screen.findByRole('dialog', { name: '导出单词本' });
    await within(dialog).findByText(/无法解析 1 词/);

    const optIn1 = within(dialog).getByRole('checkbox', { name: /仅导出可解析的 3 个词条/ }) as HTMLInputElement;
    expect(optIn1.checked).toBe(false);
    await user.click(optIn1);
    expect(optIn1.checked).toBe(true);

    // CE-9g: Ordinary parent re-render AND foreground focus with identical missing set retain authorization!
    await user.click(screen.getByRole('button', { name: 'parent-rerender-0' }));
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => {
      expect(within(dialog).queryByText(/正在复核本地最新数据/)).toBeNull();
      expect(
        (within(dialog).getByRole('checkbox', { name: /仅导出可解析的 3 个词条/ }) as HTMLInputElement).checked,
      ).toBe(true);
    });

    // CE-9a: Missing increases from 1 -> 3 -> foreground focus invalidates previous authorization!
    await db.wordbookMembers.bulkDelete([
      [book.id, w2.id],
      [book.id, w3.id],
    ]);
    await db.wordbookMembers.bulkAdd([
      { wordbookId: book.id, wordId: missing[1], position: 1 },
      { wordbookId: book.id, wordId: missing[2], position: 2 },
    ]);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    const optInAfterIncrease = (await within(dialog).findByRole('checkbox', {
      name: /仅导出可解析的 1 个词条（跳过 3 个无法解析词条）/,
    })) as HTMLInputElement;
    expect(optInAfterIncrease.checked).toBe(false);
    expect((within(dialog).getByRole('button', { name: '生成 TXT 文件' }) as HTMLButtonElement).disabled).toBe(true);

    // Authorize 3 missing, then CE-9b: 3 missing -> 1 missing -> must invalidate!
    await user.click(optInAfterIncrease);
    expect(optInAfterIncrease.checked).toBe(true);
    await db.wordbookMembers.bulkDelete([
      [book.id, missing[1]],
      [book.id, missing[2]],
    ]);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    const optInAfterDecrease = (await within(dialog).findByRole('checkbox', {
      name: /仅导出可解析的 1 个词条（跳过 1 个无法解析词条）/,
    })) as HTMLInputElement;
    expect(optInAfterDecrease.checked).toBe(false);

    // Authorize missing[0], then CE-9c: same count (1) but swapped to missing[3] -> must invalidate!
    await user.click(optInAfterDecrease);
    expect(optInAfterDecrease.checked).toBe(true);
    await db.wordbookMembers.delete([book.id, missing[0]]);
    await db.wordbookMembers.add({ wordbookId: book.id, wordId: missing[3], position: 3 });
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => {
      expect(
        (within(dialog).getByRole('checkbox', { name: /仅导出可解析的 1 个词条/ }) as HTMLInputElement).checked,
      ).toBe(false);
    });

    // CE-9d: > 5 missing (7 missing), authorize, then replace 7th missing beyond sample limit -> must invalidate!
    await db.wordbookMembers.where('wordbookId').equals(book.id).delete();
    await db.wordbookMembers.bulkAdd([
      { wordbookId: book.id, wordId: w1.id, position: 0 },
      ...missing.slice(0, 7).map((wordId, idx) => ({ wordbookId: book.id, wordId, position: idx + 1 })),
    ]);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    const optIn7 = (await within(dialog).findByRole('checkbox', {
      name: /仅导出可解析的 1 个词条（跳过 7 个无法解析词条）/,
    })) as HTMLInputElement;
    await user.click(optIn7);
    expect(optIn7.checked).toBe(true);

    // CE-9e: Replace 7th missing word BEFORE clicking Generate (without triggering focus first)!
    await db.wordbookMembers.delete([book.id, missing[6]]);
    await db.wordbookMembers.add({ wordbookId: book.id, wordId: missing[7], position: 7 });
    await user.click(within(dialog).getByRole('button', { name: '生成 TXT 文件' }));

    // Must stop delivery (no result card), refresh preview, and clear authorization!
    expect(await within(dialog).findByText(/无法解析的词条范围在生成前已发生变化/)).toBeTruthy();
    expect(within(dialog).queryByRole('region', { name: '已生成的单词本导出文件' })).toBeNull();
    await waitFor(() => {
      expect(
        (within(dialog).getByRole('checkbox', { name: /仅导出可解析的 1 个词条（跳过 7 个无法解析词条）/ }) as HTMLInputElement)
          .checked,
      ).toBe(false);
    });

    // CE-9f: All unresolved removed -> becomes cleanly full exportable.
    await db.wordbookMembers.where('wordbookId').equals(book.id).delete();
    await db.wordbookMembers.add({ wordbookId: book.id, wordId: w1.id, position: 0 });
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => {
      expect(within(dialog).queryByText(/无法解析/)).toBeNull();
      expect((within(dialog).getByRole('button', { name: '生成 TXT 文件' }) as HTMLButtonElement).disabled).toBe(false);
    });

    // CE-9h: Delete book -> shows missing-book error and disables generation.
    await db.wordbooks.delete(book.id);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(await within(dialog).findByText(/找不到该单词本，可能已在其他页面被删除/)).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: '生成 TXT 文件' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('PR #24 审查修复：P3-1 私人字段跨会话与切本重置 + P1-1 UI 快照更新', () => {
  it('P3-1：关闭重开（按钮/Escape/遮罩）、切换 wordbookId、CSV→TXT→CSV 均清除私人字段，普通刷新保留，重新生成 CSV 零隐私泄漏', async () => {
    const user = userEvent.setup();
    const alpha = makeDictEntry('alpha', '阿尔法');
    const beta = makeDictEntry('beta', '贝塔');
    await seedDict([alpha, beta]);
    const book1 = await createWordbook('隐私本1');
    const book2 = await createWordbook('隐私本2');
    await addWordbookWords(book1.id, [alpha.id]);
    await addWordbookWords(book2.id, [beta.id]);
    await saveWordNote(alpha.id, { text: '绝密笔记ALPHA', examples: ['绝密例句ALPHA'] });
    await saveWordNote(beta.id, { text: '绝密笔记BETA', examples: ['绝密例句BETA'] });

    const before = await snapshotAllTables();
    const capturedBlobs: string[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob: Blob | MediaSource) => {
      if (blob instanceof Blob) {
        void blob.text().then((text) => capturedBlobs.push(text));
      }
      return 'blob:csv-check';
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    function P3Harness() {
      const [open, setOpen] = useState(true);
      const [bookId, setBookId] = useState(book1.id);
      const [tick, setTick] = useState(0);
      return (
        <div>
          <button type="button" onClick={() => setOpen(true)}>
            reopen
          </button>
          <button type="button" onClick={() => setBookId(book2.id)}>
            switch-to-book2
          </button>
          <button type="button" onClick={() => setTick((t) => t + 1)}>
            rerender-{tick}
          </button>
          <WordbookExportSheet
            open={open}
            wordbookId={bookId}
            wordbookName={bookId === book1.id ? book1.name : book2.name}
            isActiveWordbook={true}
            onClose={() => setOpen(false)}
          />
        </div>
      );
    }

    render(
      <DataGenerationProvider restored={false}>
        <P3Harness />
      </DataGenerationProvider>,
    );
    let dialog = await screen.findByRole('dialog', { name: '导出单词本' });
    await within(dialog).findByLabelText('TXT 导出预览');

    // Select CSV + 个人笔记 + 背诵学习状态.
    await user.click(within(dialog).getByRole('radio', { name: 'CSV 表格' }));
    await user.click(within(dialog).getByRole('checkbox', { name: '个人笔记' }));
    await user.click(within(dialog).getByRole('checkbox', { name: '背诵学习状态' }));
    expect(within(dialog).getByText(/导出文件为本地明文/)).toBeTruthy();

    // Ordinary parent re-render & background focus MUST keep current session choices!
    await user.click(screen.getByRole('button', { name: 'rerender-0' }));
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => {
      expect(within(dialog).queryByText(/正在复核本地最新数据/)).toBeNull();
      expect((within(dialog).getByRole('checkbox', { name: '个人笔记' }) as HTMLInputElement).checked).toBe(true);
      expect((within(dialog).getByRole('checkbox', { name: '背诵学习状态' }) as HTMLInputElement).checked).toBe(true);
    });

    // 1. Same session: CSV -> TXT -> CSV clears private fields!
    await user.click(within(dialog).getByRole('radio', { name: 'TXT 纯单词' }));
    await within(dialog).findByLabelText('TXT 导出预览');
    await user.click(within(dialog).getByRole('radio', { name: 'CSV 表格' }));
    expect((within(dialog).getByRole('checkbox', { name: '个人笔记' }) as HTMLInputElement).checked).toBe(false);
    expect((within(dialog).getByRole('checkbox', { name: '背诵学习状态' }) as HTMLInputElement).checked).toBe(false);
    expect(within(dialog).queryByText(/导出文件为本地明文/)).toBeNull();

    // 2. Re-check 个人笔记, then close via Close button -> reopen same book -> resets to TXT & default CSV!
    await user.click(within(dialog).getByRole('checkbox', { name: '个人笔记' }));
    await user.click(within(dialog).getAllByRole('button', { name: '关闭' })[1]);
    expect(screen.queryByRole('dialog', { name: '导出单词本' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'reopen' }));
    dialog = await screen.findByRole('dialog', { name: '导出单词本' });
    expect((within(dialog).getByRole('radio', { name: 'TXT 纯单词' }) as HTMLInputElement).getAttribute('aria-checked')).toBe('true');

    // Switch to CSV -> private fields all unchecked, generate & download default CSV -> verify ZERO private note leakage!
    await user.click(within(dialog).getByRole('radio', { name: 'CSV 表格' }));
    expect((within(dialog).getByRole('checkbox', { name: '个人笔记' }) as HTMLInputElement).checked).toBe(false);
    await within(dialog).findByRole('table', { name: 'CSV 导出预览' });
    await user.click(within(dialog).getByRole('button', { name: '生成 CSV 文件' }));
    const resRegion = await within(dialog).findByRole('region', { name: '已生成的单词本导出文件' });
    await user.click(within(resRegion).getByRole('button', { name: '下载导出文件' }));
    await waitFor(() => expect(capturedBlobs).toHaveLength(1));
    expect(capturedBlobs[0]).toContain('alpha');
    expect(capturedBlobs[0]).not.toContain('绝密笔记ALPHA');
    expect(capturedBlobs[0]).not.toContain('绝密例句ALPHA');

    // 3. Re-check 个人笔记, close via Escape -> reopen -> resets to TXT!
    await user.click(within(dialog).getByRole('checkbox', { name: '个人笔记' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: '导出单词本' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'reopen' }));
    dialog = await screen.findByRole('dialog', { name: '导出单词本' });
    expect((within(dialog).getByRole('radio', { name: 'TXT 纯单词' }) as HTMLInputElement).getAttribute('aria-checked')).toBe('true');

    // 3b. Re-check CSV + 个人笔记, close via backdrop click -> reopen -> resets to TXT!
    await user.click(within(dialog).getByRole('radio', { name: 'CSV 表格' }));
    await user.click(within(dialog).getByRole('checkbox', { name: '个人笔记' }));
    fireEvent.click(dialog.parentElement!);
    expect(screen.queryByRole('dialog', { name: '导出单词本' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'reopen' }));
    dialog = await screen.findByRole('dialog', { name: '导出单词本' });
    expect((within(dialog).getByRole('radio', { name: 'TXT 纯单词' }) as HTMLInputElement).getAttribute('aria-checked')).toBe('true');

    // 4. Re-check CSV + 个人笔记, switch wordbookId WITHOUT unmounting -> resets to TXT & default CSV!
    await user.click(within(dialog).getByRole('radio', { name: 'CSV 表格' }));
    await user.click(within(dialog).getByRole('checkbox', { name: '个人笔记' }));
    await user.click(screen.getByRole('button', { name: 'switch-to-book2' }));
    await within(dialog).findByText(/隐私本2/);
    await waitFor(() => {
      expect(within(dialog).getByLabelText('TXT 导出预览').textContent).toBe('beta');
    });
    expect((within(dialog).getByRole('radio', { name: 'TXT 纯单词' }) as HTMLInputElement).getAttribute('aria-checked')).toBe('true');
    await user.click(within(dialog).getByRole('radio', { name: 'CSV 表格' }));
    expect((within(dialog).getByRole('checkbox', { name: '个人笔记' }) as HTMLInputElement).checked).toBe(false);

    // Zero storage persistence & zero DB writes.
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    expect(await snapshotAllTables()).toEqual(before);
  });

  it('P1-1 UI：100 词本第 80 词笔记更新后前台复核使旧文件失效，预览与生成间变化同步更新预览并提示', async () => {
    const user = userEvent.setup();
    const entries = Array.from({ length: 100 }, (_, i) =>
      makeDictEntry(`item${String(i + 1).padStart(3, '0')}`, `译${i + 1}`),
    );
    await seedDict(entries);
    const book = await createWordbook('百词UI本');
    await addWordbookWords(
      book.id,
      entries.map((e) => e.id),
    );
    await saveWordNote(entries[79].id, { text: '第80词原笔记N1', examples: [] });

    render(
      <DataGenerationProvider restored={false}>
        <WordbookExportSheet
          open={true}
          wordbookId={book.id}
          wordbookName={book.name}
          isActiveWordbook={true}
          onClose={() => {}}
        />
      </DataGenerationProvider>,
    );

    const dialog = await screen.findByRole('dialog', { name: '导出单词本' });
    await within(dialog).findByLabelText('TXT 导出预览');
    await user.click(within(dialog).getByRole('radio', { name: 'CSV 表格' }));
    await user.click(within(dialog).getByRole('checkbox', { name: '个人笔记' }));
    await waitFor(() => {
      const table = within(dialog).getByRole('table', { name: 'CSV 导出预览' });
      expect(within(table).getByText('个人笔记')).toBeTruthy();
    });

    // Generate file A.
    await user.click(within(dialog).getByRole('button', { name: '生成 CSV 文件' }));
    expect(await within(dialog).findByRole('region', { name: '已生成的单词本导出文件' })).toBeTruthy();

    // Mutate 80th word note N1 -> N2 in DB -> foreground focus invalidates file A!
    await db.wordNotes.update(entries[79].id, { text: '第80词新笔记N2' });
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(await within(dialog).findByText(/本地数据已更新，旧导出文件已失效/)).toBeTruthy();
    expect(within(dialog).queryByRole('region', { name: '已生成的单词本导出文件' })).toBeNull();

    // Mutate 80th word note AGAIN (N2 -> N3) AFTER preview refreshed, BEFORE clicking Generate ->
    // generating detects preview-vs-generate snapshot change, notices user & refreshes preview!
    await db.wordNotes.update(entries[79].id, { text: '第80词最新笔记N3' });
    await user.click(within(dialog).getByRole('button', { name: '生成 CSV 文件' }));
    expect(await within(dialog).findByText(/词本数据在预览后已更新，已按最新数据生成导出文件/)).toBeTruthy();
    expect(await within(dialog).findByRole('region', { name: '已生成的单词本导出文件' })).toBeTruthy();
  });
});

describe('PR #24 第二轮定向修复：NEW-P1-1 与 NEW-P1-2 迟到生成与授权撤销隔离（NB-1a–e / NB-5a–e）', () => {
  it('NB-1a & NB-1c（词本）：生成 A 挂起期间前台复核更新为 B，旧 A 的 resolve/reject/finally 迟到均不交付也不污染新生成 B', async () => {
    const user = userEvent.setup();
    const w1 = makeDictEntry('alpha', '译A');
    await seedDict([w1]);
    const book = await createWordbook('NB1词本');
    await addWordbookWords(book.id, [w1.id]);
    await saveWordNote(w1.id, { text: '原笔记A', examples: [] });

    const shareMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'share', { configurable: true, value: shareMock });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => false });
    const capturedBlobs: string[] = [];
    const createUrlSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation((blob: Blob | MediaSource) => {
      if (blob instanceof Blob) {
        void blob.text().then((t) => capturedBlobs.push(t));
      }
      return 'blob:nb1-wb';
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    // Pre-compute genuine stale result A before mutating DB.
    const realExportWordbook = exportService.exportWordbook;
    const staleResultA = await realExportWordbook({
      wordbookId: book.id,
      format: 'csv',
      fields: ['word', 'phonetic', 'translation', 'noteText'],
    });
    expect(staleResultA.content).toContain('原笔记A');

    render(
      <DataGenerationProvider restored={false}>
        <WordbookExportSheet
          open={true}
          wordbookId={book.id}
          wordbookName={book.name}
          isActiveWordbook={true}
          onClose={() => {}}
        />
      </DataGenerationProvider>,
    );

    const dialog = await screen.findByRole('dialog', { name: '导出单词本' });
    await within(dialog).findByLabelText('TXT 导出预览');
    await user.click(within(dialog).getByRole('radio', { name: 'CSV 表格' }));
    await user.click(within(dialog).getByRole('checkbox', { name: '个人笔记' }));
    await waitFor(() => {
      const table = within(dialog).getByRole('table', { name: 'CSV 导出预览' });
      expect(within(table).getByText('原笔记A')).toBeTruthy();
    });

    // NB-1a: Start generation A (hangs, intentionally ignoring AbortSignal!).
    const defA = deferred<Awaited<ReturnType<typeof realExportWordbook>>>();
    const exportSpy = vi.spyOn(exportService, 'exportWordbook').mockImplementationOnce(() => defA.promise);

    await user.click(within(dialog).getByRole('button', { name: '生成 CSV 文件' }));
    expect(exportSpy).toHaveBeenCalledTimes(1);

    // Peer edits note -> snapshot B; foreground focus finishes and updates preview to B!
    await db.wordNotes.update(w1.id, { text: '新笔记B' });
    const afterEditBaseline = await snapshotAllTables();
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => {
      const table = within(dialog).getByRole('table', { name: 'CSV 导出预览' });
      expect(within(table).getByText('新笔记B')).toBeTruthy();
      expect(within(dialog).getByText(/正在进行的导出已失效/)).toBeTruthy();
    });

    // Late resolve of A MUST NOT render stale file A or allow download/share!
    await act(async () => {
      defA.resolve(staleResultA);
      await Promise.resolve();
    });
    expect(within(dialog).queryByRole('region', { name: '已生成的单词本导出文件' })).toBeNull();
    expect(within(within(dialog).getByRole('table', { name: 'CSV 导出预览' })).getByText('新笔记B')).toBeTruthy();
    expect(shareMock).not.toHaveBeenCalled();
    expect(createUrlSpy).not.toHaveBeenCalled();

    // NB-1c: Start A2 -> mutate to C -> focus invalidates A2 -> user starts B2 (pending) ->
    // late A2 REJECTS (and runs finally) while B2 is still pending -> MUST NOT unlock or show A2 error on B2!
    const defA2 = deferred<Awaited<ReturnType<typeof realExportWordbook>>>();
    const defB2 = deferred<Awaited<ReturnType<typeof realExportWordbook>>>();
    exportSpy.mockImplementationOnce(() => defA2.promise);
    exportSpy.mockImplementationOnce(() => defB2.promise);

    await user.click(within(dialog).getByRole('button', { name: '生成 CSV 文件' }));
    await db.wordNotes.update(w1.id, { text: '最新笔记C' });
    const afterCBaseline = await snapshotAllTables();
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => {
      const table = within(dialog).getByRole('table', { name: 'CSV 导出预览' });
      expect(within(table).getByText('最新笔记C')).toBeTruthy();
    });

    // Start new generation B2 for C -> B2 is now generating.
    await user.click(within(dialog).getByRole('button', { name: '生成 CSV 文件' }));
    expect(await within(dialog).findByRole('button', { name: '取消生成' })).toBeTruthy();

    // Reject late A2 while B2 is still pending!
    await act(async () => {
      defA2.reject(new Error('late A2 failure should be ignored'));
      await Promise.resolve();
    });
    // B2 MUST remain generating (not unlocked by A2's finally) and have zero A2 error banner!
    expect(within(dialog).getByRole('button', { name: '取消生成' })).toBeTruthy();
    expect(within(dialog).queryByText(/late A2 failure/)).toBeNull();
    expect(within(dialog).queryByText(/生成导出文件失败/)).toBeNull();
    expect(within(dialog).queryByRole('region', { name: '已生成的单词本导出文件' })).toBeNull();

    // Now resolve B2 with genuine result C -> B2 renders and downloads cleanly with '最新笔记C'!
    exportSpy.mockRestore();
    const realResultC = await realExportWordbook({
      wordbookId: book.id,
      format: 'csv',
      fields: ['word', 'phonetic', 'translation', 'noteText'],
    });
    await act(async () => {
      defB2.resolve(realResultC);
    });
    const resultRegion = await within(dialog).findByRole('region', { name: '已生成的单词本导出文件' });
    await user.click(within(resultRegion).getByRole('button', { name: '下载导出文件' }));
    await waitFor(() => expect(capturedBlobs).toHaveLength(1));
    expect(capturedBlobs[0]).toContain('最新笔记C');
    expect(capturedBlobs[0]).not.toContain('原笔记A');
    expect(capturedBlobs[0]).not.toContain('新笔记B');

    expect(afterEditBaseline.generation).toBe(afterCBaseline.generation);
    expect(await snapshotAllTables()).toEqual(afterCBaseline);
  });

  it('NB-1b & NB-1c（学习记录）：1 条记录生成 A 挂起，新增第 2 条记录并复核后，旧 A 迟到 resolve/reject 均不覆盖新预览与新生成 B', async () => {
    const user = userEvent.setup();
    const apple = makeDictEntry('apple');
    await seedDict([apple]);
    await db.recallReviews.add({
      id: 'rr-nb1-1',
      wordId: apple.id,
      sessionId: 'sess-nb1',
      studyDate: '2028-02-15',
      reviewedAt: +FIXED_TIME,
      task: 'new',
      rating: 'Good',
    });

    const shareMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'share', { configurable: true, value: shareMock });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => false });
    const capturedBlobs: string[] = [];
    const createUrlSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation((blob: Blob | MediaSource) => {
      if (blob instanceof Blob) {
        void blob.text().then((t) => capturedBlobs.push(t));
      }
      return 'blob:nb1-rec';
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const realExportRecords = exportService.exportLearningRecords;
    const staleResult1 = await realExportRecords({
      format: 'csv',
      modules: ['recall', 'spelling', 'consolidation'],
      datePreset: 'all',
    });
    expect(staleResult1.totalRecords).toBe(1);

    render(
      <DataGenerationProvider restored={false}>
        <LearningRecordsExportPanel />
      </DataGenerationProvider>,
    );

    await screen.findByText(/共 1 条记录/);

    // Hang generation A (ignoring AbortSignal).
    const defA = deferred<Awaited<ReturnType<typeof realExportRecords>>>();
    const exportSpy = vi.spyOn(exportService, 'exportLearningRecords').mockImplementationOnce(() => defA.promise);
    await user.click(screen.getByRole('button', { name: '生成 CSV 文件' }));

    // Peer adds 2nd review -> focus updates preview to 2 records.
    await db.recallReviews.add({
      id: 'rr-nb1-2',
      wordId: apple.id,
      sessionId: 'sess-nb1',
      studyDate: '2028-02-15',
      reviewedAt: +FIXED_TIME + 1000,
      task: 'review',
      rating: 'Easy',
    });
    const baseline2 = await snapshotAllTables();
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await screen.findByText(/共 2 条记录/);
    expect(screen.getByText(/正在进行的导出已失效/)).toBeTruthy();

    // Late A resolves -> MUST NOT display stale 1-record file beneath 2-record preview!
    await act(async () => {
      defA.resolve(staleResult1);
      await Promise.resolve();
    });
    expect(screen.queryByRole('region', { name: '已生成的学习记录导出文件' })).toBeNull();
    expect(screen.queryByText(/共 1 条记录/)).toBeNull();
    expect(shareMock).not.toHaveBeenCalled();
    expect(createUrlSpy).not.toHaveBeenCalled();

    // NB-1c on LearningRecords: late reject from stale A2 must not disrupt pending B2.
    const defA2 = deferred<Awaited<ReturnType<typeof realExportRecords>>>();
    const defB2 = deferred<Awaited<ReturnType<typeof realExportRecords>>>();
    exportSpy.mockImplementationOnce(() => defA2.promise);
    exportSpy.mockImplementationOnce(() => defB2.promise);

    await user.click(screen.getByRole('button', { name: '生成 CSV 文件' }));
    await db.recallReviews.add({
      id: 'rr-nb1-3',
      wordId: apple.id,
      sessionId: 'sess-nb1',
      studyDate: '2028-02-15',
      reviewedAt: +FIXED_TIME + 2000,
      task: 'review',
      rating: 'Hard',
    });
    const baseline3 = await snapshotAllTables();
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await screen.findByText(/共 3 条记录/);

    await user.click(screen.getByRole('button', { name: '生成 CSV 文件' }));
    expect(await screen.findByRole('button', { name: '取消生成' })).toBeTruthy();

    await act(async () => {
      defA2.reject(new Error('late records A2 fail'));
      await Promise.resolve();
    });
    expect(screen.getByRole('button', { name: '取消生成' })).toBeTruthy();
    expect(screen.queryByText(/生成学习记录文件失败/)).toBeNull();

    exportSpy.mockRestore();
    const realResult3 = await realExportRecords({
      format: 'csv',
      modules: ['recall', 'spelling', 'consolidation'],
      datePreset: 'all',
    });
    await act(async () => {
      defB2.resolve(realResult3);
    });
    const resultRegion = await screen.findByRole('region', { name: '已生成的学习记录导出文件' });
    expect(within(resultRegion).getByText(/共 3 条记录/)).toBeTruthy();
    await user.click(within(resultRegion).getByRole('button', { name: '下载导出文件' }));
    await waitFor(() => expect(capturedBlobs).toHaveLength(1));
    expect(capturedBlobs[0].trim().split('\r\n')).toHaveLength(4); // header + 3 rows

    expect(baseline2.generation).toBe(baseline3.generation);
    expect(await snapshotAllTables()).toEqual(baseline3);
  });

  it('NB-1d & NB-1e：同快照复核不误伤在途生成；生成先于复核返回时按五种复核结果（同快照/不同快照/读失败/代次变化/代次不可读）准确交付或阻断', async () => {
    const user = userEvent.setup();
    const alpha = makeDictEntry('alpha', '阿尔法');
    const beta = makeDictEntry('beta', '贝塔');
    await seedDict([alpha, beta]);
    const book = await createWordbook('NB1DE本');
    await addWordbookWords(book.id, [alpha.id]);

    const shareMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'share', { configurable: true, value: shareMock });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true });
    const createUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:nb1de');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const realExport = exportService.exportWordbook;
    const realPreview = exportService.previewWordbookExport;
    const before = await snapshotAllTables();

    const { unmount } = render(
      <DataGenerationProvider restored={false}>
        <WordbookExportSheet
          open={true}
          wordbookId={book.id}
          wordbookName={book.name}
          isActiveWordbook={true}
          onClose={() => {}}
        />
      </DataGenerationProvider>,
    );

    const dialog = await screen.findByRole('dialog', { name: '导出单词本' });
    await within(dialog).findByLabelText('TXT 导出预览');

    // NB-1d: Generate A in-flight -> SAME-snapshot foreground focus completes FIRST -> A resolves cleanly and delivers!
    const defA = deferred<Awaited<ReturnType<typeof realExport>>>();
    const exportSpy = vi.spyOn(exportService, 'exportWordbook').mockImplementationOnce(() => defA.promise);
    const validResultA = await realExport({ wordbookId: book.id, format: 'txt' });

    await user.click(within(dialog).getByRole('button', { name: '生成 TXT 文件' }));
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => {
      expect(within(dialog).queryByText(/正在复核本地最新数据/)).toBeNull();
    });
    await act(async () => {
      defA.resolve(validResultA);
    });
    const res1 = await within(dialog).findByRole('region', { name: '已生成的单词本导出文件' });
    fireEvent.click(within(res1).getByRole('button', { name: '分享或保存文件' }));
    expect(shareMock).toHaveBeenCalledTimes(1);
    shareMock.mockClear();

    // NB-1e(1): Generate finishes FIRST while foreground verify is in-flight -> verify returns SAME snapshot -> unlocks & delivers!
    const defGen1 = deferred<Awaited<ReturnType<typeof realExport>>>();
    const defPrev1 = deferred<Awaited<ReturnType<typeof realPreview>>>();
    exportSpy.mockImplementationOnce(() => defGen1.promise);
    const previewSpy = vi.spyOn(exportService, 'previewWordbookExport').mockImplementationOnce(() => defPrev1.promise);

    await user.click(within(dialog).getByRole('button', { name: '重新生成文件' }));
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    // Generate finishes BEFORE verify finishes:
    await act(async () => {
      defGen1.resolve(validResultA);
    });
    const res2 = await within(dialog).findByRole('region', { name: '已生成的单词本导出文件' });
    // Blocked while verify is in-flight!
    expect((within(res2).getByRole('button', { name: '分享或保存文件' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(res2).getByRole('button', { name: '分享或保存文件' }));
    expect(shareMock).not.toHaveBeenCalled();

    // Now verify returns same snapshot -> unlocks!
    const samePreview = await realPreview({ wordbookId: book.id, format: 'txt' });
    await act(async () => {
      defPrev1.resolve(samePreview);
    });
    await waitFor(() => {
      expect((within(res2).getByRole('button', { name: '分享或保存文件' }) as HTMLButtonElement).disabled).toBe(false);
    });
    fireEvent.click(within(res2).getByRole('button', { name: '分享或保存文件' }));
    expect(shareMock).toHaveBeenCalledTimes(1);
    shareMock.mockClear();

    // NB-1e(2): Generate finishes FIRST -> verify returns DIFFERENT snapshot -> immediately invalidates A!
    const defGen2 = deferred<Awaited<ReturnType<typeof realExport>>>();
    const defPrev2 = deferred<Awaited<ReturnType<typeof realPreview>>>();
    exportSpy.mockImplementationOnce(() => defGen2.promise);
    previewSpy.mockImplementationOnce(() => defPrev2.promise);

    await user.click(within(dialog).getByRole('button', { name: '重新生成文件' }));
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await act(async () => {
      defGen2.resolve(validResultA);
    });
    await addWordbookWords(book.id, [beta.id]);
    const newerPreview = await realPreview({ wordbookId: book.id, format: 'txt' });
    await act(async () => {
      defPrev2.resolve(newerPreview);
    });
    expect(await within(dialog).findByText(/本地数据已更新，旧导出文件已失效/)).toBeTruthy();
    expect(within(dialog).queryByRole('region', { name: '已生成的单词本导出文件' })).toBeNull();
    expect(shareMock).not.toHaveBeenCalled();
    expect(createUrlSpy).not.toHaveBeenCalled();

    // NB-1e(3): Generate finishes FIRST -> verify fails with ordinary read error -> stays blocked!
    const validResultAB = await realExport({ wordbookId: book.id, format: 'txt' });
    const defGen3 = deferred<Awaited<ReturnType<typeof realExport>>>();
    const defPrev3 = deferred<Awaited<ReturnType<typeof realPreview>>>();
    exportSpy.mockImplementationOnce(() => defGen3.promise);
    previewSpy.mockImplementationOnce(() => defPrev3.promise);

    await user.click(within(dialog).getByRole('button', { name: '生成 TXT 文件' }));
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await act(async () => {
      defGen3.resolve(validResultAB);
    });
    await act(async () => {
      defPrev3.reject(new Error('ordinary read failure'));
    });
    expect(await within(dialog).findByText(/无法完成前台数据复核/)).toBeTruthy();
    const res3 = within(dialog).getByRole('region', { name: '已生成的单词本导出文件' });
    expect((within(res3).getByRole('button', { name: '分享或保存文件' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(res3).getByRole('button', { name: '分享或保存文件' }));
    expect(shareMock).not.toHaveBeenCalled();

    // Recover via read-only retry, then verify NB-1e(4) generation-changed & NB-1e(5) generation-unavailable!
    previewSpy.mockImplementation(realPreview);
    await user.click(within(dialog).getByRole('button', { name: '重新核对最新数据' }));
    await waitFor(() => {
      expect((within(res3).getByRole('button', { name: '分享或保存文件' }) as HTMLButtonElement).disabled).toBe(false);
    });

    const defGen4 = deferred<Awaited<ReturnType<typeof realExport>>>();
    const defGenCheck4 = deferred<number>();
    exportSpy.mockImplementationOnce(() => defGen4.promise);
    const genSpy = vi.spyOn(dataGenerationService, 'getDataGeneration').mockReturnValueOnce(defGenCheck4.promise);

    await user.click(within(dialog).getByRole('button', { name: '重新生成文件' }));
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await act(async () => {
      defGen4.resolve(validResultAB);
    });
    await act(async () => {
      defGenCheck4.resolve(before.generation + 1);
    });
    expect(await within(dialog).findByText(/数据已发生完整恢复/)).toBeTruthy();
    expect(within(dialog).queryByRole('region', { name: '已生成的单词本导出文件' })).toBeNull();

    unmount();

    // NB-1e(5): generation-unavailable after generate completes first.
    const { unmount: unmount2 } = render(
      <DataGenerationProvider restored={false}>
        <WordbookExportSheet
          open={true}
          wordbookId={book.id}
          wordbookName={book.name}
          isActiveWordbook={true}
          onClose={() => {}}
        />
      </DataGenerationProvider>,
    );
    const dialog2 = await screen.findByRole('dialog', { name: '导出单词本' });
    await within(dialog2).findByLabelText('TXT 导出预览');
    const defGen5 = deferred<Awaited<ReturnType<typeof realExport>>>();
    const defGenCheck5 = deferred<number>();
    exportSpy.mockImplementationOnce(() => defGen5.promise);
    genSpy.mockReturnValueOnce(defGenCheck5.promise);

    await user.click(within(dialog2).getByRole('button', { name: '生成 TXT 文件' }));
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await act(async () => {
      defGen5.resolve(validResultAB);
    });
    await act(async () => {
      defGenCheck5.reject(new dataGenerationService.DataGenerationError('generation-unavailable'));
    });
    expect(await within(dialog2).findByText(/当前无法确认本地数据代次，暂不允许导出/)).toBeTruthy();
    expect(within(dialog2).queryByRole('region', { name: '已生成的单词本导出文件' })).toBeNull();
    unmount2();
  });

  it('NB-5a–e：部分导出缺失集合变更（同数量换词、A→B→A、取消重勾、关闭重开/切本/切格式）后迟到文件绝不复活，重新授权可正常导出', async () => {
    const user = userEvent.setup();
    const e1 = makeDictEntry('alpha');
    const e2 = makeDictEntry('beta');
    const e3 = makeDictEntry('gamma');
    await seedDict([e1, e2, e3]);

    const book1 = await createWordbook('部分竞态本1');
    const book2 = await createWordbook('部分竞态本2');
    const ghostE3 = createWordId('ghostE3');
    const ghostE2 = createWordId('ghostE2');
    // Initially missing set A = {ghostE3} (1 missing, 2 resolvable: alpha, beta).
    await db.wordbookMembers.bulkAdd([
      { wordbookId: book1.id, wordId: e1.id, position: 0 },
      { wordbookId: book1.id, wordId: e2.id, position: 1 },
      { wordbookId: book1.id, wordId: ghostE3, position: 2 },
      { wordbookId: book2.id, wordId: e3.id, position: 0 },
    ]);

    const shareMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'share', { configurable: true, value: shareMock });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => false });
    const capturedBlobs: string[] = [];
    const createUrlSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation((blob: Blob | MediaSource) => {
      if (blob instanceof Blob) {
        void blob.text().then((t) => capturedBlobs.push(t));
      }
      return 'blob:nb5';
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const realExport = exportService.exportWordbook;
    const realPreview = exportService.previewWordbookExport;
    const prevA = await realPreview({ wordbookId: book1.id, format: 'txt' });
    const stalePartialA = await realExport({
      wordbookId: book1.id,
      format: 'txt',
      includeResolvableOnly: true,
      expectedUnresolvedSignature: prevA.unresolvedSignature!,
    });
    expect(stalePartialA.content).toBe('alpha\nbeta');

    function NB5Harness() {
      const [open, setOpen] = useState(true);
      const [bookId, setBookId] = useState(book1.id);
      return (
        <div>
          <button type="button" onClick={() => setOpen(false)}>
            close-nb5
          </button>
          <button type="button" onClick={() => setOpen(true)}>
            open-nb5
          </button>
          <button type="button" onClick={() => setBookId(book2.id)}>
            to-book2
          </button>
          <button type="button" onClick={() => setBookId(book1.id)}>
            to-book1
          </button>
          <WordbookExportSheet
            open={open}
            wordbookId={bookId}
            wordbookName={bookId === book1.id ? book1.name : book2.name}
            isActiveWordbook={true}
            onClose={() => setOpen(false)}
          />
        </div>
      );
    }

    render(
      <DataGenerationProvider restored={false}>
        <NB5Harness />
      </DataGenerationProvider>,
    );

    const dialog = await screen.findByRole('dialog', { name: '导出单词本' });
    await within(dialog).findByText(/无法解析 1 词/);

    // NB-5a: Authorize missing {ghostE3} & start partial export A (hangs, ignoring abort).
    const optInA = within(dialog).getByRole('checkbox', {
      name: /仅导出可解析的 2 个词条（跳过 1 个无法解析词条）/,
    }) as HTMLInputElement;
    await user.click(optInA);
    expect(optInA.checked).toBe(true);

    const defA = deferred<Awaited<ReturnType<typeof realExport>>>();
    const exportSpy = vi.spyOn(exportService, 'exportWordbook').mockImplementationOnce(() => defA.promise);
    await user.click(within(dialog).getByRole('button', { name: '生成 TXT 文件' }));

    // Peer changes missing set from {ghostE3} to {ghostE2} (missing count is STILL 1, resolvable is alpha, gamma).
    await db.wordbookMembers.where('wordbookId').equals(book1.id).delete();
    await db.wordbookMembers.bulkAdd([
      { wordbookId: book1.id, wordId: e1.id, position: 0 },
      { wordbookId: book1.id, wordId: ghostE2, position: 1 },
      { wordbookId: book1.id, wordId: e3.id, position: 2 },
    ]);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => {
      expect(within(dialog).getByText(/原有的部分导出授权与正在进行的导出已失效/)).toBeTruthy();
      expect(
        (within(dialog).getByRole('checkbox', { name: /仅导出可解析的 2 个词条/ }) as HTMLInputElement).checked,
      ).toBe(false);
    });

    // Late partial file A resolves -> MUST NOT be rendered or deliverable!
    await act(async () => {
      defA.resolve(stalePartialA);
      await Promise.resolve();
    });
    expect(within(dialog).queryByRole('region', { name: '已生成的单词本导出文件' })).toBeNull();
    expect(shareMock).not.toHaveBeenCalled();
    expect(createUrlSpy).not.toHaveBeenCalled();

    // NB-5b (A -> B -> A): Restore {ghostE3} -> authorize -> hang A2 -> change to {ghostE2} & focus -> revert back to {ghostE3} & focus!
    await db.wordbookMembers.where('wordbookId').equals(book1.id).delete();
    await db.wordbookMembers.bulkAdd([
      { wordbookId: book1.id, wordId: e1.id, position: 0 },
      { wordbookId: book1.id, wordId: e2.id, position: 1 },
      { wordbookId: book1.id, wordId: ghostE3, position: 2 },
    ]);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => {
      expect(within(dialog).getByLabelText('TXT 导出预览').textContent).toBe('alpha\nbeta');
    });
    await user.click(within(dialog).getByRole('checkbox', { name: /仅导出可解析的 2 个词条/ }));

    const defABA = deferred<Awaited<ReturnType<typeof realExport>>>();
    exportSpy.mockImplementationOnce(() => defABA.promise);
    await user.click(within(dialog).getByRole('button', { name: '生成 TXT 文件' }));

    // A -> B
    await db.wordbookMembers.where('wordbookId').equals(book1.id).delete();
    await db.wordbookMembers.bulkAdd([
      { wordbookId: book1.id, wordId: e1.id, position: 0 },
      { wordbookId: book1.id, wordId: ghostE2, position: 1 },
      { wordbookId: book1.id, wordId: e3.id, position: 2 },
    ]);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => {
      expect(within(dialog).getByLabelText('TXT 导出预览').textContent).toBe('alpha\ngamma');
    });
    // B -> A (signature matches A again!)
    await db.wordbookMembers.where('wordbookId').equals(book1.id).delete();
    await db.wordbookMembers.bulkAdd([
      { wordbookId: book1.id, wordId: e1.id, position: 0 },
      { wordbookId: book1.id, wordId: e2.id, position: 1 },
      { wordbookId: book1.id, wordId: ghostE3, position: 2 },
    ]);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => {
      expect(within(dialog).getByLabelText('TXT 导出预览').textContent).toBe('alpha\nbeta');
    });
    // Old authorization MUST NOT resurrect!
    expect(
      (within(dialog).getByRole('checkbox', { name: /仅导出可解析的 2 个词条/ }) as HTMLInputElement).checked,
    ).toBe(false);
    // Even if user manually re-checks {ghostE3}, the old invalidated task defABA MUST NOT resurrect!
    await user.click(within(dialog).getByRole('checkbox', { name: /仅导出可解析的 2 个词条/ }));
    await act(async () => {
      defABA.resolve(stalePartialA);
      await Promise.resolve();
    });
    expect(within(dialog).queryByRole('region', { name: '已生成的单词本导出文件' })).toBeNull();
    expect(shareMock).not.toHaveBeenCalled();
    expect(createUrlSpy).not.toHaveBeenCalled();

    // NB-5c: Uncheck -> re-check -> start new task B while an earlier canceled task settles late.
    const defOldCancel = deferred<Awaited<ReturnType<typeof realExport>>>();
    const defNewTask = deferred<Awaited<ReturnType<typeof realExport>>>();
    exportSpy.mockImplementationOnce(() => defOldCancel.promise);
    exportSpy.mockImplementationOnce(() => defNewTask.promise);

    await user.click(within(dialog).getByRole('button', { name: '生成 TXT 文件' }));
    await user.click(await within(dialog).findByRole('button', { name: '取消生成' }));
    // Uncheck then re-check (new auth token) -> start new generation.
    await user.click(within(dialog).getByRole('checkbox', { name: /仅导出可解析的 2 个词条/ }));
    await user.click(within(dialog).getByRole('checkbox', { name: /仅导出可解析的 2 个词条/ }));
    await user.click(within(dialog).getByRole('button', { name: '生成 TXT 文件' }));
    expect(await within(dialog).findByRole('button', { name: '取消生成' })).toBeTruthy();

    // Late resolve of canceled old task MUST NOT overwrite pending new task!
    await act(async () => {
      defOldCancel.resolve(stalePartialA);
      await Promise.resolve();
    });
    expect(within(dialog).getByRole('button', { name: '取消生成' })).toBeTruthy();
    expect(within(dialog).queryByRole('region', { name: '已生成的单词本导出文件' })).toBeNull();

    // NB-5d: While partial generation defNewTask is in-flight, switch book -> switch back, close -> reopen, switch format ->
    // late defNewTask MUST NOT pollute new session!
    await user.click(screen.getByRole('button', { name: 'to-book2' }));
    await within(dialog).findByText(/部分竞态本2/);
    await waitFor(() => {
      expect(within(dialog).getByLabelText('TXT 导出预览').textContent).toBe('gamma');
    });
    await user.click(screen.getByRole('button', { name: 'to-book1' }));
    await within(dialog).findByText(/部分竞态本1/);
    await waitFor(() => {
      expect(within(dialog).getByLabelText('TXT 导出预览').textContent).toBe('alpha\nbeta');
    });
    await act(async () => {
      defNewTask.resolve(stalePartialA);
      await Promise.resolve();
    });
    expect(within(dialog).queryByRole('region', { name: '已生成的单词本导出文件' })).toBeNull();
    expect(
      (within(dialog).getByRole('checkbox', { name: /仅导出可解析的 2 个词条/ }) as HTMLInputElement).checked,
    ).toBe(false);

    // Also test close -> reopen & format change while partial generation is in-flight.
    await user.click(within(dialog).getByRole('checkbox', { name: /仅导出可解析的 2 个词条/ }));
    const defCloseRace = deferred<Awaited<ReturnType<typeof realExport>>>();
    exportSpy.mockImplementationOnce(() => defCloseRace.promise);
    await user.click(within(dialog).getByRole('button', { name: '生成 TXT 文件' }));
    await user.click(screen.getByRole('button', { name: 'close-nb5' }));
    expect(screen.queryByRole('dialog', { name: '导出单词本' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'open-nb5' }));
    const dialogReopened = await screen.findByRole('dialog', { name: '导出单词本' });
    await waitFor(() => {
      expect(within(dialogReopened).getByLabelText('TXT 导出预览').textContent).toBe('alpha\nbeta');
    });
    await act(async () => {
      defCloseRace.resolve(stalePartialA);
      await Promise.resolve();
    });
    expect(within(dialogReopened).queryByRole('region', { name: '已生成的单词本导出文件' })).toBeNull();
    expect(
      (within(dialogReopened).getByRole('checkbox', { name: /仅导出可解析的 2 个词条/ }) as HTMLInputElement).checked,
    ).toBe(false);

    // NB-5e: Switch DB to missing {ghostE2}, re-authorize explicitly, and verify valid partial file generates & downloads!
    exportSpy.mockRestore();
    await db.wordbookMembers.where('wordbookId').equals(book1.id).delete();
    await db.wordbookMembers.bulkAdd([
      { wordbookId: book1.id, wordId: e1.id, position: 0 },
      { wordbookId: book1.id, wordId: ghostE2, position: 1 },
      { wordbookId: book1.id, wordId: e3.id, position: 2 },
    ]);
    const finalBaseline = await snapshotAllTables();
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => {
      expect(within(dialogReopened).getByLabelText('TXT 导出预览').textContent).toBe('alpha\ngamma');
    });
    const finalOptIn = within(dialogReopened).getByRole('checkbox', {
      name: /仅导出可解析的 2 个词条（跳过 1 个无法解析词条）/,
    }) as HTMLInputElement;
    expect(finalOptIn.checked).toBe(false);
    await user.click(finalOptIn);
    const genBtn = within(dialogReopened).getByRole('button', { name: '生成 TXT 文件' }) as HTMLButtonElement;
    expect(genBtn.disabled).toBe(false);

    await user.click(genBtn);
    const finalResult = await within(dialogReopened).findByRole('region', { name: '已生成的单词本导出文件' });
    await user.click(within(finalResult).getByRole('button', { name: '下载导出文件' }));
    await waitFor(() => expect(capturedBlobs).toHaveLength(1));
    expect(capturedBlobs[0]).toBe('alpha\ngamma');
    expect(shareMock).not.toHaveBeenCalled();

    expect(await snapshotAllTables()).toEqual(finalBaseline);
  });
});
