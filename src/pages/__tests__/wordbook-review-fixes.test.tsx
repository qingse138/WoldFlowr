// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../App';
import { ToastProvider } from '../../components/Toast';
import { WordbookBrowserSheet } from '../../components/WordbookBrowserSheet';
import { WordbookPicker } from '../../components/WordbookPicker';
import { db } from '../../db/instance';
import { DataGenerationProvider } from '../../hooks/useDataGeneration';
import { WordbooksProvider } from '../../hooks/useWordbooks';
import { getDataGeneration } from '../../services/data-generation';
import * as learningWordListService from '../../services/learning-word-list';
import { getRecallSession, rateRecall, startSelectedRecallSession } from '../../services/recall-sessions';
import { getSettings } from '../../services/settings';
import * as wordbooksService from '../../services/wordbooks';
import type { Wordbook, WordId } from '../../types';
import type { WordbookStats } from '../../services/wordbooks';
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

async function learnWordsExternally(bookId: string, wordIds: readonly WordId[]) {
  let view = await startSelectedRecallSession(bookId, wordIds);
  expect(view).not.toBeNull();
  for (let step = 0; step < wordIds.length; step++) {
    expect(view?.state).toBe('ready');
    if (!view || view.state !== 'ready') break;
    await rateRecall({
      sessionId: view.session.id,
      operationId: view.current.operationId,
      rating: 'Good',
      activeDurationMs: 1000,
    });
    if (step + 1 < wordIds.length) {
      view = await getRecallSession(view.session.id);
    }
  }
}

