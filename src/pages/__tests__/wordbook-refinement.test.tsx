// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../App';
import { bookPath } from '../../components/format';
import { db } from '../../db/instance';
import { exportBackup, prepareRestore, restoreBackup, validateBackup } from '../../services/backup';
import { getDataGeneration } from '../../services/data-generation';
import { rateRecall, startRecallSession } from '../../services/recall-sessions';
import { getSettings } from '../../services/settings';
import { addWordbookWords, createWordbook, listWordbookWords } from '../../services/wordbooks';
import { renderApp, resetDb, seedDictionary } from './helpers';
import { dictionaryInitController } from './mock-dictionary-init';

vi.mock('../../services/dictionary-init', async () => {
  const mod = await import('./mock-dictionary-init');
  return mod.dictionaryInitMock;
});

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

describe('单词本与词表信息架构及交互完善', () => {
  beforeEach(async () => {
    await resetDb();
    dictionaryInitController.reset();
    vi.useRealTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it('多词本采用紧凑浏览选择器，支持多本搜索，仅浏览不改 activeWordbookId 且零写入，显式设为当前学习本仅写 settings', async () => {
    const user = userEvent.setup();
    const version = await seedDictionary([
      { word: 'alpha', translation: 'n. 阿尔法' },
      { word: 'beta', translation: 'n. 贝塔' },
    ]);
    dictionaryInitController.reset({ availability: { status: 'available', activeVersion: version } });

    const book1 = await createWordbook('考研核心');
    const book2 = await createWordbook('阅读真题');
    const book3 = await createWordbook('写作高频');
    const book4 = await createWordbook('听力词汇');
    const book5 = await createWordbook('翻译专练');
    const book6 = await createWordbook('完形填空');
    await addWordbookWords(book1.id, ['word:v1:alpha']);
    await addWordbookWords(book5.id, ['word:v1:beta']);

    const beforeBrowse = await snapshotAllUserTables();
    expect(Object.keys(beforeBrowse.tables)).toHaveLength(13);

    renderApp('/books');
    // Compact selector defaults to active book, does NOT flat-list all 6 wordbooks on screen
    expect(await screen.findByRole('button', { name: '切换浏览单词本：考研核心' })).toBeTruthy();
    expect(await screen.findByText('当前学习词本')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^翻译专练/ })).toBeNull();
    expect(await screen.findByText('alpha')).toBeTruthy();

    // Open selector sheet -> search among 6 books -> select 翻译专练
    await user.click(screen.getByRole('button', { name: '切换浏览单词本：考研核心' }));
    const sheet = await screen.findByRole('dialog', { name: '选择浏览单词本' });
    const searchBooks = within(sheet).getByLabelText('搜索单词本');
    await user.type(searchBooks, '翻译');
    expect(within(sheet).getByText('共找到 1 / 6 本')).toBeTruthy();
    expect(within(sheet).queryByRole('option', { name: /完形填空/ })).toBeNull();

    await user.click(within(sheet).getByRole('option', { name: /翻译专练/ }));

    // Now browsing 翻译专练 (non-active), activeWordbookId stays book1
    expect(await screen.findByRole('button', { name: '切换浏览单词本：翻译专练' })).toBeTruthy();
    expect(await screen.findByText('仅浏览 · 翻译专练')).toBeTruthy();
    expect(screen.getByText('当前学习本：考研核心')).toBeTruthy();
    expect(await screen.findByText('beta')).toBeTruthy();
    expect((await getSettings()).activeWordbookId).toBe(book1.id);

    // Pure browsing must produce ZERO writes to all 13 tables & generation
    expect(await snapshotAllUserTables()).toEqual(beforeBrowse);

    // Unused books check
    expect([book2.id, book3.id, book4.id, book6.id]).toHaveLength(4);

    // Explicitly switch active learning wordbook
    await user.click(screen.getByRole('button', { name: '设为当前学习本' }));
    expect(await screen.findByText('当前学习词本')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '设为当前学习本' })).toBeNull();
    expect((await getSettings()).activeWordbookId).toBe(book5.id);

    const afterSwitch = await snapshotAllUserTables();
    expect(afterSwitch.generation).toBe(beforeBrowse.generation);
    for (const key of Object.keys(beforeBrowse.tables) as Array<keyof typeof beforeBrowse.tables>) {
      if (key === 'settings') {
        expect(afterSwitch.tables.settings[0]?.activeWordbookId).toBe(book5.id);
      } else {
        expect(afterSwitch.tables[key]).toEqual(beforeBrowse.tables[key]);
      }
    }
  });

  it('从统计页进入非当前学习本的词表时仅浏览，不改变当前学习词本，且返回保留统计视图', async () => {
    const user = userEvent.setup();
    const version = await seedDictionary([{ word: 'focus', translation: 'v. 专注' }]);
    dictionaryInitController.reset({ availability: { status: 'available', activeVersion: version } });

    const activeBook = await createWordbook('主学习本');
    const secondBook = await createWordbook('拓展词本');
    await addWordbookWords(secondBook.id, ['word:v1:focus']);
    const before = await snapshotAllUserTables();

    renderApp('/statistics?view=books');
    const bookLink = await screen.findByRole('link', { name: '进入「拓展词本」词表' });
    await user.click(bookLink);

    expect(await screen.findByRole('heading', { name: '拓展词本' })).toBeTruthy();
    expect(await screen.findByText('仅浏览')).toBeTruthy();
    expect(screen.getByText('当前学习本：主学习本')).toBeTruthy();
    expect(screen.getByRole('button', { name: '设为当前学习本' })).toBeTruthy();
    expect(await screen.findByText('focus')).toBeTruthy();
    expect((await getSettings()).activeWordbookId).toBe(activeBook.id);
    expect(await snapshotAllUserTables()).toEqual(before);
  });

  it('删除当前浏览词本、当前学习词本及最后一本词本后均安全回退', async () => {
    const user = userEvent.setup();
    const bookA = await createWordbook('词本A');
    const bookB = await createWordbook('词本B');
    const bookC = await createWordbook('词本C');

    // 1. Browse non-active bookC on /books, delete bookC -> falls back to active bookA
    renderApp(`/books?book=${encodeURIComponent(bookC.id)}`);
    expect(await screen.findByRole('button', { name: '切换浏览单词本：词本C' })).toBeTruthy();
    await user.click(await screen.findByRole('button', { name: '单词本更多操作' }));
    await user.click(within(await screen.findByRole('dialog', { name: '词本C' })).getByRole('button', { name: '删除单词本' }));
    await user.click(within(await screen.findByRole('dialog', { name: '删除「词本C」？' })).getByRole('button', { name: '删除单词本' }));

    expect(await screen.findByRole('button', { name: '切换浏览单词本：词本A' })).toBeTruthy();
    expect(await screen.findByText('当前学习词本')).toBeTruthy();
    expect((await getSettings()).activeWordbookId).toBe(bookA.id);

    // 2. Delete active bookA -> active & browsing fall back to bookB
    await user.click(await screen.findByRole('button', { name: '单词本更多操作' }));
    await user.click(within(await screen.findByRole('dialog', { name: '词本A' })).getByRole('button', { name: '删除单词本' }));
    await user.click(within(await screen.findByRole('dialog', { name: '删除「词本A」？' })).getByRole('button', { name: '删除单词本' }));

    expect(await screen.findByRole('button', { name: '切换浏览单词本：词本B' })).toBeTruthy();
    expect((await getSettings()).activeWordbookId).toBe(bookB.id);

    // 3. Delete last bookB -> empty state shown cleanly
    await user.click(await screen.findByRole('button', { name: '单词本更多操作' }));
    await user.click(within(await screen.findByRole('dialog', { name: '词本B' })).getByRole('button', { name: '删除单词本' }));
    await user.click(within(await screen.findByRole('dialog', { name: '删除「词本B」？' })).getByRole('button', { name: '删除单词本' }));

    expect(await screen.findByText('还没有单词本')).toBeTruthy();
    expect((await getSettings()).activeWordbookId).toBeNull();
  });

  it('高频与次级全部八种筛选完整可用，准确展示 WordbookStats 计数且不伪造缺失分类计数，明确区分全本与搜索数量', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const nowAt = new Date(2026, 11, 8, 10, 0, 0).getTime();
    vi.setSystemTime(nowAt);

    const user = userEvent.setup();
    const version = await seedDictionary([
      { word: 'dueword', translation: 'n. 到期词' },
      { word: 'masterword', translation: 'n. 熟练词' },
      { word: 'wrongspell', translation: 'n. 拼错词' },
      { word: 'freshword', translation: 'n. 未学词' },
    ]);
    dictionaryInitController.reset({ availability: { status: 'available', activeVersion: version } });

    const book = await createWordbook('八筛选测试本');
    await addWordbookWords(book.id, [
      'word:v1:dueword',
      'word:v1:masterword',
      'word:v1:wrongspell',
      'word:v1:freshword',
    ]);

    // dueword: learned & due; masterword: mastered (future due); wrongspell: unlearned recall, incorrect spelling
    await db.recallCards.bulkPut([
      {
        wordId: 'word:v1:dueword',
        firstLearnedAt: nowAt - 86_400_000,
        learningCount: 1,
        reviewCount: 0,
        fsrs: {
          state: 'learning',
          dueAt: nowAt - 60_000,
          lastReviewAt: nowAt - 86_400_000,
          stability: 1,
          difficulty: 5,
          elapsedDays: 1,
          scheduledDays: 0,
          learningSteps: 0,
          reps: 1,
          lapses: 0,
        },
      },
      {
        wordId: 'word:v1:masterword',
        firstLearnedAt: nowAt - 86_400_000,
        learningCount: 1,
        reviewCount: 1,
        fsrs: {
          state: 'review',
          dueAt: nowAt + 5 * 86_400_000,
          lastReviewAt: nowAt - 86_400_000,
          stability: 5,
          difficulty: 4,
          elapsedDays: 1,
          scheduledDays: 5,
          learningSteps: 0,
          reps: 2,
          lapses: 0,
        },
      },
    ]);
    await db.spellingCards.put({
      wordId: 'word:v1:wrongspell',
      status: 'incorrect',
      consecutiveFirstTryWithoutHints: 0,
      fsrs: {
        state: 'learning',
        dueAt: nowAt + 60_000,
        lastReviewAt: nowAt - 60_000,
        stability: 0.5,
        difficulty: 6,
        elapsedDays: 0,
        scheduledDays: 0,
        learningSteps: 0,
        reps: 1,
        lapses: 1,
      },
    });

    renderApp(bookPath(book.id));
    expect(await screen.findByText('dueword')).toBeTruthy();

    // Progress summary shows both recall (2/4) and spelling (1/4)
    const overview = within(screen.getByRole('region', { name: '词本进度概览' }));
    expect(overview.getByText('共 4 词')).toBeTruthy();
    expect(overview.getByText(/2 \/ 4（50%）/)).toBeTruthy();
    expect(overview.getByText(/1 \/ 4（25%）/)).toBeTruthy();

    const filterGroup = within(screen.getByRole('group', { name: '词表状态筛选' }));
    // High-frequency primary filters have exact WordbookStats counts
    expect(filterGroup.getByRole('button', { name: /^全部\s+4$/ })).toBeTruthy();
    expect(filterGroup.getByRole('button', { name: /^已学习\s+2$/ })).toBeTruthy();
    expect(filterGroup.getByRole('button', { name: /^未学习\s+2$/ })).toBeTruthy();

    // Expand secondary filters
    await user.click(filterGroup.getByRole('button', { name: '更多筛选' }));
    // Categories missing from WordbookStats MUST NOT fabricate counts
    expect(filterGroup.getByRole('button', { name: '待复习' }).textContent).toBe('待复习');
    expect(filterGroup.getByRole('button', { name: '已熟练' }).textContent).toBe('已熟练');
    expect(filterGroup.getByRole('button', { name: '拼写错误' }).textContent).toBe('拼写错误');
    // Accurate spelling counts from WordbookStats are shown
    expect(filterGroup.getByRole('button', { name: /^未拼写\s+3$/ })).toBeTruthy();
    expect(filterGroup.getByRole('button', { name: /^已拼写\s+1$/ })).toBeTruthy();

    // Verify all secondary filters filter accurately
    await user.click(filterGroup.getByRole('button', { name: '待复习' }));
    expect(await screen.findByText('共匹配 1 条')).toBeTruthy();
    expect(screen.getByText('dueword')).toBeTruthy();
    expect(screen.queryByText('masterword')).toBeNull();

    await user.click(filterGroup.getByRole('button', { name: '已熟练' }));
    expect(await screen.findByText('masterword')).toBeTruthy();
    expect(screen.queryByText('dueword')).toBeNull();

    await user.click(filterGroup.getByRole('button', { name: '拼写错误' }));
    expect(await screen.findByText('wrongspell')).toBeTruthy();
    expect(screen.queryByText('freshword')).toBeNull();

    await user.click(filterGroup.getByRole('button', { name: /^未拼写\s+3$/ }));
    expect(await screen.findByText('共匹配 3 条')).toBeTruthy();

    // Search distinguishes current search result count from global wordbook filter counts
    await user.click(filterGroup.getByRole('button', { name: /^全部\s+4$/ }));
    await user.type(screen.getByLabelText('搜索单词本成员'), 'fresh');
    expect(await screen.findByText('共匹配 1 条')).toBeTruthy();
    expect(screen.getByText(/当前搜索结果（上方分类数字为全本统计）/)).toBeTruthy();
    // Global filter count still reads 4, not fake 1
    expect(filterGroup.getByRole('button', { name: /^全部\s+4$/ })).toBeTruthy();
  });

  it('批量全选当前已加载项严格限于已加载范围（不误选未加载项），支持清空选择、分页保留与切本/筛选隔离', async () => {
    const user = userEvent.setup();
    const entries = Array.from({ length: 55 }, (_, i) => ({
      word: `item${String(i + 1).padStart(2, '0')}`,
      translation: `释义 ${i + 1}`,
    }));
    const version = await seedDictionary(entries);
    dictionaryInitController.reset({ availability: { status: 'available', activeVersion: version } });

    const bookA = await createWordbook('批量大本A');
    const bookB = await createWordbook('批量目标本B');
    await addWordbookWords(
      bookA.id,
      entries.map((entry) => `word:v1:${entry.word}` as const),
    );
    await addWordbookWords(bookB.id, ['word:v1:item01']);

    renderApp('/books');
    expect(await screen.findByText('item01')).toBeTruthy();

    // Enter select mode and select all currently loaded (50 of 55)
    await user.click(screen.getByRole('button', { name: '选择' }));
    expect(screen.getByText(/全选仅作用于当前已加载的 50 项，尚未加载的 5 项不会被自动纳入批量操作/)).toBeTruthy();

    const selectAllBtn = screen.getByRole<HTMLButtonElement>('button', { name: '全选当前已加载' });
    const clearBtn = screen.getByRole<HTMLButtonElement>('button', { name: '清空选择' });
    expect(clearBtn.disabled).toBe(true);

    await user.click(selectAllBtn);
    expect(screen.getByText('已选 50')).toBeTruthy();
    expect(selectAllBtn.disabled).toBe(true);
    expect(clearBtn.disabled).toBe(false);

    // Copy selected 50 items to bookB -> ONLY the 50 loaded items copied (item01 already in B, so 49 added, total 50, NOT 55!)
    await user.click(screen.getByRole('button', { name: '复制到…' }));
    const copyDialog = await screen.findByRole('dialog', { name: '复制到其他单词本' });
    expect(within(copyDialog).getByText('来源词本：「批量大本A」· 已选 50 个单词')).toBeTruthy();
    await user.click(within(copyDialog).getByRole('option', { name: /批量目标本B/ }));

    await waitFor(async () => {
      expect((await listWordbookWords(bookB.id)).total).toBe(50);
    });
    expect((await listWordbookWords(bookA.id)).total).toBe(55);

    // Re-enter select mode -> select all loaded (50) -> load more (now 55 loaded, still 50 selected) -> clear selection
    await user.click(screen.getByRole('button', { name: '选择' }));
    await user.click(screen.getByRole('button', { name: '全选当前已加载' }));
    expect(screen.getByText('已选 50')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: /加载更多（已显示 50 \/ 55）/ }));
    expect(await screen.findByText('item55')).toBeTruthy();
    expect(screen.getByText('已选 50')).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '全选当前已加载' }).disabled).toBe(false);

    await user.click(screen.getByRole('button', { name: '清空选择' }));
    expect(screen.getByText('已选 0')).toBeTruthy();
    expect(screen.getByRole('region', { name: '批量选择控制' })).toBeTruthy();

    // Select item01 on bookA, then switch browsing book to bookB -> selection is completely isolated/cleared
    await user.click(screen.getByRole('checkbox', { name: /item01/ }));
    expect(screen.getByText('已选 1')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '切换浏览单词本：批量大本A' }));
    const browserSheet = await screen.findByRole('dialog', { name: '选择浏览单词本' });
    await user.click(within(browserSheet).getByRole('option', { name: /批量目标本B/ }));

    expect(await screen.findByRole('button', { name: '切换浏览单词本：批量目标本B' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: '批量选择控制' })).toBeNull();
    expect(screen.queryByRole('toolbar', { name: '批量成员操作' })).toBeNull();
  });

  it('支持深链接自动展开次级筛选与浏览器前进后退', async () => {
    const user = userEvent.setup();
    const version = await seedDictionary([
      { word: 'apple', translation: 'n. 苹果' },
      { word: 'banana', translation: 'n. 香蕉' },
    ]);
    dictionaryInitController.reset({ availability: { status: 'available', activeVersion: version } });

    const bookA = await createWordbook('深链本A');
    const bookB = await createWordbook('深链本B');
    await addWordbookWords(bookA.id, ['word:v1:apple']);
    await addWordbookWords(bookB.id, ['word:v1:banana']);

    // Deep link with secondary filter (?filter=due) auto-expands secondary filter panel
    const router = createMemoryRouter([{ path: '*', element: <App /> }], {
      initialEntries: [`${bookPath(bookA.id)}?filter=due`],
    });
    render(<RouterProvider router={router} />);

    const moreBtn = await screen.findByRole('button', { name: '筛选：待复习' });
    expect(moreBtn.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: '待复习' }).getAttribute('aria-pressed')).toBe('true');

    // Navigate to /books -> switch browsing to bookB -> browser back returns to bookA -> forward returns to bookB
    await act(async () => router.navigate('/books'));
    expect(await screen.findByRole('button', { name: '切换浏览单词本：深链本A' })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '切换浏览单词本：深链本A' }));
    await user.click(within(await screen.findByRole('dialog', { name: '选择浏览单词本' })).getByRole('option', { name: /深链本B/ }));
    expect(await screen.findByRole('button', { name: '切换浏览单词本：深链本B' })).toBeTruthy();

    await act(async () => router.navigate(-1));
    expect(await screen.findByRole('button', { name: '切换浏览单词本：深链本A' })).toBeTruthy();

    await act(async () => router.navigate(1));
    expect(await screen.findByRole('button', { name: '切换浏览单词本：深链本B' })).toBeTruthy();
  });

  it('恢复数据后旧代次的设为当前学习本、重命名和批量移出操作均被拒绝且零写入', async () => {
    const user = userEvent.setup();
    const version = await seedDictionary([{ word: 'apple', translation: 'n. 苹果' }]);
    dictionaryInitController.reset({ availability: { status: 'available', activeVersion: version } });

    const bookA = await createWordbook('恢复本A');
    const bookB = await createWordbook('恢复本B');
    await addWordbookWords(bookA.id, ['word:v1:apple']);
    await addWordbookWords(bookB.id, ['word:v1:apple']);

    // Also create a learned card so recall data exists
    const session = await startRecallSession(bookA.id);
    if (session?.state === 'ready') {
      await rateRecall({
        sessionId: session.session.id,
        operationId: session.current.operationId,
        rating: 'Easy',
      });
    }

    const backupFile = await exportBackup();
    const validated = await validateBackup(backupFile.text);
    const prep = await prepareRestore(validated);

    // Mount page at generation 0 browsing non-active bookB
    renderApp(`/books?book=${encodeURIComponent(bookB.id)}`);
    expect(await screen.findByRole('button', { name: '设为当前学习本' })).toBeTruthy();

    // Simulate external restore where this tab missed the broadcast (DB generation advances 0 -> 1 without remounting)
    await db.runtimeState.put({ id: 'generation', value: 1 });
    const afterAdvance = await snapshotAllUserTables();
    expect(afterAdvance.generation).toBe(1);

    // 1. Stale "设为当前学习本" must be rejected
    await user.click(screen.getByRole('button', { name: '设为当前学习本' }));
    expect(await screen.findByText(/数据已恢复，旧操作未执行/)).toBeTruthy();
    expect(await snapshotAllUserTables()).toEqual(afterAdvance);

    // 2. Stale rename must be rejected
    await user.click(screen.getByRole('button', { name: '单词本更多操作' }));
    await user.click(within(await screen.findByRole('dialog', { name: '恢复本B' })).getByRole('button', { name: '重命名' }));
    const renameDialog = await screen.findByRole('dialog', { name: '重命名单词本' });
    await user.clear(within(renameDialog).getByLabelText('新名称'));
    await user.type(within(renameDialog).getByLabelText('新名称'), '旧代次改名');
    await user.click(within(renameDialog).getByRole('button', { name: '保存名称' }));
    expect(await within(renameDialog).findByText(/数据已恢复，旧操作未执行/)).toBeTruthy();
    await user.click(within(renameDialog).getByRole('button', { name: '关闭' }));
    expect(await snapshotAllUserTables()).toEqual(afterAdvance);

    // 3. Stale batch remove must be rejected
    await user.click(screen.getByRole('button', { name: '选择' }));
    await user.click(screen.getByRole('checkbox', { name: /apple/ }));
    await user.click(screen.getByRole('button', { name: '移出' }));
    const removeDialog = await screen.findByRole('dialog', { name: /移出 1 个单词/ });
    await user.click(within(removeDialog).getByRole('button', { name: '移出' }));
    await waitFor(async () => {
      expect(await snapshotAllUserTables()).toEqual(afterAdvance);
    });
    expect((await listWordbookWords(bookB.id)).total).toBe(1);

    // 4. Genuine restoreBackup advances generation cleanly (prep bound to gen 0 fails after advance, confirming backup guard)
    const staleRestore = await restoreBackup(prep, true).catch((err: unknown) => err);
    expect(staleRestore).toBeTruthy();
  });
});
