// @vitest-environment jsdom
import { StrictMode, useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExportFileActions, type ExportableFile } from '../../components/ExportFileActions';
import { userStore, userTableNames, type UserTableName } from '../../db/database';
import { activateDictionaryVersion, commitDictionaryShard, stageDictionaryVersion } from '../../db/dictionary-import';
import { db } from '../../db/instance';
import * as clock from '../../lib/clock';
import { createWordId, normalizeWordForMatch } from '../../lib/word-identity';
import * as backupService from '../../services/backup';
import * as dataGenerationService from '../../services/data-generation';
import { saveCustomWord, saveWordNote } from '../../services/dictionary';
import * as exportService from '../../services/export';
import { addWordbookWords, createWordbook, getActiveWordbook } from '../../services/wordbooks';
import type { DictionaryEntry } from '../../types';
import { renderApp, resetDb } from './helpers';
import { dictionaryInitController } from './mock-dictionary-init';

vi.mock('../../services/dictionary-init', async () => {
  const mod = await import('./mock-dictionary-init');
  return mod.dictionaryInitMock;
});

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
  vi.spyOn(clock, 'now').mockImplementation(() => FIXED_TIME);
  dictionaryInitController.reset({
    availability: { status: 'available', activeVersion: 'test-dict-v1' },
    progress: {
      phase: 'ready',
      version: 'test-dict-v1',
      activeVersion: 'test-dict-v1',
      totalEntries: 2,
      completedEntries: 2,
      totalShards: 1,
      completedShards: 1,
      shardId: null,
      attempt: null,
    },
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('阶段五第七批：独立数据导出界面层确定性测试', () => {
  it('1. 单词本管理菜单导出非当前词本不切换当前本，CSV 默认字段关闭隐私项，勾选笔记显示隐私提醒，且全过程零写入', async () => {
    const user = userEvent.setup();
    const confirmBackupSpy = vi.spyOn(backupService, 'confirmBackupSaved');
    const entries = [
      makeDictEntry('alpha', 'n. 阿尔法'),
      makeDictEntry('beta', 'n. 贝塔'),
      makeDictEntry('gamma', 'n. 伽马'),
      makeDictEntry('delta', 'n. 德尔塔'),
      makeDictEntry('epsilon', 'n. 艾普西隆'),
      makeDictEntry('zeta', 'n. 泽塔'),
    ];
    await seedDict(entries);

    const activeBook = await createWordbook('当前学习本');
    const otherBook = await createWordbook('考研非当前本');
    await addWordbookWords(
      otherBook.id,
      entries.map((e) => e.id),
    );
    await saveWordNote(entries[0].id, { text: '我的私密笔记', examples: ['私密例句'] });

    const before = await snapshotAllTables();

    renderApp(`/books/${encodeURIComponent(otherBook.id)}`);

    // Open wordbook management menu and click 导出单词本.
    const moreBtn = await screen.findByRole('button', { name: '单词本更多操作' });
    await user.click(moreBtn);
    await user.click(await screen.findByRole('button', { name: /导出单词本/ }));

    const dialog = await screen.findByRole('dialog', { name: '导出单词本' });
    expect(within(dialog).getByText(/考研非当前本/)).toBeTruthy();
    expect(within(dialog).getByText(/不会改变当前学习词本/)).toBeTruthy();
    expect(within(dialog).getByText(exportService.EXPORT_NON_BACKUP_NOTICE)).toBeTruthy();

    // TXT preview shows max 5 rows out of 6.
    const txtPreview = await within(dialog).findByLabelText('TXT 导出预览');
    expect(txtPreview.textContent).toBe('alpha\nbeta\ngamma\ndelta\nepsilon');
    expect(within(dialog).getByText(/共 6 词/)).toBeTruthy();
    expect(within(dialog).getByText(/可导出 6 词/)).toBeTruthy();

    // Switch to CSV format -> defaults: word (required/disabled), phonetic & translation checked, private unchecked.
    await user.click(within(dialog).getByRole('radio', { name: 'CSV 表格' }));
    const wordCheckbox = (await within(dialog).findByRole('checkbox', { name: /单词/ })) as HTMLInputElement;
    const phoneticCheckbox = within(dialog).getByRole('checkbox', { name: '音标' }) as HTMLInputElement;
    const translationCheckbox = within(dialog).getByRole('checkbox', { name: '中文释义' }) as HTMLInputElement;
    const noteCheckbox = within(dialog).getByRole('checkbox', { name: '个人笔记' }) as HTMLInputElement;
    const recallStatusCheckbox = within(dialog).getByRole('checkbox', { name: '背诵学习状态' }) as HTMLInputElement;

    expect(wordCheckbox.checked).toBe(true);
    expect(wordCheckbox.disabled).toBe(true);
    expect(phoneticCheckbox.checked).toBe(true);
    expect(translationCheckbox.checked).toBe(true);
    expect(noteCheckbox.checked).toBe(false);
    expect(recallStatusCheckbox.checked).toBe(false);
    expect(within(dialog).queryByText(/导出文件为本地明文/)).toBeNull();

    // Check 个人笔记 -> restrained privacy warning appears & preview updates to include 个人笔记 column.
    await user.click(noteCheckbox);
    expect(within(dialog).getByText(/导出文件为本地明文/)).toBeTruthy();
    await waitFor(() => {
      const table = within(dialog).getByRole('table', { name: 'CSV 导出预览' });
      expect(within(table).getByText('个人笔记')).toBeTruthy();
      expect(within(table).getByText('我的私密笔记')).toBeTruthy();
    });

    // Generate file -> changing option afterwards immediately invalidates the generated file!
    await user.click(within(dialog).getByRole('button', { name: '生成 CSV 文件' }));
    expect(await within(dialog).findByRole('region', { name: '已生成的单词本导出文件' })).toBeTruthy();

    await user.click(phoneticCheckbox);
    await waitFor(() => {
      expect(within(dialog).queryByRole('region', { name: '已生成的单词本导出文件' })).toBeNull();
    });

    expect((await getActiveWordbook())?.id).toBe(activeBook.id);
    expect(confirmBackupSpy).not.toHaveBeenCalled();
    expect(await snapshotAllTables()).toEqual(before);
  });

  it('2. 缺失词条必须由用户明确勾选才允许部分导出，空词本显示空状态，零写入', async () => {
    const user = userEvent.setup();
    const book = await createWordbook('含缺失词');
    const custom = await saveCustomWord({
      word: 'onlyCustom',
      translation: '自定义释义',
      phonetic: '',
      definition: '',
      partOfSpeech: '',
    });
    await db.wordbookMembers.bulkAdd([
      { wordbookId: book.id, wordId: custom.id, position: 0 },
      { wordbookId: book.id, wordId: createWordId('unresolvableLegacy'), position: 1 },
    ]);

    const before = await snapshotAllTables();
    renderApp(`/books/${encodeURIComponent(book.id)}`);

    await user.click(await screen.findByRole('button', { name: '单词本更多操作' }));
    await user.click(await screen.findByRole('button', { name: /导出单词本/ }));

    const dialog = await screen.findByRole('dialog', { name: '导出单词本' });
    await within(dialog).findByText(/无法解析 1 词/);
    const generateBtn = within(dialog).getByRole('button', { name: '生成 TXT 文件' }) as HTMLButtonElement;
    expect(generateBtn.disabled).toBe(true);

    // Explicitly opt in to export resolvable items only.
    const optIn = within(dialog).getByRole('checkbox', { name: /仅导出可解析的 1 个词条/ });
    await user.click(optIn);
    expect(generateBtn.disabled).toBe(false);

    await user.click(generateBtn);
    const resultRegion = await within(dialog).findByRole('region', { name: '已生成的单词本导出文件' });
    expect(within(resultRegion).getByText(/已生成部分导出文件：共导出 1 词，跳过 1 个无法解析词条/)).toBeTruthy();

    expect(await snapshotAllTables()).toEqual(before);
  });

  it('3. 设置页与统计页快捷入口复用同一学习记录导出流程，处理非法自定义日期、快速切筛选迟到旧响应与防重复生成', async () => {
    const user = userEvent.setup();
    const apple = makeDictEntry('apple');
    await seedDict([apple]);
    const book = await createWordbook('记录词本');
    await addWordbookWords(book.id, [apple.id]);
    await db.recallReviews.add({
      id: 'rr-ui-1',
      wordId: apple.id,
      sessionId: 'sess-1',
      studyDate: '2028-02-15',
      reviewedAt: +FIXED_TIME,
      task: 'new',
      rating: 'Good',
    });

    // Entry 1: Statistics lightweight shortcut navigates to /export/records.
    const { unmount } = renderApp('/statistics');
    const shortcut = await screen.findByRole('button', { name: /导出学习记录/ });
    await user.click(shortcut);
    expect(await screen.findByText(exportService.EXPORT_NON_BACKUP_NOTICE)).toBeTruthy();
    unmount();

    // Entry 2: Settings Data section -> 导出学习记录, with controlled delayed preview responses to test stale response isolation.
    const originalPreview = exportService.previewLearningRecordsExport;
    const firstDeferred = deferred<Awaited<ReturnType<typeof originalPreview>>>();
    const secondDeferred = deferred<Awaited<ReturnType<typeof originalPreview>>>();
    let callCount = 0;

    const previewSpy = vi
      .spyOn(exportService, 'previewLearningRecordsExport')
      .mockImplementation((opts) => {
        callCount += 1;
        if (callCount === 1) return firstDeferred.promise;
        if (callCount === 2) return secondDeferred.promise;
        return originalPreview(opts);
      });

    renderApp('/settings?panel=export');
    const region = await screen.findByRole('region', { name: '导出学习记录' });

    // Rapidly switch format CSV -> JSON while first CSV preview is still in flight.
    await user.click(within(region).getByRole('radio', { name: 'JSON 结构化记录' }));
    await waitFor(() => expect(callCount).toBeGreaterThanOrEqual(2));

    // Resolve the SECOND (newer JSON) request first, then resolve the FIRST (stale CSV) request late!
    const jsonResult = await originalPreview({
      format: 'json',
      modules: ['recall', 'spelling', 'consolidation'],
      datePreset: 'all',
    });
    const staleCsvResult = await originalPreview({
      format: 'csv',
      modules: ['recall', 'spelling', 'consolidation'],
      datePreset: 'all',
    });

    await act(async () => {
      secondDeferred.resolve(jsonResult);
    });
    expect(await within(region).findByLabelText('学习记录 JSON 预览')).toBeTruthy();

    await act(async () => {
      firstDeferred.resolve(staleCsvResult);
    });
    // Stale CSV response must NOT overwrite JSON preview!
    expect(within(region).getByLabelText('学习记录 JSON 预览')).toBeTruthy();
    expect(within(region).queryByRole('table', { name: '学习记录 CSV 预览' })).toBeNull();
    previewSpy.mockRestore();

    // Custom date validation: reversed start > end blocks generation.
    await user.click(within(region).getByRole('radio', { name: '自定义' }));
    const fromInput = within(region).getByLabelText('开始日期');
    const throughInput = within(region).getByLabelText('结束日期');
    fireEvent.change(fromInput, { target: { value: '2028-02-20' } });
    fireEvent.change(throughInput, { target: { value: '2028-02-10' } });
    expect(await within(region).findByText('开始日期不能晚于结束日期。')).toBeTruthy();
    expect(
      (within(region).getByRole('button', { name: '生成 JSON 文件' }) as HTMLButtonElement).disabled,
    ).toBe(true);

    // Fix date range and verify duplicate generate click guard + cancel generation.
    fireEvent.change(fromInput, { target: { value: '2028-02-15' } });
    fireEvent.change(throughInput, { target: { value: '2028-02-15' } });
    await waitFor(() => {
      expect(
        (within(region).getByRole('button', { name: '生成 JSON 文件' }) as HTMLButtonElement).disabled,
      ).toBe(false);
    });

    const genDeferred = deferred<Awaited<ReturnType<typeof exportService.exportLearningRecords>>>();
    const exportSpy = vi
      .spyOn(exportService, 'exportLearningRecords')
      .mockImplementation((_opts, signal) => {
        signal?.addEventListener('abort', () => {
          genDeferred.reject(new exportService.ExportError('aborted', '导出操作已取消。'));
        });
        return genDeferred.promise;
      });

    const genBtn = within(region).getByRole('button', { name: '生成 JSON 文件' });
    fireEvent.click(genBtn);
    fireEvent.click(genBtn);
    expect(exportSpy).toHaveBeenCalledTimes(1);

    // Cancel in-flight generation.
    await user.click(await within(region).findByRole('button', { name: '取消生成' }));
    expect(await within(region).findByText('已取消本次文件生成。')).toBeTruthy();
  });

  it('4. ExportFileActions：分享取消不误报失败/已保存，失败保留文件并降级下载，同名不同内容隔离迟到回调，父组件重渲染保留状态', async () => {
    const user = userEvent.setup();
    const shareDeferred1 = deferred<void>();
    const shareDeferred2 = deferred<void>();
    let shareCalls = 0;

    const shareMock = vi.fn().mockImplementation(() => {
      shareCalls += 1;
      return shareCalls === 1 ? shareDeferred1.promise : shareDeferred2.promise;
    });
    const canShareMock = vi.fn().mockReturnValue(true);
    Object.defineProperty(navigator, 'share', { configurable: true, value: shareMock });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: canShareMock });

    const createObjectURLSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-export');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const file1: ExportableFile = {
      attemptId: 1,
      filename: 'same-name.csv',
      mimeType: 'text/csv;charset=utf-8',
      content: '\uFEFF单词\r\nalpha',
      byteLength: 16,
      exportedAt: +FIXED_TIME,
    };
    const file2: ExportableFile = {
      attemptId: 2,
      filename: 'same-name.csv',
      mimeType: 'text/csv;charset=utf-8',
      content: '\uFEFF单词\r\nbeta',
      byteLength: 15,
      exportedAt: +FIXED_TIME + 1000,
    };

    function Harness() {
      const [file, setFile] = useState<ExportableFile>(file1);
      const [tick, setTick] = useState(0);
      return (
        <div>
          <button type="button" onClick={() => setTick((v) => v + 1)}>
            rerender-{tick}
          </button>
          <button type="button" onClick={() => setFile(file2)}>
            replace-file
          </button>
          <ExportFileActions file={file} />
        </div>
      );
    }

    render(<Harness />);

    // Click share on file1 -> while pending, replace with file2 (same filename, different attemptId).
    await user.click(screen.getByRole('button', { name: '分享或保存文件' }));
    expect(shareMock).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'replace-file' }));

    // Late rejection from file1's share must be ignored on file2!
    await act(async () => {
      shareDeferred1.reject(new DOMException('User cancelled', 'AbortError'));
    });
    expect(screen.queryByText(/已取消系统分享/)).toBeNull();

    // Now share file2 and cancel with AbortError -> shows neutral cancel copy & offers download fallback.
    await user.click(screen.getByRole('button', { name: '分享或保存文件' }));
    await act(async () => {
      shareDeferred2.reject(new DOMException('User cancelled', 'AbortError'));
    });
    expect(await screen.findByText(/已取消系统分享。文件仍保留在当前页面/)).toBeTruthy();
    expect(screen.queryByText(/导出失败/)).toBeNull();
    expect(screen.queryByText(/已保存/)).toBeNull();

    // Ordinary parent re-render must preserve delivery state and fallback button!
    await user.click(screen.getByRole('button', { name: 'rerender-0' }));
    expect(screen.getByText(/已取消系统分享。文件仍保留在当前页面/)).toBeTruthy();
    const downloadFallback = screen.getByRole('button', { name: '改用下载' });

    // Fallback to Blob download works and shows accurate copy.
    await user.click(downloadFallback);
    expect(createObjectURLSpy).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/浏览器已开始处理文件下载/)).toBeTruthy();

    // Non-abort share error preserves file & allows download fallback.
    shareMock.mockRejectedValueOnce(new Error('Share target failed'));
    await user.click(screen.getByRole('button', { name: '分享或保存文件' }));
    expect(await screen.findByText(/未能打开系统分享，已保留生成的文件/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '改用下载' })).toBeTruthy();
  });

  it('5. 无广播完整恢复与代次读取异常在前台返回时立即锁定并清除旧文件与预览，且兼容 StrictMode 离页卸载', async () => {
    const user = userEvent.setup();
    const apple = makeDictEntry('apple');
    await seedDict([apple]);
    await db.recallReviews.add({
      id: 'rr-gen-1',
      wordId: apple.id,
      sessionId: 'sess-gen',
      studyDate: '2028-02-15',
      reviewedAt: +FIXED_TIME,
      task: 'new',
      rating: 'Good',
    });

    const before = await snapshotAllTables();

    // Case A: Silent restore (no BroadcastChannel) -> foreground focus detects generation change.
    const { unmount: unmountA } = renderApp('/settings?panel=export');
    const regionA = await screen.findByRole('region', { name: '导出学习记录' });
    await within(regionA).findByRole('table', { name: '学习记录 CSV 预览' });
    await user.click(within(regionA).getByRole('button', { name: '生成 CSV 文件' }));
    expect(await within(regionA).findByRole('region', { name: '已生成的学习记录导出文件' })).toBeTruthy();

    // Simulate silent generation increment (no broadcast).
    const genSpyA = vi.spyOn(dataGenerationService, 'getDataGeneration').mockResolvedValueOnce(before.generation + 1);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });

    expect(await within(regionA).findByText(/数据已发生完整恢复，旧预览与旧导出文件已失效/)).toBeTruthy();
    expect(within(regionA).queryByRole('region', { name: '已生成的学习记录导出文件' })).toBeNull();
    genSpyA.mockRestore();
    unmountA();

    // Case B: getDataGeneration read failure must NEVER assume unchanged!
    const { unmount: unmountB } = renderApp('/settings?panel=export');
    const regionB = await screen.findByRole('region', { name: '导出学习记录' });
    await within(regionB).findByRole('table', { name: '学习记录 CSV 预览' });
    await user.click(within(regionB).getByRole('button', { name: '生成 CSV 文件' }));
    expect(await within(regionB).findByRole('region', { name: '已生成的学习记录导出文件' })).toBeTruthy();

    const genSpyB = vi
      .spyOn(dataGenerationService, 'getDataGeneration')
      .mockRejectedValueOnce(new Error('IndexedDB unavailable'));
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });

    expect(await within(regionB).findByText(/当前无法确认本地数据代次，暂不允许导出/)).toBeTruthy();
    expect(within(regionB).queryByRole('region', { name: '已生成的学习记录导出文件' })).toBeNull();
    genSpyB.mockRestore();
    unmountB();

    // Case C: React.StrictMode mount/unmount leaves zero errors and zero writes.
    const { unmount: unmountStrict } = render(
      <StrictMode>
        <ExportFileActions
          file={{
            attemptId: 99,
            filename: 'strict.txt',
            mimeType: 'text/plain;charset=utf-8',
            content: 'apple',
            byteLength: 5,
            exportedAt: +FIXED_TIME,
          }}
        />
      </StrictMode>,
    );
    unmountStrict();

    expect(await snapshotAllTables()).toEqual(before);
  });

  it('6. 单词本导出前台数据变化后立即失效旧文件、无广播恢复锁定，且 navigator.share 在点击事件内同步调用不丢失用户激活', async () => {
    const user = userEvent.setup();
    const alpha = makeDictEntry('alpha');
    const beta = makeDictEntry('beta');
    await seedDict([alpha, beta]);

    const book = await createWordbook('同步核验本');
    await addWordbookWords(book.id, [alpha.id]);

    renderApp(`/books/${encodeURIComponent(book.id)}`);
    await user.click(await screen.findByRole('button', { name: '单词本更多操作' }));
    await user.click(await screen.findByRole('button', { name: /导出单词本/ }));

    const dialog = await screen.findByRole('dialog', { name: '导出单词本' });
    await within(dialog).findByLabelText('TXT 导出预览');
    await user.click(within(dialog).getByRole('button', { name: '生成 TXT 文件' }));
    expect(await within(dialog).findByRole('region', { name: '已生成的单词本导出文件' })).toBeTruthy();

    // Verify navigator.share is invoked synchronously during click (no preceding await).
    let shareInvokedSync = false;
    const shareSyncMock = vi.fn().mockImplementation(() => {
      shareInvokedSync = true;
      return Promise.resolve();
    });
    Object.defineProperty(navigator, 'share', { configurable: true, value: shareSyncMock });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true });

    // Re-render click via fireEvent.click so we can assert synchronous invocation immediately after dispatch.
    const shareBtn = within(dialog).getByRole('button', { name: '分享或保存文件' });
    fireEvent.click(shareBtn);
    expect(shareInvokedSync).toBe(true);
    await within(dialog).findByText(/系统分享窗口已关闭/);

    // Mutate wordbook in background (same generation) -> foreground focus detects snapshotSignature change and invalidates old file.
    await addWordbookWords(book.id, [beta.id]);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });

    expect(await within(dialog).findByText(/本地数据已更新，旧导出文件已失效/)).toBeTruthy();
    expect(within(dialog).queryByRole('region', { name: '已生成的单词本导出文件' })).toBeNull();
    expect(within(dialog).getByText(/共 2 词/)).toBeTruthy();

    // Silent restore on wordbook export sheet locks immediately.
    const currentGen = await dataGenerationService.getDataGeneration();
    const genSpy = vi.spyOn(dataGenerationService, 'getDataGeneration').mockResolvedValueOnce(currentGen + 1);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(await within(dialog).findByText(/数据已发生完整恢复，旧预览与旧导出文件已失效/)).toBeTruthy();
    genSpy.mockRestore();
  });
});
