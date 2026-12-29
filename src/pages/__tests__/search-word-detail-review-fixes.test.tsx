// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { createMemoryRouter, MemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../App';
import { ToastProvider } from '../../components/Toast';
import { wordPath } from '../../components/format';
import { db } from '../../db/instance';
import { DataGenerationProvider } from '../../hooks/useDataGeneration';
import { DictionaryProvider } from '../../hooks/useDictionaryStatus';
import { SettingsProvider } from '../../hooks/useSettings';
import { WordbooksProvider } from '../../hooks/useWordbooks';
import { hasAppWrites } from '../../lib/app-writes';
import { createBackupService } from '../../services/backup';
import * as dataGenerationService from '../../services/data-generation';
import { getDataGeneration } from '../../services/data-generation';
import * as dictionaryService from '../../services/dictionary';
import {
  deleteCustomWord,
  deleteWordNote,
  getWordDetails,
  saveCustomWord,
  saveWordNote,
} from '../../services/dictionary';
import * as wordbooksService from '../../services/wordbooks';
import {
  addWordbookWords,
  createWordbook,
  deleteWordbook,
  listWordbookWords,
  WordbookError,
} from '../../services/wordbooks';
import type { WordId } from '../../types';
import { WordDetail } from '../WordDetailPage';
import { renderApp, resetDb, seedDictionary } from './helpers';
import { dictionaryInitController } from './mock-dictionary-init';

vi.mock('../../services/dictionary-init', async () => {
  const mod = await import('./mock-dictionary-init');
  return mod.dictionaryInitMock;
});

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function snapshotAllUserTables() {
  const [
    customWords,
    wordNotes,
    wordbooks,
    wordbookMembers,
    recallCards,
    recallReviews,
    spellingCards,
    spellingReviews,
    dailyPlans,
    learningSessions,
    settings,
    consolidationSessions,
    consolidationRatings,
    generation,
  ] = await Promise.all([
    db.customWords.toArray(),
    db.wordNotes.toArray(),
    db.wordbooks.toArray(),
    db.wordbookMembers.toArray(),
    db.recallCards.toArray(),
    db.recallReviews.toArray(),
    db.spellingCards.toArray(),
    db.spellingReviews.toArray(),
    db.dailyPlans.toArray(),
    db.learningSessions.toArray(),
    db.settings.toArray(),
    db.consolidationSessions.toArray(),
    db.consolidationRatings.toArray(),
    getDataGeneration(),
  ]);
  return {
    generation,
    tables: {
      customWords,
      wordNotes,
      wordbooks,
      wordbookMembers,
      recallCards,
      recallReviews,
      spellingCards,
      spellingReviews,
      dailyPlans,
      learningSessions,
      settings,
      consolidationSessions,
      consolidationRatings,
    },
  };
}

function renderMemoryApp(initialEntries: string[], initialIndex?: number) {
  const router = createMemoryRouter([{ path: '*', element: <App /> }], {
    initialEntries,
    initialIndex,
  });
  const events: Array<{ action: string; url: string; key: string }> = [];
  const unsubscribe = router.subscribe((state) => {
    events.push({
      action: state.historyAction,
      url: `${state.location.pathname}${state.location.search}`,
      key: state.location.key,
    });
  });
  const view = render(<RouterProvider router={router} />);
  return { router, events, unsubscribe, view };
}