describe('PR #19 独立审查定向修复回归测试', () => {
  beforeEach(async () => {
    await resetDb();
    dictionaryInitController.reset();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    cleanup();
  });

  it('P1-1 反例 A：未学习筛选下打开移动选择器后他页学完 apple 且词典刷新收缩选区，旧移动意图立即失效且零写入', async () => {
    const user = userEvent.setup();
    const v1 = await seedDictionary([
      { word: 'apple', translation: 'n. 苹果' },
      { word: 'banana', translation: 'n. 香蕉' },
    ]);
    dictionaryInitController.reset({ availability: { status: 'available', activeVersion: v1 } });

    const src = await wordbooksService.createWordbook('来源本A');
    const dst = await wordbooksService.createWordbook('目标本B');
    await wordbooksService.addWordbookWords(src.id, ['word:v1:apple', 'word:v1:banana']);

    renderApp('/books?filter=unlearned');
    expect(await screen.findByText('apple')).toBeTruthy();
    expect(screen.getByText('banana')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '选择' }));
    await user.click(screen.getByRole('checkbox', { name: /apple/ }));
    await user.click(screen.getByRole('checkbox', { name: /banana/ }));
    expect(screen.getByText('已选 2')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '移动到…' }));
    const picker = await screen.findByRole('dialog', { name: '移动到其他单词本' });
    expect(within(picker).getByText('来源词本：「来源本A」· 已选 2 个单词')).toBeTruthy();

    // Another tab learns apple -> apple leaves unlearned filter
    await learnWordsExternally(src.id, ['word:v1:apple']);
    const snapshotAfterOtherTabLearn = await snapshotAllUserTables();

    // Dictionary version changes -> triggers silent refresh on WordbookDetailPage
    act(() => {
      dictionaryInitController.emitAvailability({ status: 'available', activeVersion: 'v2' });
    });

    // Old move target picker must immediately close/invalidate, and selection shrinks to 1 (banana)
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '移动到其他单词本' })).toBeNull();
    });
    await waitFor(() => {
      expect(screen.getByText('已选 1')).toBeTruthy();
    });
    expect(screen.queryByRole('checkbox', { name: /apple/ })).toBeNull();
    expect(screen.getByRole('checkbox', { name: /banana/ }).getAttribute('aria-checked')).toBe('true');

    // Zero unintended writes beyond the other tab's learning
    expect(await snapshotAllUserTables()).toEqual(snapshotAfterOtherTabLearn);
    expect((await wordbooksService.listWordbookWords(src.id)).total).toBe(2);
    expect((await wordbooksService.listWordbookWords(dst.id)).total).toBe(0);
  });

  it('P1-1 反例 B：分页读取期间禁止变更选区和发起批量操作，分页重读收缩选区后新发起复制仅作用实际剩余词', async () => {
    const user = userEvent.setup();
    const entries = Array.from({ length: 55 }, (_, i) => ({
      word: `word${String(i + 1).padStart(2, '0')}`,
      translation: `释义 ${i + 1}`,
    }));
    const v1 = await seedDictionary(entries);
    dictionaryInitController.reset({ availability: { status: 'available', activeVersion: v1 } });

    const src = await wordbooksService.createWordbook('分页来源本');
    const dst = await wordbooksService.createWordbook('分页目标本');
    await wordbooksService.addWordbookWords(
      src.id,
      entries.map((entry) => `word:v1:${entry.word}` as const),
    );

    renderApp('/books?filter=unlearned');
    expect(await screen.findByText('word01')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '选择' }));
    await user.click(screen.getByRole('checkbox', { name: /word01/ }));
    await user.click(screen.getByRole('checkbox', { name: /word02/ }));
    expect(screen.getByText('已选 2')).toBeTruthy();

    // Intercept the next listLearningWords call (offset 50) with a controllable deferred promise
    const origList = learningWordListService.listLearningWords;
    const page2Deferred = createDeferred<Awaited<ReturnType<typeof origList>>>();
    let intercepted = false;
    const listSpy = vi
      .spyOn(learningWordListService, 'listLearningWords')
      .mockImplementation((bookId, options) => {
        if (!intercepted && options?.offset === 50) {
          intercepted = true;
          return page2Deferred.promise;
        }
        return origList(bookId, options);
      });

    await user.click(screen.getByRole('button', { name: /加载更多（已显示 50 \/ 55）/ }));
    await waitFor(() => expect(intercepted).toBe(true));

    // While pagination is in flight: checkboxes, select-all, clear, and all 7 batch actions MUST be disabled
    expect(screen.getByRole<HTMLButtonElement>('checkbox', { name: /word03/ }).disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '全选当前已加载' }).disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '清空选择' }).disabled).toBe(true);
    for (const label of ['学习所选', '提前复习', '拼写所选', '复制到…', '移动到…', '重置背诵', '移出']) {
      expect(screen.getByRole<HTMLButtonElement>('button', { name: label }).disabled).toBe(true);
    }

    // Another tab learns word01 while pagination is in flight -> total shrinks from 55 to 54
    await learnWordsExternally(src.id, ['word:v1:word01']);

    // Resolve the intercepted offset=50 call with real DB data (total=54 !== 55 -> triggers readListPrefix)
    const realPage2 = await origList(src.id, {
      search: '',
      filter: 'unlearned',
      sort: 'importOrder',
      direction: 'asc',
      offset: 50,
      limit: 50,
    });
    await act(async () => {
      page2Deferred.resolve(realPage2);
      await page2Deferred.promise;
    });
    listSpy.mockRestore();

    // After prefix re-read finishes, word01 is gone and selection cleanly shrunk to 1 (word02)
    await waitFor(() => {
      expect(screen.getByText('已选 1')).toBeTruthy();
    });
    expect(screen.queryByRole('checkbox', { name: /word01/ })).toBeNull();
    expect(screen.getByRole('checkbox', { name: /word02/ }).getAttribute('aria-checked')).toBe('true');

    // Now copy -> only word02 is copied (NOT word01!)
    await user.click(screen.getByRole('button', { name: '复制到…' }));
    const copyDialog = await screen.findByRole('dialog', { name: '复制到其他单词本' });
    expect(within(copyDialog).getByText('来源词本：「分页来源本」· 已选 1 个单词')).toBeTruthy();
    await user.click(within(copyDialog).getByRole('option', { name: /分页目标本/ }));

    await waitFor(async () => {
      expect((await wordbooksService.listWordbookWords(dst.id)).total).toBe(1);
    });
    const dstItems = await wordbooksService.listWordbookWords(dst.id);
    expect(dstItems.items.map((item) => item.member.wordId)).toEqual(['word:v1:word02']);
  });

  it('P1-1 复制选择器、移动确认框和重置预览在选区收缩或变化后立即失效，重新勾选相同单词也不会自动复活', async () => {
    const user = userEvent.setup();
    const v1 = await seedDictionary([
      { word: 'alpha', translation: 'n. 阿尔法' },
      { word: 'beta', translation: 'n. 贝塔' },
      { word: 'gamma', translation: 'n. 伽马' },
    ]);
    dictionaryInitController.reset({ availability: { status: 'available', activeVersion: v1 } });

    const src = await wordbooksService.createWordbook('意图校验本');
    const dst = await wordbooksService.createWordbook('意图目标本');
    await wordbooksService.addWordbookWords(src.id, [
      'word:v1:alpha',
      'word:v1:beta',
      'word:v1:gamma',
    ]);

    renderApp('/books?filter=unlearned');
    expect(await screen.findByText('alpha')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '选择' }));
    await user.click(screen.getByRole('checkbox', { name: /alpha/ }));
    await user.click(screen.getByRole('checkbox', { name: /beta/ }));
    await user.click(screen.getByRole('checkbox', { name: /gamma/ }));
    expect(screen.getByText('已选 3')).toBeTruthy();

    // 1. Copy target picker open -> another tab learns alpha -> silent refresh shrinks selection 3 -> 2 -> picker closes & zero transfer writes
    await user.click(screen.getByRole('button', { name: '复制到…' }));
    expect(await screen.findByRole('dialog', { name: '复制到其他单词本' })).toBeTruthy();

    await learnWordsExternally(src.id, ['word:v1:alpha']);
    const snapAfterAlphaLearn = await snapshotAllUserTables();
    act(() => {
      dictionaryInitController.emitAvailability({ status: 'available', activeVersion: 'v2' });
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '复制到其他单词本' })).toBeNull();
      expect(screen.getByText('已选 2')).toBeTruthy();
      expect(screen.getByRole<HTMLButtonElement>('button', { name: '移动到…' }).disabled).toBe(false);
    });
    expect(await snapshotAllUserTables()).toEqual(snapAfterAlphaLearn);

    // 2. Move confirm open -> another tab learns beta -> silent refresh shrinks selection 2 -> 1 -> move confirm closes & zero transfer writes
    await user.click(screen.getByRole('button', { name: '移动到…' }));
    const movePicker = await screen.findByRole('dialog', { name: '移动到其他单词本' });
    await user.click(within(movePicker).getByRole('option', { name: /意图目标本/ }));
    expect(await screen.findByRole('dialog', { name: '移动单词' })).toBeTruthy();

    await learnWordsExternally(src.id, ['word:v1:beta']);
    const snapAfterBetaLearn = await snapshotAllUserTables();
    act(() => {
      dictionaryInitController.emitAvailability({ status: 'available', activeVersion: 'v3' });
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '移动单词' })).toBeNull();
      expect(screen.getByText('已选 1')).toBeTruthy();
    });
    expect(await snapshotAllUserTables()).toEqual(snapAfterBetaLearn);
    expect((await wordbooksService.listWordbookWords(dst.id)).total).toBe(0);

    // 3. Switch to all filter -> select learned alpha & beta -> open Reset preview -> refresh invalidates it -> uncheck & re-check beta -> MUST NOT resurrect
    await user.click(screen.getByRole('button', { name: /^全部\s+3$/ }));
    expect(await screen.findByRole('checkbox', { name: /alpha/ })).toBeTruthy();
    await user.click(screen.getByRole('checkbox', { name: /alpha/ }));
    await user.click(screen.getByRole('checkbox', { name: /beta/ }));
    await user.click(screen.getByRole('button', { name: '重置背诵' }));
    expect(await screen.findByRole('dialog', { name: '确认重置背诵状态' })).toBeTruthy();

    const snapBeforeResetInvalidation = await snapshotAllUserTables();
    act(() => {
      dictionaryInitController.emitAvailability({ status: 'available', activeVersion: 'v4' });
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '确认重置背诵状态' })).toBeNull();
      expect(screen.getByRole<HTMLButtonElement>('checkbox', { name: /beta/ }).disabled).toBe(false);
    });

    // Uncheck beta and re-check beta (and swap to gamma & back) -> old reset preview MUST NOT pop back open!
    await user.click(screen.getByRole('checkbox', { name: /beta/ }));
    await user.click(screen.getByRole('checkbox', { name: /gamma/ }));
    expect(screen.getByText('已选 2')).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: '确认重置背诵状态' })).toBeNull();

    await user.click(screen.getByRole('checkbox', { name: /gamma/ }));
    await user.click(screen.getByRole('checkbox', { name: /beta/ }));
    expect(screen.getByText('已选 2')).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: '确认重置背诵状态' })).toBeNull();
    expect(await snapshotAllUserTables()).toEqual(snapBeforeResetInvalidation);
    expect(dst.id).toBeTruthy();
  });

  it('P1-1 复制与移动返回 missing > 0 时明确提示缺失数量与实际成功数量', async () => {
    const user = userEvent.setup();
    const v1 = await seedDictionary([
      { word: 'apple', translation: 'n. 苹果' },
      { word: 'banana', translation: 'n. 香蕉' },
      { word: 'cherry', translation: 'n. 樱桃' },
    ]);
    dictionaryInitController.reset({ availability: { status: 'available', activeVersion: v1 } });

    const src = await wordbooksService.createWordbook('缺失来源本');
    const dst = await wordbooksService.createWordbook('缺失目标本');
    await wordbooksService.addWordbookWords(src.id, [
      'word:v1:apple',
      'word:v1:banana',
      'word:v1:cherry',
    ]);

    renderApp('/books');
    expect(await screen.findByText('apple')).toBeTruthy();

    // Case 1: Copy with missing > 0 (apple removed in another tab right before target picked)
    await user.click(screen.getByRole('button', { name: '选择' }));
    await user.click(screen.getByRole('checkbox', { name: /apple/ }));
    await user.click(screen.getByRole('checkbox', { name: /banana/ }));
    await user.click(screen.getByRole('button', { name: '复制到…' }));
    const copyDialog = await screen.findByRole('dialog', { name: '复制到其他单词本' });

    await wordbooksService.removeWordbookWords(src.id, ['word:v1:apple']);
    const beforeCopy = await snapshotAllUserTables();
    const refreshGate = createDeferred<void>();
    const list = learningWordListService.listLearningWords;
    const refresh = vi.spyOn(learningWordListService, 'listLearningWords').mockImplementationOnce(async (...args) => {
      const latest = await list(...args);
      await refreshGate.promise;
      return latest;
    });
    await user.click(within(copyDialog).getByRole('option', { name: /缺失目标本/ }));

    expect(
      await screen.findByText(/已复制 1 个单词到「缺失目标本」.*另有 1 个已不在来源词本中/),
    ).toBeTruthy();
    expect((await wordbooksService.listWordbookWords(dst.id)).items.map((i) => i.member.wordId)).toEqual([
      'word:v1:banana',
    ]);

    const afterCopy = await snapshotAllUserTables();
    expect(afterCopy.tables.wordbookMembers).toHaveLength(beforeCopy.tables.wordbookMembers.length + 1);
    expect(afterCopy).toEqual({
      ...beforeCopy,
      tables: {
        ...beforeCopy.tables,
        wordbookMembers: expect.arrayContaining([
          ...beforeCopy.tables.wordbookMembers,
          { wordbookId: dst.id, wordId: 'word:v1:banana', position: 0 },
        ]),
      },
    });
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    const select = () => screen.getByRole('button', { name: '选择' }) as HTMLButtonElement;
    expect(select().disabled).toBe(true);
    expect(screen.queryByRole('checkbox', { name: /banana/ })).toBeNull();
    await act(async () => {
      refreshGate.resolve();
      await refresh.mock.results[0].value;
    });
    refresh.mockRestore();
    await waitFor(() => {
      expect(screen.queryByText('apple')).toBeNull();
      expect(select().disabled).toBe(false);
    });

    // Case 2: Move with missing > 0 (banana removed in another tab right before confirm move)
    expect(await snapshotAllUserTables()).toEqual(afterCopy);
    await user.click(select());
    const controls = await screen.findByRole('region', { name: '批量选择控制' });
    expect(within(controls).getByText('已选 0')).toBeTruthy();
    await user.click(screen.getByRole('checkbox', { name: /banana/ }));
    await user.click(screen.getByRole('checkbox', { name: /cherry/ }));
    await user.click(screen.getByRole('button', { name: '移动到…' }));
    const movePicker = await screen.findByRole('dialog', { name: '移动到其他单词本' });
    await user.click(within(movePicker).getByRole('option', { name: /缺失目标本/ }));
    const moveConfirm = await screen.findByRole('dialog', { name: '移动单词' });

    await wordbooksService.removeWordbookWords(src.id, ['word:v1:banana']);
    await user.click(within(moveConfirm).getByRole('button', { name: '确认移动' }));

    expect(
      await screen.findByText(/已移动 1 个到「缺失目标本」.*已从本单词本移出 1 个.*另有 1 个已不在来源词本中/),
    ).toBeTruthy();
    expect((await wordbooksService.listWordbookWords(src.id)).total).toBe(0);
    expect((await wordbooksService.listWordbookWords(dst.id)).total).toBe(2);
  });

  it('P2-1 WordbookBrowserSheet 与共享 WordbookPicker 在 5→4 阈值变化时立即清空旧搜索词并恢复完整列表，空搜索提供清空按钮', async () => {
    const user = userEvent.setup();
    const books: Wordbook[] = [1, 2, 3, 4, 5].map((n) => ({
      id: `wb-${n}`,
      name: `词本-${n}`,
      createdAt: n,
    }));
    const statsSpy = vi.spyOn(wordbooksService, 'getWordbookStats').mockResolvedValue({
      total: 10,
      learned: 3,
      unlearned: 7,
      practiced: 1,
      unpracticed: 9,
    });

    // 1. WordbookBrowserSheet: 5 -> 4 -> 5 threshold transition + empty search clear
    const { rerender } = render(
      <WordbookBrowserSheet
        open
        books={books}
        activeId="wb-1"
        browsingId="wb-1"
        onSelectBook={() => {}}
        onCreateNew={() => {}}
        onClose={() => {}}
      />,
    );

    const sheet = await screen.findByRole('dialog', { name: '选择浏览单词本' });
    const searchInput = within(sheet).getByLabelText('搜索单词本');
    await user.type(searchInput, '词本-5');
    expect(within(sheet).getAllByRole('option')).toHaveLength(1);

    // Shrink from 5 -> 4 books while open -> search box hides AND all 4 books are immediately visible
    rerender(
      <WordbookBrowserSheet
        open
        books={books.slice(0, 4)}
        activeId="wb-1"
        browsingId="wb-1"
        onSelectBook={() => {}}
        onCreateNew={() => {}}
        onClose={() => {}}
      />,
    );
    expect(within(sheet).queryByLabelText('搜索单词本')).toBeNull();
    expect(within(sheet).getAllByRole('option')).toHaveLength(4);

    // Grow back 4 -> 5 books -> search box returns with EMPTY query (old query NOT resurrected)
    rerender(
      <WordbookBrowserSheet
        open
        books={books}
        activeId="wb-1"
        browsingId="wb-1"
        onSelectBook={() => {}}
        onCreateNew={() => {}}
        onClose={() => {}}
      />,
    );
    expect(within(sheet).getByLabelText<HTMLInputElement>('搜索单词本').value).toBe('');
    expect(within(sheet).getAllByRole('option')).toHaveLength(5);

    cleanup();
    statsSpy.mockRestore();

    // 2. Shared WordbookPicker with excludeId: 6 books excluding source = 5 selectable -> delete 1 -> 4 selectable
    const created: Wordbook[] = [];
    for (let i = 1; i <= 6; i++) {
      created.push(await wordbooksService.createWordbook(`可选词本-${i}`));
    }
    const sourceBook = created[0];
    const targetToDelete = created[5];

    const PickerHost = ({ open }: { open: boolean }) => (
      <DataGenerationProvider restored={false}>
        <WordbooksProvider>
          <ToastProvider>
            <WordbookPicker
              open={open}
              title="选择目标词本"
              excludeId={sourceBook.id}
              onSelect={() => {}}
              onClose={() => {}}
            />
          </ToastProvider>
        </WordbooksProvider>
      </DataGenerationProvider>
    );

    const pickerRender = render(<PickerHost open />);
    const pickerDialog = await screen.findByRole('dialog', { name: '选择目标词本' });
    const pickerSearch = await within(pickerDialog).findByLabelText('搜索单词本');

    // Empty search result shows 清空搜索 button and restores all 5 selectable books
    await user.type(pickerSearch, '根本不存在');
    expect(within(pickerDialog).getByText('没有匹配「根本不存在」的单词本')).toBeTruthy();
    await user.click(within(pickerDialog).getByRole('button', { name: '清空搜索' }));
    expect(within(pickerDialog).getAllByRole('option')).toHaveLength(5);

    // Type query matching only 可选词本-6, then delete 可选词本-6 in another tab and reopen/refresh -> 4 selectable books all shown
    await user.type(pickerSearch, '可选词本-6');
    expect(within(pickerDialog).getAllByRole('option')).toHaveLength(1);

    await wordbooksService.deleteWordbook(targetToDelete.id);
    // Re-trigger open refresh (simulating cross-tab refresh / picker update)
    pickerRender.rerender(<PickerHost open={false} />);
    pickerRender.rerender(<PickerHost open />);
    const reopened = await screen.findByRole('dialog', { name: '选择目标词本' });
    await waitFor(() => {
      expect(within(reopened).queryByLabelText('搜索单词本')).toBeNull();
      expect(within(reopened).getAllByRole('option')).toHaveLength(4);
    });
  });

  it('P2-2 词本进度读取失败时不伪造0进度或永久加载中，支持重试恢复、防迟到覆盖且区分0本与空搜索', async () => {
    const user = userEvent.setup();
    const bookA: Wordbook = { id: 'wb-a', name: '词本A', createdAt: 1 };
    const bookB: Wordbook = { id: 'wb-b', name: '词本B', createdAt: 2 };
    const bookC: Wordbook = { id: 'wb-c', name: '词本C', createdAt: 3 };

    const deferredA1 = createDeferred<WordbookStats>();
    const deferredC1 = createDeferred<WordbookStats>();
    let callsA = 0;

    vi.spyOn(wordbooksService, 'getWordbookStats').mockImplementation((id) => {
      if (id === 'wb-a') {
        callsA += 1;
        if (callsA === 1) return deferredA1.promise;
        return Promise.resolve({ total: 20, learned: 10, unlearned: 10, practiced: 4, unpracticed: 16 });
      }
      if (id === 'wb-b') {
        return Promise.resolve({ total: 10, learned: 5, unlearned: 5, practiced: 2, unpracticed: 8 });
      }
      return deferredC1.promise;
    });

    const onSelectBook = vi.fn();
    const { rerender } = render(
      <WordbookBrowserSheet
        open
        books={[bookA, bookB, bookC]}
        activeId="wb-a"
        browsingId="wb-a"
        onSelectBook={onSelectBook}
        onCreateNew={() => {}}
        onClose={() => {}}
      />,
    );

    const sheet = await screen.findByRole('dialog', { name: '选择浏览单词本' });
    // Loading state visible for pending books, ready state for bookB
    expect(await within(sheet).findByText(/共 10 词 · 背诵 5 \/ 10 · 拼写 2 \/ 10/)).toBeTruthy();
    expect(within(sheet).getAllByText('正在读取进度…').length).toBeGreaterThanOrEqual(1);

    // Reject bookA -> shows 进度读取失败 + retry button, never fake 0%, and bookA remains clickable
    await act(async () => {
      deferredA1.reject(new Error('IDB read failed'));
      await Promise.resolve();
    });

    expect(await within(sheet).findByText('进度读取失败')).toBeTruthy();
    expect(within(sheet).getByText('部分单词本进度读取失败，仍可直接切换浏览。')).toBeTruthy();
    expect(within(sheet).queryByText(/共 0 词/)).toBeNull();

    // Selecting failed bookA is NOT blocked
    await user.click(within(sheet).getByRole('option', { name: /词本A/ }));
    expect(onSelectBook).toHaveBeenCalledWith(bookA);

    // Click retry -> bookA recovers with real stats; late resolution from old C1 does NOT pollute newer load
    await user.click(within(sheet).getByRole('button', { name: '重新读取进度' }));
    expect(await within(sheet).findByText(/共 20 词 · 背诵 10 \/ 20 · 拼写 4 \/ 20/)).toBeTruthy();

    // Resolve stale deferredC1 AFTER a newer list replaced bookC -> must not inject stale state
    rerender(
      <WordbookBrowserSheet
        open
        books={[bookA, bookB]}
        activeId="wb-a"
        browsingId="wb-a"
        onSelectBook={onSelectBook}
        onCreateNew={() => {}}
        onClose={() => {}}
      />,
    );
    await act(async () => {
      deferredC1.resolve({ total: 99, learned: 99, unlearned: 0, practiced: 99, unpracticed: 0 });
      await Promise.resolve();
    });
    expect(within(sheet).queryByText(/99\/99/)).toBeNull();

    // Distinct 0-book empty state (no search no-match copy)
    rerender(
      <WordbookBrowserSheet
        open
        books={[]}
        activeId={null}
        browsingId={null}
        onSelectBook={onSelectBook}
        onCreateNew={() => {}}
        onClose={() => {}}
      />,
    );
    expect(within(sheet).getByText('还没有单词本，请先新建单词本。')).toBeTruthy();
    expect(within(sheet).queryByRole('button', { name: '清空搜索' })).toBeNull();
  });

  it('P2-3 跨标签页重命名同步更新顶部与词表且不重查词表不切学习本；删除后清理旧列表、选区与意图并区分读取异常', async () => {
    const user = userEvent.setup();
    const v1 = await seedDictionary([
      { word: 'apple', translation: 'n. 苹果' },
      { word: 'banana', translation: 'n. 香蕉' },
    ]);
    dictionaryInitController.reset({ availability: { status: 'available', activeVersion: v1 } });

    const activeBook = await wordbooksService.createWordbook('当前学习本');
    const browsingBook = await wordbooksService.createWordbook('旧浏览本名');
    await wordbooksService.addWordbookWords(browsingBook.id, ['word:v1:apple', 'word:v1:banana']);

    renderApp(`/books?book=${encodeURIComponent(browsingBook.id)}`);
    expect(await screen.findByRole('button', { name: '切换浏览单词本：旧浏览本名' })).toBeTruthy();
    expect(await screen.findByText('仅浏览 · 旧浏览本名')).toBeTruthy();
    expect(await screen.findByText('apple')).toBeTruthy();

    // Enter select mode so sticky bar also shows source book name
    await user.click(screen.getByRole('button', { name: '选择' }));
    await user.click(screen.getByRole('checkbox', { name: /apple/ }));
    expect(screen.getByText('来源词本：「旧浏览本名」 · 已选 1 项')).toBeTruthy();

    // Spy on listLearningWords to verify rename sync does NOT trigger redundant reload
    const listSpy = vi.spyOn(learningWordListService, 'listLearningWords');

    // Another tab renames browsingBook
    await wordbooksService.renameWordbook(browsingBook.id, '新浏览本名');

    // Open browser selector -> triggers refresh() -> top selector, detail badge & sticky bar all update
    await user.click(screen.getByRole('button', { name: '切换浏览单词本：旧浏览本名' }));
    const sheet = await screen.findByRole('dialog', { name: '选择浏览单词本' });
    await waitFor(() => {
      expect(within(sheet).getByRole('option', { name: /新浏览本名/ })).toBeTruthy();
    });
    await user.click(within(sheet).getByRole('button', { name: '关闭' }));

    expect(screen.getByRole('button', { name: '切换浏览单词本：新浏览本名' })).toBeTruthy();
    expect(screen.getByText('仅浏览 · 新浏览本名')).toBeTruthy();
    expect(screen.getByText('来源词本：「新浏览本名」 · 已选 1 项')).toBeTruthy();
    expect((await getSettings()).activeWordbookId).toBe(activeBook.id);
    expect(listSpy).not.toHaveBeenCalled();
    listSpy.mockRestore();

    // Transient listWordbooks read error MUST NOT falsely mark browsingBook as deleted
    const listBooksFailSpy = vi
      .spyOn(wordbooksService, 'listWordbooks')
      .mockRejectedValueOnce(new Error('transient error'));
    await user.click(screen.getByRole('button', { name: '切换浏览单词本：新浏览本名' }));
    const errSheet = await screen.findByRole('dialog', { name: '选择浏览单词本' });
    await user.click(within(errSheet).getByRole('button', { name: '关闭' }));
    expect(screen.queryByText('单词本不存在')).toBeNull();
    expect(screen.getByText('apple')).toBeTruthy();
    listBooksFailSpy.mockRestore();

    // Now another tab deletes browsingBook while select mode & selection are active
    await wordbooksService.deleteWordbook(browsingBook.id);
    await user.click(screen.getByRole('button', { name: '切换浏览单词本：新浏览本名' }));
    const delSheet = await screen.findByRole('dialog', { name: '选择浏览单词本' });
    await waitFor(() => {
      expect(within(delSheet).queryByRole('option', { name: /新浏览本名/ })).toBeNull();
    });
    await user.click(within(delSheet).getByRole('button', { name: '关闭' }));

    // Stale list, selection, and batch toolbar are cleared; explicit notFound state is displayed
    expect(await screen.findByText('单词本不存在')).toBeTruthy();
    expect(screen.queryByText('apple')).toBeNull();
    expect(screen.queryByRole('toolbar', { name: '批量成员操作' })).toBeNull();
    expect((await getSettings()).activeWordbookId).toBe(activeBook.id);
  });

  it('P3-1 WordbookPicker 在异步选择与新建提交中禁止 Escape、遮罩点击和关闭按钮关闭，失败后可重试和关闭', async () => {
    const user = userEvent.setup();
    const book1 = await wordbooksService.createWordbook('保护本1');

    const selectDeferred = createDeferred<void>();
    const onSelect = vi.fn().mockImplementationOnce(() => selectDeferred.promise);
    const onClose = vi.fn();

    render(
      <DataGenerationProvider restored={false}>
        <WordbooksProvider>
          <ToastProvider>
            <WordbookPicker
              open
              title="异步选择测试"
              onSelect={onSelect}
              onClose={onClose}
            />
          </ToastProvider>
        </WordbooksProvider>
      </DataGenerationProvider>,
    );

    const dialog = await screen.findByRole('dialog', { name: '异步选择测试' });
    const option = await within(dialog).findByRole('option', { name: /保护本1/ });
    await user.click(option);
    await waitFor(() => expect(onSelect).toHaveBeenCalledTimes(1));

    // Close button disabled, Escape blocked, backdrop click blocked while selecting
    const closeBtn = within(dialog).getByRole<HTMLButtonElement>('button', { name: '关闭' });
    expect(closeBtn.disabled).toBe(true);
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(dialog.parentElement!);
    expect(onClose).not.toHaveBeenCalled();

    // Reject selection -> error alert shown, sheet unlocks & can retry or close
    await act(async () => {
      selectDeferred.reject(new Error('模拟选择写入失败'));
      await Promise.resolve();
    });
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    expect(closeBtn.disabled).toBe(false);

    // Now test createWordbook busy protection
    const createDeferredObj = createDeferred<Wordbook>();
    const createSpy = vi
      .spyOn(wordbooksService, 'createWordbook')
      .mockImplementationOnce(() => createDeferredObj.promise);

    await user.type(within(dialog).getByLabelText('新建单词本'), '新建保护本');
    await user.click(within(dialog).getByRole('button', { name: '创建' }));
    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1));

    expect(closeBtn.disabled).toBe(true);
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(dialog.parentElement!);
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => {
      createDeferredObj.reject(new Error('模拟创建失败'));
      await Promise.resolve();
    });
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    expect(within(dialog).getByRole('alert').textContent).toBe('操作失败，请稍后重试');
    expect(closeBtn.disabled).toBe(false);

    // After error, user can close normally
    await user.click(closeBtn);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(book1.id).toBeTruthy();
  });

  it('P3-3 0本状态下跨标签页并发建本后，当前页仍正确浏览刚创建的词本而不被并发词本替代', async () => {
    const user = userEvent.setup();
    renderApp('/books');
    expect(await screen.findByText('还没有单词本')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '新建单词本' }));
    const dialog = await screen.findByRole('dialog', { name: '新建单词本' });
    await user.type(within(dialog).getByLabelText('单词本名称'), '本页新建词本');

    // Another tab creates the first wordbook concurrently (becomes activeWordbookId) BEFORE this tab submits
    const concurrentBook = await wordbooksService.createWordbook('他页并发词本');
    expect((await getSettings()).activeWordbookId).toBe(concurrentBook.id);

    await user.click(within(dialog).getByRole('button', { name: '创建单词本' }));

    // Current tab must browse the newly created book (not the concurrent active book) while keeping active intact
    expect(await screen.findByRole('button', { name: '切换浏览单词本：本页新建词本' })).toBeTruthy();
    expect(await screen.findByText('仅浏览 · 本页新建词本')).toBeTruthy();
    expect(screen.getByText('当前学习本：他页并发词本')).toBeTruthy();
    expect((await getSettings()).activeWordbookId).toBe(concurrentBook.id);
  });

  it('P3-4 创建事务在途期间切换浏览对象后，迟到创建结果关闭弹窗并提示但不再将用户拉回新词本', async () => {
    const user = userEvent.setup();
    const book1 = await wordbooksService.createWordbook('原词本1');
    const book2 = await wordbooksService.createWordbook('已切换词本2');

    const router = createMemoryRouter([{ path: '*', element: <App /> }], {
      initialEntries: ['/books'],
    });
    render(<RouterProvider router={router} />);
    expect(await screen.findByRole('button', { name: '切换浏览单词本：原词本1' })).toBeTruthy();

    const origCreate = wordbooksService.createWordbook;
    const createDeferredObj = createDeferred<Wordbook>();
    let intercepted = false;
    const createSpy = vi
      .spyOn(wordbooksService, 'createWordbook')
      .mockImplementation((name, gen) => {
        if (!intercepted) {
          intercepted = true;
          return createDeferredObj.promise;
        }
        return origCreate(name, gen);
      });

    await user.click(screen.getByRole('button', { name: '新建单词本' }));
    const dialog = await screen.findByRole('dialog', { name: '新建单词本' });
    await user.type(within(dialog).getByLabelText('单词本名称'), '迟到新词本3');
    await user.click(within(dialog).getByRole('button', { name: '创建单词本' }));
    await waitFor(() => expect(intercepted).toBe(true));

    // While creation is in flight, user navigates to ?book=<book2.id> (e.g. browser back/forward)
    await act(async () => {
      await router.navigate(`/books?book=${encodeURIComponent(book2.id)}`);
    });
    expect(await screen.findByRole('button', { name: '切换浏览单词本：已切换词本2' })).toBeTruthy();

    // Now resolve the real createWordbook in DB
    createSpy.mockRestore();
    const actuallyCreated = await origCreate('迟到新词本3');
    await act(async () => {
      createDeferredObj.resolve(actuallyCreated);
      await Promise.resolve();
    });

    // Dialog closes and toast appears, but user stays on book2 (NOT yanked to book3)
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '新建单词本' })).toBeNull();
    });
    expect(await screen.findByText('已创建「迟到新词本3」')).toBeTruthy();
    expect(screen.getByRole('button', { name: '切换浏览单词本：已切换词本2' })).toBeTruthy();
    expect(router.state.location.search).toBe(`?book=${encodeURIComponent(book2.id)}`);
    expect(book1.id).toBeTruthy();
  });
});