describe('阶段五第五批 PR #22 审查缺陷定向回归测试（P2-1 / P3-1 / P3-2 / P3-3）', () => {
  beforeEach(async () => {
    await resetDb();
    dictionaryInitController.reset();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  describe('P2-1（CE-9）：笔记冲突后代次复核失败不得被吞掉', () => {
    it('CE-9a：恢复至新代次 G2 且代次读取失败时，保留原笔记 N1 与草稿，不泄露 N2，不显示加载最新笔记且零写入', async () => {
      const user = userEvent.setup();
      const version = await seedDictionary([{ word: 'verify', translation: 'v. 核实' }]);
      dictionaryInitController.reset({
        availability: { status: 'available', activeVersion: version },
      });

      const wordId: WordId = 'word:v1:verify';
      const g1 = await getDataGeneration();
      await saveWordNote(wordId, { text: '原笔记 N1', examples: ['N1 example'] }, g1);

      // Prepare backup containing N2 for silent cross-tab full restore
      const backupService = createBackupService(db);
      await saveWordNote(wordId, { text: '新代次笔记 N2', examples: ['N2 example'] }, g1);
      const backupN2 = await backupService.exportBackup();
      // Restore DB back to N1 before opening the page
      await saveWordNote(wordId, { text: '原笔记 N1', examples: ['N1 example'] }, g1);

      renderApp(wordPath(wordId));
      expect(await screen.findByText('原笔记 N1')).toBeTruthy();

      await user.click(screen.getByRole('button', { name: '编辑' }));
      const noteInput = screen.getByLabelText('笔记') as HTMLTextAreaElement;
      await user.clear(noteInput);
      await user.type(noteInput, '用户未提交草稿 D');

      // Peer tab performs silent full restore to G2 with note N2
      const validatedN2 = await backupService.validateBackup(backupN2.text);
      const prepN2 = await backupService.prepareRestore(validatedN2);
      await backupService.restoreBackup(prepN2, true);
      const beforeAttempt = await snapshotAllUserTables();

      const saveSpy = vi.spyOn(dictionaryService, 'saveWordNote');
      const deleteSpy = vi.spyOn(dictionaryService, 'deleteWordNote');
      vi.spyOn(dataGenerationService, 'getDataGeneration').mockRejectedValueOnce(
        new Error('IDB generation read failed'),
      );

      await user.click(screen.getByRole('button', { name: '保存笔记' }));

      // Must enter read-failed state: no unverified N2, no 加载最新笔记, read-only retry shown
      expect(await screen.findByRole('button', { name: '重新读取最新笔记' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: '加载最新笔记' })).toBeNull();
      expect(screen.queryByText('新代次笔记 N2')).toBeNull();
      expect((screen.getByLabelText('笔记') as HTMLTextAreaElement).value).toBe('用户未提交草稿 D');
      expect(saveSpy).not.toHaveBeenCalled();
      expect(deleteSpy).not.toHaveBeenCalled();

      // Canceling must display original N1 and never unverified N2
      await user.click(screen.getByRole('button', { name: '取消' }));
      expect(await screen.findByText('原笔记 N1')).toBeTruthy();
      expect(screen.queryByText('新代次笔记 N2')).toBeNull();
      expect(await snapshotAllUserTables()).toEqual(beforeAttempt);
    });

    it('CE-9b：代次读取暂时失败后，同代次只读重试成功才允许主动加载最新笔记，且全程不触发写入', async () => {
      const user = userEvent.setup();
      const version = await seedDictionary([{ word: 'retryable', translation: 'adj. 可重试的' }]);
      dictionaryInitController.reset({
        availability: { status: 'available', activeVersion: version },
      });

      const wordId: WordId = 'word:v1:retryable';
      const g1 = await getDataGeneration();
      await saveWordNote(wordId, { text: '原笔记 N1', examples: [] }, g1);

      renderApp(wordPath(wordId));
      expect(await screen.findByText('原笔记 N1')).toBeTruthy();

      await user.click(screen.getByRole('button', { name: '编辑' }));
      const noteInput = screen.getByLabelText('笔记') as HTMLTextAreaElement;
      await user.clear(noteInput);
      await user.type(noteInput, '本地草稿 D');

      // Same-generation peer edit to N2
      await saveWordNote(wordId, { text: '同代次他页笔记 N2', examples: ['Peer ex'] }, g1);
      const beforeAttempt = await snapshotAllUserTables();

      const saveSpy = vi.spyOn(dictionaryService, 'saveWordNote');
      const deleteSpy = vi.spyOn(dictionaryService, 'deleteWordNote');
      vi.spyOn(dataGenerationService, 'getDataGeneration').mockRejectedValueOnce(
        new Error('temporary generation error'),
      );

      await user.click(screen.getByRole('button', { name: '保存笔记' }));
      const retryBtn = await screen.findByRole('button', { name: '重新读取最新笔记' });
      expect(screen.queryByRole('button', { name: '加载最新笔记' })).toBeNull();
      expect(screen.queryByText('同代次他页笔记 N2')).toBeNull();
      expect((screen.getByLabelText('笔记') as HTMLTextAreaElement).value).toBe('本地草稿 D');

      // Now getDataGeneration recovers; user triggers strictly read-only retry
      await user.click(retryBtn);

      const loadLatestBtn = await screen.findByRole('button', { name: '加载最新笔记' });
      expect(saveSpy).not.toHaveBeenCalled();
      expect(deleteSpy).not.toHaveBeenCalled();
      expect((screen.getByLabelText('笔记') as HTMLTextAreaElement).value).toBe('本地草稿 D');
      expect(await snapshotAllUserTables()).toEqual(beforeAttempt);

      // User actively chooses to load verified latest note
      await user.click(loadLatestBtn);
      expect((screen.getByLabelText('笔记') as HTMLTextAreaElement).value).toBe('同代次他页笔记 N2');
      expect((screen.getByLabelText('我的例句（每行一句）') as HTMLTextAreaElement).value).toBe(
        'Peer ex',
      );
      expect(saveSpy).not.toHaveBeenCalled();
      expect(deleteSpy).not.toHaveBeenCalled();
    });

    it('CE-9c：只读重试期间发生完整恢复，立即进入旧代次锁定状态且禁止旧草稿提交', async () => {
      const user = userEvent.setup();
      const version = await seedDictionary([{ word: 'restored', translation: 'adj. 已恢复的' }]);
      dictionaryInitController.reset({
        availability: { status: 'available', activeVersion: version },
      });

      const wordId: WordId = 'word:v1:restored';
      const g1 = await getDataGeneration();
      await saveWordNote(wordId, { text: '原笔记 N1', examples: [] }, g1);

      const backupService = createBackupService(db);
      const backup = await backupService.exportBackup();

      renderApp(wordPath(wordId));
      expect(await screen.findByText('原笔记 N1')).toBeTruthy();

      await user.click(screen.getByRole('button', { name: '编辑' }));
      await user.type(screen.getByLabelText('笔记'), ' 追加草稿');

      // Peer modifies note to trigger conflict verification, while generation read transiently fails
      await saveWordNote(wordId, { text: '他页修改笔记 N2', examples: [] }, g1);
      vi.spyOn(dataGenerationService, 'getDataGeneration').mockRejectedValueOnce(
        new Error('transient read error'),
      );
      await user.click(screen.getByRole('button', { name: '保存笔记' }));
      const retryBtn = await screen.findByRole('button', { name: '重新读取最新笔记' });

      // Full restore happens before read-only retry finishes
      const validated = await backupService.validateBackup(backup.text);
      const prep = await backupService.prepareRestore(validated);
      await backupService.restoreBackup(prep, true);
      const afterRestore = await snapshotAllUserTables();

      const saveSpy = vi.spyOn(dictionaryService, 'saveWordNote');
      const deleteSpy = vi.spyOn(dictionaryService, 'deleteWordNote');

      await user.click(retryBtn);

      expect(await screen.findByText(/数据已从备份恢复|重新打开页面/)).toBeTruthy();
      expect((screen.getByLabelText('笔记') as HTMLTextAreaElement).disabled).toBe(true);
      expect(screen.queryByRole('button', { name: '加载最新笔记' })).toBeNull();
      expect((screen.getByRole('button', { name: '保存笔记' }) as HTMLButtonElement).disabled).toBe(
        true,
      );
      expect(saveSpy).not.toHaveBeenCalled();
      expect(deleteSpy).not.toHaveBeenCalled();
      expect(await snapshotAllUserTables()).toEqual(afterRestore);
    });

    it('CE-9d：只读重试过程中关闭详情或切换词条，迟到回调被忽略且不污染新词条状态', async () => {
      const user = userEvent.setup();
      const version = await seedDictionary([
        { word: 'firstword', translation: 'n. 第一个词' },
        { word: 'secondword', translation: 'n. 第二个词' },
      ]);
      dictionaryInitController.reset({
        availability: { status: 'available', activeVersion: version },
      });

      const idA: WordId = 'word:v1:firstword';
      const idB: WordId = 'word:v1:secondword';
      const g1 = await getDataGeneration();
      await saveWordNote(idA, { text: 'A 原笔记', examples: [] }, g1);
      await saveWordNote(idB, { text: 'B 原笔记', examples: [] }, g1);

      function SwitchableHarness() {
        const [activeWordId, setActiveWordId] = useState<WordId | null>(idA);
        const [open, setOpen] = useState(true);
        return (
          <MemoryRouter>
            <DataGenerationProvider restored={false}>
              <SettingsProvider>
                <DictionaryProvider>
                  <WordbooksProvider>
                    <ToastProvider>
                      <button type="button" onClick={() => setActiveWordId(idB)}>
                        切换到B
                      </button>
                      <button type="button" onClick={() => setOpen(false)}>
                        关闭详情
                      </button>
                      {open && (
                        <WordDetail validWordId={activeWordId} onClose={() => setOpen(false)} />
                      )}
                    </ToastProvider>
                  </WordbooksProvider>
                </DictionaryProvider>
              </SettingsProvider>
            </DataGenerationProvider>
          </MemoryRouter>
        );
      }

      render(<SwitchableHarness />);
      expect(await screen.findByText('A 原笔记')).toBeTruthy();

      await user.click(screen.getByRole('button', { name: '编辑' }));
      await user.type(screen.getByLabelText('笔记'), ' 草稿A');

      // Trigger read-failed state on word A
      await saveWordNote(idA, { text: 'A 他页新笔记', examples: [] }, g1);
      vi.spyOn(dataGenerationService, 'getDataGeneration').mockRejectedValueOnce(
        new Error('fail once'),
      );
      await user.click(screen.getByRole('button', { name: '保存笔记' }));
      const retryBtn = await screen.findByRole('button', { name: '重新读取最新笔记' });

      // Start read-only retry with a deferred getWordDetails call
      const realGetWordDetails = dictionaryService.getWordDetails;
      const deferredRetry = createDeferred<Awaited<ReturnType<typeof getWordDetails>>>();
      const detailsSpy = vi
        .spyOn(dictionaryService, 'getWordDetails')
        .mockImplementation((targetId) => {
          if (targetId === idA) {
            return deferredRetry.promise;
          }
          return realGetWordDetails(targetId);
        });

      await user.click(retryBtn);

      // Switch WordDetail prop to word B while word A's retry is still in flight
      await user.click(screen.getByRole('button', { name: '切换到B' }));
      expect(await screen.findByRole('heading', { level: 1, name: 'secondword' })).toBeTruthy();
      expect(await screen.findByText('B 原笔记')).toBeTruthy();

      // Now settle word A's stale retry -> must NOT pollute word B
      const aLatest = await realGetWordDetails(idA);
      await act(async () => {
        deferredRetry.resolve(aLatest);
        await Promise.resolve();
      });

      expect(screen.getByRole('heading', { level: 1, name: 'secondword' })).toBeTruthy();
      expect(screen.getByText('B 原笔记')).toBeTruthy();
      expect(screen.queryByRole('button', { name: '加载最新笔记' })).toBeNull();
      expect(screen.queryByText('A 他页新笔记')).toBeNull();

      // Also verify unmount/close during pending retry
      detailsSpy.mockRestore();
      await user.click(screen.getByRole('button', { name: '编辑' }));
      await user.type(screen.getByLabelText('笔记'), ' 草稿B');
      await saveWordNote(idB, { text: 'B 他页新笔记', examples: [] }, g1);
      vi.spyOn(dataGenerationService, 'getDataGeneration').mockRejectedValueOnce(
        new Error('fail once B'),
      );
      await user.click(screen.getByRole('button', { name: '保存笔记' }));
      const retryBtnB = await screen.findByRole('button', { name: '重新读取最新笔记' });

      const deferredCloseRetry = createDeferred<Awaited<ReturnType<typeof getWordDetails>>>();
      vi.spyOn(dictionaryService, 'getWordDetails').mockImplementationOnce(
        () => deferredCloseRetry.promise,
      );
      await user.click(retryBtnB);
      await user.click(screen.getByRole('button', { name: '关闭详情' }));

      await act(async () => {
        deferredCloseRetry.resolve(await realGetWordDetails(idB));
        await Promise.resolve();
      });
      expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    });

    it('CE-9e：普通冲突时最新笔记已被他页删除，保留草稿并允许主动加载空笔记状态', async () => {
      const user = userEvent.setup();
      const version = await seedDictionary([{ word: 'deletednote', translation: 'n. 已删笔记词' }]);
      dictionaryInitController.reset({
        availability: { status: 'available', activeVersion: version },
      });

      const wordId: WordId = 'word:v1:deletednote';
      const g1 = await getDataGeneration();
      const origNote = await saveWordNote(wordId, { text: '原笔记 N1', examples: ['Ex1'] }, g1);

      renderApp(wordPath(wordId));
      expect(await screen.findByText('原笔记 N1')).toBeTruthy();

      await user.click(screen.getByRole('button', { name: '编辑' }));
      await user.type(screen.getByLabelText('笔记'), ' 本地新增草稿');

      // Peer deletes the note completely in same generation
      await deleteWordNote(wordId, origNote, g1);
      const beforeSave = await snapshotAllUserTables();
      const saveSpy = vi.spyOn(dictionaryService, 'saveWordNote');

      await user.click(screen.getByRole('button', { name: '保存笔记' }));

      expect(await screen.findByText(/笔记已在其他页面被删除/)).toBeTruthy();
      expect((screen.getByLabelText('笔记') as HTMLTextAreaElement).value).toBe(
        '原笔记 N1 本地新增草稿',
      );
      expect(saveSpy).not.toHaveBeenCalled();
      expect(await snapshotAllUserTables()).toEqual(beforeSave);

      // Load latest (deleted) note -> clears form to empty state
      await user.click(screen.getByRole('button', { name: '加载最新笔记' }));
      expect((screen.getByLabelText('笔记') as HTMLTextAreaElement).value).toBe('');
      expect((screen.getByLabelText('我的例句（每行一句）') as HTMLTextAreaElement).value).toBe('');
    });
  });

  describe('P3-1（CE-4）：搜索页前进后退与外部 URL 更新不产生多余旧值 REPLACE', () => {
    it('CE-4：alpha → gamma → 后退 → 前进、防抖期间后退、清空后前进、外部 ?q= 更新与详情返回均无旧值覆写且零业务写入', async () => {
      const user = userEvent.setup();
      const version = await seedDictionary([
        { word: 'alpha', translation: 'n. 阿尔法' },
        { word: 'gamma', translation: 'n. 伽马' },
        { word: 'delta', translation: 'n. 德尔塔' },
        { word: 'beta', translation: 'n. 贝塔' },
      ]);
      dictionaryInitController.reset({
        availability: { status: 'available', activeVersion: version },
      });

      const beforeAll = await snapshotAllUserTables();
      const { router, events, unsubscribe } = renderMemoryApp(['/search?q=alpha']);

      try {
        expect(await screen.findByText('n. 阿尔法')).toBeTruthy();
        expect(events).toEqual([]);

        // 1. alpha -> PUSH gamma -> Back (POP alpha) -> Forward (POP gamma)
        await act(async () => {
          await router.navigate('/search?q=gamma');
        });
        expect(await screen.findByText('n. 伽马')).toBeTruthy();

        events.length = 0;
        await act(async () => {
          await router.navigate(-1);
        });
        expect(await screen.findByText('n. 阿尔法')).toBeTruthy();
        expect((screen.getByLabelText('查词输入框') as HTMLInputElement).value).toBe('alpha');
        expect(events.map((e) => `${e.action} ${e.url}`)).toEqual(['POP /search?q=alpha']);

        events.length = 0;
        await act(async () => {
          await router.navigate(1);
        });
        expect(await screen.findByText('n. 伽马')).toBeTruthy();
        expect((screen.getByLabelText('查词输入框') as HTMLInputElement).value).toBe('gamma');
        expect(events.map((e) => `${e.action} ${e.url}`)).toEqual(['POP /search?q=gamma']);

        // 2. Back during 200ms debounce window: typing 'delta' must NOT write back after POP
        events.length = 0;
        const input = screen.getByLabelText('查词输入框') as HTMLInputElement;
        await user.clear(input);
        // Clear triggers immediate REPLACE /search; re-navigate to gamma to test clean debounce back
        await act(async () => {
          await router.navigate('/search?q=alpha');
          await router.navigate('/search?q=gamma');
        });
        expect(await screen.findByText('n. 伽马')).toBeTruthy();
        events.length = 0;

        // Type a single char (starts 200ms debounce, no REPLACE yet), then immediately POP back
        await user.type(screen.getByLabelText('查词输入框'), 'x');
        await act(async () => {
          await router.navigate(-1);
        });
        await new Promise((resolve) => setTimeout(resolve, 320));
        expect(await screen.findByText('n. 阿尔法')).toBeTruthy();
        expect((screen.getByLabelText('查词输入框') as HTMLInputElement).value).toBe('alpha');
        expect(events.map((e) => `${e.action} ${e.url}`)).toEqual(['POP /search?q=alpha']);

        // 3. Clear then immediate Forward (POP gamma)
        events.length = 0;
        await user.click(screen.getByRole('button', { name: '清除搜索' }));
        expect((screen.getByLabelText('查词输入框') as HTMLInputElement).value).toBe('');
        await act(async () => {
          await router.navigate(1);
        });
        await new Promise((resolve) => setTimeout(resolve, 260));
        expect(await screen.findByText('n. 伽马')).toBeTruthy();
        expect((screen.getByLabelText('查词输入框') as HTMLInputElement).value).toBe('gamma');
        expect(events.map((e) => `${e.action} ${e.url}`)).toEqual([
          'REPLACE /search',
          'POP /search?q=gamma',
        ]);

        // 4. Same-route external ?q= update with unrelated param preserved
        await act(async () => {
          await router.navigate('/search?foo=1&q=alpha');
        });
        expect(await screen.findByText('n. 阿尔法')).toBeTruthy();
        events.length = 0;
        await act(async () => {
          await router.navigate('/search?foo=1&q=beta');
        });
        expect(await screen.findByText('n. 贝塔')).toBeTruthy();
        expect(events.map((e) => `${e.action} ${e.url}`)).toEqual(['PUSH /search?foo=1&q=beta']);

        // User edits input -> REPLACE preserves foo=1
        events.length = 0;
        const box = screen.getByLabelText('查词输入框') as HTMLInputElement;
        await user.clear(box);
        await user.type(box, 'delta');
        await vi.waitFor(() => {
          expect(router.state.location.search).toBe('?foo=1&q=delta');
        });
        expect(events.every((e) => e.action === 'REPLACE')).toBe(true);
        expect(events[events.length - 1]?.url).toBe('/search?foo=1&q=delta');

        // 5. Open detail and return preserves scroll position & location.key with zero REPLACE on POP
        const scrollToSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
        Object.defineProperty(window, 'scrollY', { value: 240, configurable: true });
        const keyBeforeOpen = router.state.location.key;

        await user.click(await screen.findByRole('button', { name: /delta/ }));
        expect(await screen.findByRole('heading', { level: 1, name: 'delta' })).toBeTruthy();

        events.length = 0;
        await act(async () => {
          await router.navigate(-1);
        });
        expect(await screen.findByText('n. 德尔塔')).toBeTruthy();
        expect(router.state.location.key).toBe(keyBeforeOpen);
        expect(events.map((e) => `${e.action} ${e.url}`)).toEqual(['POP /search?foo=1&q=delta']);
        await vi.waitFor(() => {
          expect(scrollToSpy).toHaveBeenCalledWith(0, 240);
        });

        // Zero user-table writes throughout all search navigations
        expect(await snapshotAllUserTables()).toEqual(beforeAll);
      } finally {
        unsubscribe();
      }
    });
  });

  describe('P3-2（CE-14）：自定义词条已被删除后不得保留无效重试', () => {
    it('CE-14a：部分保存后他页删除词条，重试原词本进入明确不可继续状态且不重建词条或产生孤立成员', async () => {
      const user = userEvent.setup();
      const g1 = await getDataGeneration();
      const bookA = await createWordbook('主词本A', g1);
      await createWordbook('备用词本B', g1);

      const addSpy = vi
        .spyOn(wordbooksService, 'addWordbookWords')
        .mockRejectedValueOnce(new Error('模拟磁盘写入失败'));

      const { router } = renderMemoryApp(['/custom/new']);
      await user.type(await screen.findByLabelText('单词'), 'ephemeral');
      await user.type(screen.getByLabelText('中文释义（选填）'), '短暂词');
      await user.click(screen.getByRole('button', { name: '创建词条' }));

      const retryBtn = await screen.findByRole('button', { name: '重试加入「主词本A」' });
      expect(addSpy).toHaveBeenCalledTimes(1);
      addSpy.mockRestore();

      // Another tab deletes the saved custom word
      const createdId: WordId = 'word:v1:ephemeral';
      expect(await deleteCustomWord(createdId, g1)).toBe(true);
      const beforeRetry = await snapshotAllUserTables();

      // User retries joining original book -> real service throws WordbookError('word-not-found')
      await user.click(retryBtn);

      expect(await screen.findByText(/词条「ephemeral」已不存在.*可能已在其他页面被删除/)).toBeTruthy();
      expect(screen.queryByText(/词条已保存/)).toBeNull();
      expect(screen.queryByRole('button', { name: /重试加入/ })).toBeNull();
      expect(screen.queryByRole('button', { name: '选择其他单词本加入…' })).toBeNull();
      expect(screen.queryByRole('button', { name: '查看已保存词条' })).toBeNull();

      // Zero recreated custom word and zero orphan members
      expect(await getWordDetails(createdId)).toBeNull();
      expect((await listWordbookWords(bookA.id)).total).toBe(0);
      expect(await snapshotAllUserTables()).toEqual(beforeRetry);

      // Safe exit back to /search works
      await user.click(screen.getByRole('button', { name: '返回查词' }));
      await vi.waitFor(() => {
        expect(router.state.location.pathname).toBe('/search');
      });
    });

    it('CE-14b：部分保存后他页删除词条，选择其他词本重试同样进入明确不可继续状态并关闭选择器', async () => {
      const user = userEvent.setup();
      const g1 = await getDataGeneration();
      await createWordbook('主词本A', g1);
      const bookB = await createWordbook('备用词本B', g1);

      const addSpy = vi
        .spyOn(wordbooksService, 'addWordbookWords')
        .mockRejectedValueOnce(new Error('模拟首次加入失败'));

      renderApp('/custom/new');
      await user.type(await screen.findByLabelText('单词'), 'vanished');
      await user.type(screen.getByLabelText('中文释义（选填）'), '消失词');
      await user.click(screen.getByRole('button', { name: '创建词条' }));

      const pickOtherBtn = await screen.findByRole('button', { name: '选择其他单词本加入…' });
      addSpy.mockRestore();

      const createdId: WordId = 'word:v1:vanished';
      expect(await deleteCustomWord(createdId, g1)).toBe(true);
      const beforeRetry = await snapshotAllUserTables();

      await user.click(pickOtherBtn);
      const dialog = await screen.findByRole('dialog', { name: '选择目标单词本' });
      await user.click(within(dialog).getByRole('option', { name: /备用词本B/ }));

      expect(await screen.findByText(/词条「vanished」已不存在.*可能已在其他页面被删除/)).toBeTruthy();
      expect(screen.queryByRole('dialog', { name: '选择目标单词本' })).toBeNull();
      expect(screen.queryByText(/词条已保存/)).toBeNull();
      expect(screen.queryByRole('button', { name: /重试加入/ })).toBeNull();
      expect(screen.queryByRole('button', { name: '选择其他单词本加入…' })).toBeNull();
      expect(screen.queryByRole('button', { name: '查看已保存词条' })).toBeNull();
      expect((await listWordbookWords(bookB.id)).total).toBe(0);
      expect(await snapshotAllUserTables()).toEqual(beforeRetry);
    });

    it('CE-14c：首次加入遇到 word-not-found、完整恢复代次优先、以及目标词本被删但词条仍在时的处理一致', async () => {
      const user = userEvent.setup();
      const g1 = await getDataGeneration();
      const bookA = await createWordbook('主词本A', g1);
      const bookB = await createWordbook('备用词本B', g1);

      // Case 1: Initial join throws WordbookError('word-not-found')
      const initialMissingSpy = vi
        .spyOn(wordbooksService, 'addWordbookWords')
        .mockRejectedValueOnce(new WordbookError('word-not-found', '找不到词条'));

      const firstView = renderApp('/custom/new');
      await user.type(await screen.findByLabelText('单词'), 'ghostinit');
      await user.type(screen.getByLabelText('中文释义（选填）'), '首加即删');
      await user.click(screen.getByRole('button', { name: '创建词条' }));

      expect(await screen.findByText(/词条「ghostinit」已不存在/)).toBeTruthy();
      expect(screen.queryByRole('button', { name: /重试加入/ })).toBeNull();
      expect(screen.queryByRole('button', { name: '查看已保存词条' })).toBeNull();
      initialMissingSpy.mockRestore();
      firstView.unmount();

      // Case 2: Target book deleted while word still exists -> allows picking another book & viewing word
      const bookMissingSpy = vi
        .spyOn(wordbooksService, 'addWordbookWords')
        .mockRejectedValueOnce(new Error('first storage error'));

      const secondView = renderApp('/custom/new');
      await user.type(await screen.findByLabelText('单词'), 'survivor');
      await user.type(screen.getByLabelText('中文释义（选填）'), '词条健在');
      await user.click(screen.getByRole('button', { name: '创建词条' }));

      const retryBookABtn = await screen.findByRole('button', { name: '重试加入「主词本A」' });
      bookMissingSpy.mockRestore();
      await deleteWordbook(bookA.id, g1);

      const beforeRetry = await snapshotAllUserTables();
      const saveAgain = vi.spyOn(dictionaryService, 'saveCustomWord');
      const joinAgain = vi.spyOn(wordbooksService, 'addWordbookWords');
      const generationRead = createDeferred<void>();
      const started = createDeferred<void>();
      const readGeneration = dataGenerationService.getDataGeneration;
      const check = vi.spyOn(dataGenerationService, 'getDataGeneration').mockImplementationOnce(async () => {
        const generation = await readGeneration();
        started.resolve();
        await generationRead.promise;
        return generation;
      });
      await user.click(retryBookABtn);
      await started.promise;
      expect(screen.getByText(/词条已保存。加入「主词本A」失败/)).toBeTruthy();
      expect((retryBookABtn as HTMLButtonElement).disabled).toBe(true);
      await act(async () => {
        generationRead.resolve();
        await check.mock.results[0].value;
      });
      check.mockRestore();
      expect(saveAgain).not.toHaveBeenCalled();
      expect(joinAgain).toHaveBeenCalledTimes(1);
      expect(joinAgain.mock.calls[0][0]).toBe(bookA.id);
      expect(joinAgain.mock.calls[0][2]).toBe(g1);
      saveAgain.mockRestore();
      joinAgain.mockRestore();
      expect(await snapshotAllUserTables()).toEqual(beforeRetry);
      expect(await screen.findByText(/词条已保存。加入「主词本A」失败/)).toBeTruthy();
      expect(screen.queryByRole('button', { name: '重试加入「主词本A」' })).toBeNull();
      expect((screen.getByRole('button', { name: '选择其他单词本加入…' }) as HTMLButtonElement).disabled).toBe(false);
      expect((screen.getByRole('button', { name: '查看已保存词条' }) as HTMLButtonElement).disabled).toBe(false);

      // Case 3: Full restore takes priority over word-not-found
      const backupService = createBackupService(db);
      const backup = await backupService.exportBackup();
      const validated = await backupService.validateBackup(backup.text);
      const prep = await backupService.prepareRestore(validated);
      await backupService.restoreBackup(prep, true);

      const wordNotFoundAfterRestore = vi
        .spyOn(wordbooksService, 'addWordbookWords')
        .mockRejectedValueOnce(new WordbookError('word-not-found', '找不到词条'));

      await user.click(screen.getByRole('button', { name: '选择其他单词本加入…' }));
      const dialog = await screen.findByRole('dialog', { name: '选择目标单词本' });
      await user.click(within(dialog).getByRole('option', { name: /备用词本B/ }));

      expect(await screen.findByRole('button', { name: '重新打开页面' })).toBeTruthy();
      expect(screen.queryByText(/可能已在其他页面被删除/)).toBeNull();
      expect(wordNotFoundAfterRestore).toHaveBeenCalledTimes(1);
      expect((await listWordbookWords(bookB.id)).total).toBe(0);
      secondView.unmount();
    });
  });

  describe('P3-3：词条详情卸载或关闭后不得发送过期 Toast 且保持写保护', () => {
    it('加入其他词本发起后立即离页：写入完成前 hasAppWrites 为 true，写入落库一次，新页面无过期 Toast', async () => {
      const user = userEvent.setup();
      const version = await seedDictionary([{ word: 'unmountadd', translation: 'n. 离页加入测试' }]);
      dictionaryInitController.reset({
        availability: { status: 'available', activeVersion: version },
      });

      const g1 = await getDataGeneration();
      await createWordbook('当前词本', g1);
      const bookB = await createWordbook('其他词本B', g1);
      const wordId: WordId = 'word:v1:unmountadd';

      const deferredAdd = createDeferred<{ added: number; duplicate: number }>();
      const realAdd = wordbooksService.addWordbookWords;
      let commitPromise: Promise<{ added: number; duplicate: number }> | null = null;
      const addSpy = vi
        .spyOn(wordbooksService, 'addWordbookWords')
        .mockImplementation((bookId, ids, gen) => {
          commitPromise = realAdd(bookId, ids, gen);
          return deferredAdd.promise;
        });

      const { router } = renderMemoryApp([wordPath(wordId)]);
      expect(await screen.findByRole('heading', { level: 1, name: 'unmountadd' })).toBeTruthy();

      await user.click(screen.getByRole('button', { name: '加入其他单词本…' }));
      const dialog = await screen.findByRole('dialog', { name: '选择目标单词本' });
      await user.click(within(dialog).getByRole('option', { name: /其他词本B/ }));

      await vi.waitFor(() => {
        expect(addSpy).toHaveBeenCalledTimes(1);
      });
      expect(hasAppWrites()).toBe(true);

      // Leave WordDetailPage immediately while addWordbookWords is still in flight
      await act(async () => {
        await router.navigate('/search');
      });
      expect(await screen.findByLabelText('查词输入框')).toBeTruthy();
      expect(hasAppWrites()).toBe(true);

      // Now finish the real write
      const realResult = await commitPromise!;
      await act(async () => {
        deferredAdd.resolve(realResult);
        await Promise.resolve();
      });

      await vi.waitFor(() => {
        expect(hasAppWrites()).toBe(false);
      });
      expect((await listWordbookWords(bookB.id)).total).toBe(1);
      expect(screen.queryByText('已加入「其他词本B」')).toBeNull();
      expect(screen.queryByText('已在「其他词本B」中')).toBeNull();
    });

    it('关闭词条弹层后，重复加入与失败回调均不发送过期 Toast 或触发卸载后状态更新，且 hasAppWrites 在结算前保持 true', async () => {
      const user = userEvent.setup();
      const version = await seedDictionary([{ word: 'modalclose', translation: 'n. 弹层关闭测试' }]);
      dictionaryInitController.reset({
        availability: { status: 'available', activeVersion: version },
      });

      const g1 = await getDataGeneration();
      await createWordbook('当前词本', g1);
      const bookB = await createWordbook('目标词本B', g1);
      const wordId: WordId = 'word:v1:modalclose';
      await addWordbookWords(bookB.id, [wordId], g1);

      function ModalHarness() {
        const [open, setOpen] = useState(true);
        return (
          <MemoryRouter>
            <DataGenerationProvider restored={false}>
              <SettingsProvider>
                <DictionaryProvider>
                  <WordbooksProvider>
                    <ToastProvider>
                      <button type="button" onClick={() => setOpen(false)}>
                        关闭词条弹层
                      </button>
                      <button type="button" onClick={() => setOpen(true)}>
                        重新打开词条弹层
                      </button>
                      {open && <WordDetail validWordId={wordId} onClose={() => setOpen(false)} />}
                    </ToastProvider>
                  </WordbooksProvider>
                </DictionaryProvider>
              </SettingsProvider>
            </DataGenerationProvider>
          </MemoryRouter>
        );
      }

      // 1. Duplicate member settled after closing modal -> no stale toast
      const deferredDup = createDeferred<{ added: number; duplicate: number }>();
      const dupSpy = vi
        .spyOn(wordbooksService, 'addWordbookWords')
        .mockReturnValueOnce(deferredDup.promise);

      render(<ModalHarness />);
      expect(await screen.findByRole('heading', { level: 1, name: 'modalclose' })).toBeTruthy();

      await user.click(screen.getByRole('button', { name: '加入其他单词本…' }));
      let dialog = await screen.findByRole('dialog', { name: '选择目标单词本' });
      await user.click(within(dialog).getByRole('option', { name: /目标词本B/ }));

      await vi.waitFor(() => {
        expect(dupSpy).toHaveBeenCalledTimes(1);
      });
      expect(hasAppWrites()).toBe(true);

      await user.click(screen.getByRole('button', { name: '关闭词条弹层' }));
      expect(hasAppWrites()).toBe(true);

      await act(async () => {
        deferredDup.resolve({ added: 0, duplicate: 1 });
        await Promise.resolve();
      });
      await vi.waitFor(() => {
        expect(hasAppWrites()).toBe(false);
      });
      expect(screen.queryByText('已在「目标词本B」中')).toBeNull();
      dupSpy.mockRestore();

      // 2. Failure settled after closing modal -> no stale toast or post-unmount state update
      const deferredFail = createDeferred<{ added: number; duplicate: number }>();
      const failSpy = vi
        .spyOn(wordbooksService, 'addWordbookWords')
        .mockReturnValueOnce(deferredFail.promise);

      await user.click(screen.getByRole('button', { name: '重新打开词条弹层' }));
      expect(await screen.findByRole('heading', { level: 1, name: 'modalclose' })).toBeTruthy();

      await user.click(screen.getByRole('button', { name: '加入其他单词本…' }));
      dialog = await screen.findByRole('dialog', { name: '选择目标单词本' });
      await user.click(within(dialog).getByRole('option', { name: /目标词本B/ }));

      await vi.waitFor(() => {
        expect(failSpy).toHaveBeenCalledTimes(1);
      });
      expect(hasAppWrites()).toBe(true);

      await user.click(screen.getByRole('button', { name: '关闭词条弹层' }));
      expect(hasAppWrites()).toBe(true);

      await act(async () => {
        deferredFail.reject(new Error('storage write failed after close'));
        await Promise.resolve();
      });
      await vi.waitFor(() => {
        expect(hasAppWrites()).toBe(false);
      });
      expect(screen.queryByText(/storage write failed after close/)).toBeNull();
    });
  });
});
