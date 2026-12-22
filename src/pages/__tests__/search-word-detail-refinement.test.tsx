// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../App';
import { wordPath } from '../../components/format';
import { db } from '../../db/instance';
import * as clock from '../../lib/clock';
import { createBackupService } from '../../services/backup';
import { getDataGeneration } from '../../services/data-generation';
import * as dictionaryService from '../../services/dictionary';
import { saveCustomWord, saveWordNote } from '../../services/dictionary';
import { startRecallSession } from '../../services/recall-sessions';
import * as historyService from '../../services/word-learning-history';
import * as wordbooksService from '../../services/wordbooks';
import {
  addWordbookWords,
  createWordbook,
  deleteWordbook,
  getActiveWordbook,
  listWordbookWords,
  setActiveWordbook,
} from '../../services/wordbooks';
import type { FsrsCardState, RecallReview, SpellingCard, SpellingReview, WordId } from '../../types';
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

function makeFsrs(overrides: Partial<FsrsCardState> = {}): FsrsCardState {
  return {
    state: 'review',
    dueAt: new Date('2026-12-25T10:00:00').getTime(),
    lastReviewAt: new Date('2026-12-19T09:00:00').getTime(),
    stability: 4.56,
    difficulty: 5.12,
    elapsedDays: 2,
    scheduledDays: 6,
    learningSteps: 0,
    reps: 3,
    lapses: 1,
    ...overrides,
  };
}

function makeSpellingReview(
  wordId: WordId,
  index: number,
  rating: SpellingReview['rating'] = 'Good',
): SpellingReview {
  return {
    id: `spelling-rev:${wordId}:${index}`,
    wordId,
    sessionId: 'spelling-session-1',
    studyDate: '2026-12-19',
    reviewedAt: new Date('2026-12-19T08:00:00').getTime() + index * 60_000,
    rating,
    submission: {
      position: index,
      answer: 'test',
      hintsUsed: rating === 'Hard' ? ['first-letter'] : [],
      source: 'daily',
      activeDurationMs: 2000,
    },
  };
}

function makeRecallReview(
  wordId: WordId,
  index: number,
  rating: RecallReview['rating'] = 'Good',
): RecallReview {
  return {
    id: `recall-rev:${wordId}:${index}`,
    wordId,
    sessionId: 'recall-session-1',
    studyDate: '2026-12-19',
    reviewedAt: new Date('2026-12-19T08:00:00').getTime() + index * 60_000,
    task: index === 0 ? 'new' : 'review',
    rating,
  };
}

describe('阶段五第五批：查词、词条详情、自定义词条与笔记体验完善回归测试', () => {
  beforeEach(async () => {
    vi.spyOn(clock, 'now').mockReturnValue(new Date('2026-12-19T12:00:00'));
    await resetDb();
    dictionaryInitController.reset();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('1. 查词异步安全：清空不复活旧结果、模糊失败不阻断精确与前缀且支持局部重试、主查询失败可重试', async () => {
    const user = userEvent.setup();
    const version = await seedDictionary([
      { word: 'dictionary', phonetic: "'dikʃənəri", translation: 'n. 词典' },
      { word: 'dictate', phonetic: "dik'teit", translation: 'v. 口述；听写' },
      { word: 'diction', phonetic: "'dikʃən", translation: 'n. 措辞' },
    ]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    // 1) Fuzzy fails once while exact & prefix succeed -> exact & prefix remain visible, fuzzy retries locally
    const realFuzzy = dictionaryService.searchWordsFuzzy;
    let fuzzyCalls = 0;
    const fuzzySpy = vi.spyOn(dictionaryService, 'searchWordsFuzzy').mockImplementation(
      async (word, options) => {
        fuzzyCalls += 1;
        if (fuzzyCalls === 1) {
          throw new Error('fuzzy-temp-error');
        }
        return realFuzzy(word, options);
      },
    );

    renderApp('/search');
    const input = await screen.findByLabelText('查词输入框');
    await user.type(input, 'dictate');

    const exactSection = await screen.findByRole('region', { name: '完全匹配' });
    expect(within(exactSection).getByText('dictate')).toBeTruthy();

    const fuzzySection = await screen.findByRole('region', { name: '拼写相近' });
    expect(await within(fuzzySection).findByRole('button', { name: '重试' })).toBeTruthy();
    // Exact result is still unaffected
    expect(within(exactSection).getByText('dictate')).toBeTruthy();

    await user.click(within(fuzzySection).getByRole('button', { name: '重试' }));
    await vi.waitFor(() => expect(fuzzyCalls).toBe(2));
    expect(within(fuzzySection).queryByRole('button', { name: '重试' })).toBeNull();
    fuzzySpy.mockRestore();

    // 2) Clear input while slow prefix request is in flight -> late response must NOT resurrect old results
    let resolveSlowPrefix!: (hits: dictionaryService.WordSearchHit[]) => void;
    const prefixSpy = vi.spyOn(dictionaryService, 'searchWordsByPrefix').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSlowPrefix = resolve;
        }),
    );

    await user.click(screen.getByRole('button', { name: '清除搜索' }));
    await user.type(input, 'dic');
    await vi.waitFor(() => expect(resolveSlowPrefix).toBeTypeOf('function'));

    // Clear input before slow prefix settles
    await user.click(screen.getByRole('button', { name: '清除搜索' }));
    expect(await screen.findByText(/输入英文单词进行精确/)).toBeTruthy();

    await act(async () => {
      resolveSlowPrefix([
        {
          wordId: 'word:v1:dictate',
          word: 'dictate',
          phonetic: '',
          translation: '迟到旧前缀结果',
          isCustom: false,
        },
      ]);
    });
    expect(screen.queryByText('迟到旧前缀结果')).toBeNull();
    expect(screen.getByText(/输入英文单词进行精确/)).toBeTruthy();
    prefixSpy.mockRestore();

    // 3) Primary lookup error displays retry button and recovers on retry
    const realLookup = dictionaryService.lookupWord;
    let lookupCalls = 0;
    const lookupSpy = vi.spyOn(dictionaryService, 'lookupWord').mockImplementation(async (w) => {
      lookupCalls += 1;
      if (lookupCalls === 1) {
        throw new Error('lookup-transient-error');
      }
      return realLookup(w);
    });

    await user.type(input, 'diction');
    const retryBtn = await screen.findByRole('button', { name: '重试' });
    await user.click(retryBtn);
    const recoveredExact = await screen.findByRole('region', { name: '完全匹配' });
    expect(within(recoveredExact).getByText('diction')).toBeTruthy();
    lookupSpy.mockRestore();
  });

  it('2. 查词上下文保留（URL 深链接、返回恢复关键词与滚动位置）与纯浏览零写入', async () => {
    const user = userEvent.setup();
    const version = await seedDictionary([
      { word: 'abandon', phonetic: "ə'bændən", translation: 'vt. 放弃' },
      { word: 'abandoned', phonetic: "ə'bændənd", translation: 'adj. 被抛弃的' },
      { word: 'ability', phonetic: "ə'bɪləti", translation: 'n. 能力' },
    ]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    const before = await snapshotAllUserTables();
    const scrollToSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    Object.defineProperty(window, 'scrollY', { value: 240, configurable: true });

    const router = createMemoryRouter([{ path: '*', element: <App /> }], {
      initialEntries: ['/search?q=ab'],
    });
    render(<RouterProvider router={router} />);

    // Deep link ?q=ab immediately populates input and loads results
    const input = (await screen.findByLabelText('查词输入框')) as HTMLInputElement;
    expect(input.value).toBe('ab');
    expect(await screen.findByText('abandon')).toBeTruthy();
    expect(screen.getByText('ability')).toBeTruthy();

    // Open detail from search results
    await user.click(screen.getByText('abandon'));
    expect(await screen.findByRole('heading', { level: 1, name: 'abandon' })).toBeTruthy();

    // Return via Back button -> restores query & scrollY
    await user.click(screen.getByRole('button', { name: '返回' }));
    const restoredInput = (await screen.findByLabelText('查词输入框')) as HTMLInputElement;
    expect(restoredInput.value).toBe('ab');
    expect(await screen.findByText('abandon')).toBeTruthy();

    await vi.waitFor(() => {
      expect(scrollToSpy).toHaveBeenCalledWith(0, 240);
    });

    // Zero writes across all 13 user tables and persisted generation
    expect(await snapshotAllUserTables()).toEqual(before);
  });

  it('3. 查词快捷加入：区分成功、已存在、他页切本拒绝误写、无词本克制入口与词典不可用仍查自定义词', async () => {
    const user = userEvent.setup();
    await saveCustomWord({ word: 'localcustom', translation: '自定义本地词条' });
    dictionaryInitController.reset({
      availability: { status: 'unavailable', activeVersion: null },
    });

    // 1) No wordbooks yet -> custom word still searchable, compact link to /books, no auto-created book
    const view1 = renderApp('/search?q=localcustom');
    expect(await screen.findByText('离线词典尚未就绪，目前只能搜索自定义词条。')).toBeTruthy();
    expect(await screen.findByText('localcustom')).toBeTruthy();
    expect(screen.getByRole('button', { name: '前往单词本' })).toBeTruthy();
    expect((await wordbooksService.listWordbooks()).length).toBe(0);
    view1.unmount();

    // 2) Create two wordbooks: active is Book A
    const bookA = await createWordbook('词本甲');
    const bookB = await createWordbook('词本乙');
    expect((await getActiveWordbook())?.id).toBe(bookA.id);

    renderApp('/search?q=localcustom');
    const addBtn = await screen.findByRole('button', { name: '将 localcustom 加入「词本甲」' });

    // First click -> added
    await user.click(addBtn);
    expect(await screen.findByText('已加入「词本甲」')).toBeTruthy();
    expect((await listWordbookWords(bookA.id)).total).toBe(1);

    // Second click -> duplicate
    await user.click(addBtn);
    expect(await screen.findByText('已在「词本甲」中')).toBeTruthy();

    // Peer switches active book to Book B before user clicks stale Book A quick-add button
    await setActiveWordbook(bookB.id);
    await user.click(addBtn);
    expect(
      await screen.findByText(/当前单词本已切换为「词本乙」，本次未写入「词本甲」/),
    ).toBeTruthy();
    // Neither Book B got silently written nor extra wordbook created
    expect((await listWordbookWords(bookB.id)).total).toBe(0);
    expect((await wordbooksService.listWordbooks()).length).toBe(2);
  });

  it('4. 词条详情补齐拼写卡片全状态：从未拼写、拼错、未熟练进度与可折叠 FSRS、已熟练、已到期、无效排程、缺卡有历史', async () => {
    const user = userEvent.setup();
    const version = await seedDictionary([
      { word: 'unpracticedword', translation: '未拼写测试' },
      { word: 'incorrectword', translation: '拼错测试' },
      { word: 'progressword', translation: '进度测试' },
      { word: 'masteredword', translation: '熟练测试' },
      { word: 'dueword', translation: '到期测试' },
      { word: 'invaliddueword', translation: '无效排程测试' },
      { word: 'orphanword', translation: '缺卡有历史测试' },
    ]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    const futureDue = new Date('2026-12-26T10:00:00').getTime();
    const pastDue = new Date('2026-12-19T11:00:00').getTime();

    const cards: SpellingCard[] = [
      {
        wordId: 'word:v1:incorrectword',
        status: 'incorrect',
        consecutiveFirstTryWithoutHints: 0,
        fsrs: makeFsrs({ dueAt: futureDue, state: 'relearning', lapses: 2 }),
      },
      {
        wordId: 'word:v1:progressword',
        status: 'correct',
        consecutiveFirstTryWithoutHints: 1,
        fsrs: makeFsrs({ dueAt: futureDue, stability: 3.25, difficulty: 4.8, lapses: 0 }),
      },
      {
        wordId: 'word:v1:masteredword',
        status: 'mastered',
        consecutiveFirstTryWithoutHints: 4,
        fsrs: makeFsrs({ dueAt: futureDue }),
      },
      {
        wordId: 'word:v1:dueword',
        status: 'correct',
        consecutiveFirstTryWithoutHints: 2,
        fsrs: makeFsrs({ dueAt: pastDue }),
      },
      {
        wordId: 'word:v1:invaliddueword',
        status: 'correct',
        consecutiveFirstTryWithoutHints: 1,
        fsrs: makeFsrs({ dueAt: 0 }),
      },
    ];
    await db.spellingCards.bulkAdd(cards);
    await db.spellingReviews.bulkAdd([
      makeSpellingReview('word:v1:orphanword', 0, 'Again'),
      makeSpellingReview('word:v1:orphanword', 1, 'Good'),
    ]);

    // 1) Never practiced
    let view = renderApp(wordPath('word:v1:unpracticedword'));
    let spellPanel = within(await screen.findByRole('region', { name: '拼写学习状态' }));
    expect(spellPanel.getByText('未拼写')).toBeTruthy();
    expect(spellPanel.getByText(/尚未进行拼写练习/)).toBeTruthy();
    expect(spellPanel.queryByText('已到期')).toBeNull();
    view.unmount();

    // 2) Incorrect
    view = renderApp(wordPath('word:v1:incorrectword'));
    spellPanel = within(await screen.findByRole('region', { name: '拼写学习状态' }));
    expect(spellPanel.getByText('拼写错误')).toBeTruthy();
    expect(spellPanel.getByText('0 次')).toBeTruthy();
    expect(spellPanel.getByText('0 / 3')).toBeTruthy();
    expect(spellPanel.queryByText('已到期')).toBeNull();
    view.unmount();

    // 3) Correct 1/3 + collapsible spelling FSRS
    view = renderApp(wordPath('word:v1:progressword'));
    spellPanel = within(await screen.findByRole('region', { name: '拼写学习状态' }));
    expect(spellPanel.getByText('拼写正确')).toBeTruthy();
    expect(spellPanel.getByText('1 次')).toBeTruthy();
    expect(spellPanel.getByText('1 / 3')).toBeTruthy();
    expect(spellPanel.getByText(/再连续无提示拼对 2 次/)).toBeTruthy();
    expect(spellPanel.queryByText('3.25 天')).toBeNull();
    await user.click(spellPanel.getByRole('button', { name: '展开拼写 FSRS 参数' }));
    expect(spellPanel.getByText('3.25 天')).toBeTruthy();
    expect(spellPanel.getByText('4.80')).toBeTruthy();
    view.unmount();

    // 4) Mastered (streak 4 -> shows 4 次 and 3 / 3（已熟练）)
    view = renderApp(wordPath('word:v1:masteredword'));
    spellPanel = within(await screen.findByRole('region', { name: '拼写学习状态' }));
    expect(spellPanel.getByText('拼写熟练')).toBeTruthy();
    expect(spellPanel.getByText('4 次')).toBeTruthy();
    expect(spellPanel.getByText('3 / 3（已熟练）')).toBeTruthy();
    view.unmount();

    // 5) Due
    view = renderApp(wordPath('word:v1:dueword'));
    spellPanel = within(await screen.findByRole('region', { name: '拼写学习状态' }));
    expect(spellPanel.getByText('已到期')).toBeTruthy();
    expect(spellPanel.getByText('2 / 3')).toBeTruthy();
    view.unmount();

    // 6) Invalid dueAt -> shows 暂无有效排程 and NOT 已到期
    view = renderApp(wordPath('word:v1:invaliddueword'));
    spellPanel = within(await screen.findByRole('region', { name: '拼写学习状态' }));
    expect(spellPanel.getByText('暂无有效排程')).toBeTruthy();
    expect(spellPanel.queryByText('已到期')).toBeNull();
    view.unmount();

    // 7) Card missing but history exists
    view = renderApp(wordPath('word:v1:orphanword'));
    spellPanel = within(await screen.findByRole('region', { name: '拼写学习状态' }));
    expect(spellPanel.getByText(/当前无有效拼写卡片状态.*保留 2 条历史拼写记录/)).toBeTruthy();
    const spellHistory = within(screen.getByRole('region', { name: '历史拼写记录' }));
    expect(spellHistory.getAllByRole('listitem')).toHaveLength(2);
    view.unmount();
  });

  it('5. 词条详情学习历史分段切换与翻页失败局部重试（不影响另一侧与已加载数据）', async () => {
    const user = userEvent.setup();
    const saved = await saveCustomWord({ word: 'retryhistory', translation: '分页失败测试' });
    await db.spellingReviews.bulkAdd(
      Array.from({ length: 22 }, (_, i) => makeSpellingReview(saved.id, i, i === 0 ? 'Again' : 'Good')),
    );
    await db.recallReviews.bulkAdd(
      Array.from({ length: 3 }, (_, i) => makeRecallReview(saved.id, i, 'Good')),
    );

    const realGetHistory = historyService.getWordLearningHistory;
    let spellingPage2Attempts = 0;
    const historySpy = vi
      .spyOn(historyService, 'getWordLearningHistory')
      .mockImplementation(async (id, options) => {
        if (options?.spelling?.offset === 20) {
          spellingPage2Attempts += 1;
          if (spellingPage2Attempts === 1) {
            throw new Error('simulated-page-error');
          }
        }
        return realGetHistory(id, options);
      });

    renderApp(wordPath(saved.id));

    // Switch filter tabs: 拼写 -> only spelling shown; 背诵 -> only recall shown; 全部 -> both
    const filterGroup = await screen.findByRole('radiogroup', { name: '筛选学习记录类型' });
    await user.click(within(filterGroup).getByRole('radio', { name: /拼写 \(22\)/ }));
    expect(screen.queryByRole('region', { name: '历史背诵记录' })).toBeNull();
    const spellSection = within(screen.getByRole('region', { name: '历史拼写记录' }));
    expect(spellSection.getAllByRole('listitem')).toHaveLength(20);

    // Trigger page 2 failure -> preserves 20 loaded items and shows local retry button
    await user.click(spellSection.getByRole('button', { name: /加载更多拼写记录/ }));
    const localRetry = await spellSection.findByRole('button', { name: '重试加载' });
    expect(spellSection.getAllByRole('listitem')).toHaveLength(20);

    // Retry locally -> appends remaining 2 items
    await user.click(localRetry);
    await vi.waitFor(() => expect(spellSection.getAllByRole('listitem')).toHaveLength(22));
    expect(spellSection.queryByRole('button', { name: '重试加载' })).toBeNull();

    // Switch back to 全部 -> recall still intact with 3 items
    await user.click(within(filterGroup).getByRole('radio', { name: /全部 \(25\)/ }));
    expect(within(screen.getByRole('region', { name: '历史背诵记录' })).getAllByRole('listitem')).toHaveLength(3);

    historySpy.mockRestore();
  });

  it('6. 词条详情笔记无修改零写入、他页并发冲突保留草稿且不覆盖、取消恢复阅读态', async () => {
    const user = userEvent.setup();
    const saved = await saveCustomWord({ word: 'noteguard', translation: '笔记并发保护' });
    await saveWordNote(saved.id, { text: '初始笔记', examples: ['Initial example.'] });

    const beforeNoOp = await snapshotAllUserTables();
    renderApp(wordPath(saved.id));

    const noteRegion = within(await screen.findByRole('region', { name: '我的笔记' }));
    await user.click(noteRegion.getByRole('button', { name: '编辑' }));
    // Submit without changes -> zero writes
    await user.click(noteRegion.getByRole('button', { name: '保存笔记' }));
    expect(await noteRegion.findByRole('button', { name: '编辑' })).toBeTruthy();
    expect(await snapshotAllUserTables()).toEqual(beforeNoOp);

    // Re-open edit, type local draft, while peer modifies note
    await user.click(noteRegion.getByRole('button', { name: '编辑' }));
    const textInput = noteRegion.getByLabelText('笔记') as HTMLTextAreaElement;
    await user.clear(textInput);
    await user.type(textInput, '本地未保存草稿');

    const peerNote = await saveWordNote(saved.id, {
      text: '他页已保存的新笔记',
      examples: ['Peer example.'],
    });

    await user.click(noteRegion.getByRole('button', { name: '保存笔记' }));
    expect(await noteRegion.findByRole('button', { name: '加载最新笔记' })).toBeTruthy();
    // Draft is preserved and peer's note in DB is untouched
    expect(textInput.value).toBe('本地未保存草稿');
    expect(await db.wordNotes.get(saved.id)).toEqual(peerNote);

    // Cancel exits edit mode cleanly showing refreshed latest note
    await user.click(noteRegion.getByRole('button', { name: '取消' }));
    expect(await noteRegion.findByText('他页已保存的新笔记')).toBeTruthy();
  });

  it('7. 多入口兼容：背诵页翻面后打开完整词条弹层，关闭后保留当前题目、翻面状态、operationId 且屏蔽评分快捷键', async () => {
    const user = userEvent.setup();
    const version = await seedDictionary([
      { word: 'retain', phonetic: "rɪ'teɪn", translation: 'vt. 保留；记住' },
      { word: 'steady', phonetic: "'stedi", translation: 'adj. 稳定的' },
    ]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    const book = await createWordbook('背诵联动本');
    await addWordbookWords(book.id, ['word:v1:retain', 'word:v1:steady']);
    const started = await startRecallSession(book.id);
    if (!started || started.state !== 'ready') throw new Error('Expected ready session');

    renderApp(`/study/${encodeURIComponent(started.session.id)}`);
    expect(await screen.findByRole('heading', { level: 1, name: 'retain' })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '显示释义' }));
    expect(await screen.findByRole('region', { name: '词条释义' })).toBeTruthy();

    const beforeOpen = await snapshotAllUserTables();

    // Open full word detail from revealed study card -> opens in Sheet without unmounting RecallStudyPage
    await user.click(screen.getByRole('button', { name: '查看完整词条与历史' }));
    const sheet = await screen.findByRole('dialog', { name: /词条详情 · retain/ });
    expect(await within(sheet).findByRole('region', { name: '拼写学习状态' })).toBeTruthy();

    // Pressing rating shortcuts 1-4 while detail Sheet is open must NOT rate or advance
    await user.keyboard('3');
    await user.keyboard('4');
    expect(await snapshotAllUserTables()).toEqual(beforeOpen);

    // Close Sheet -> current word, revealed state, and rating buttons remain intact!
    await user.click(within(sheet).getByRole('button', { name: '关闭' }));
    expect(screen.queryByRole('dialog', { name: /词条详情/ })).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'retain' })).toBeTruthy();
    expect(screen.getByRole('region', { name: '词条释义' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^认识/ })).toBeTruthy();
    expect(await snapshotAllUserTables()).toEqual(beforeOpen);
  });

  it('8. 自定义词条支持选择其他已有词本（不改变当前学习本）与暂不加入，部分成功时仅安全重试加入且恢复后拒绝旧重试', async () => {
    const user = userEvent.setup();
    const bookA = await createWordbook('当前学习本');
    const bookB = await createWordbook('扩展词本');
    expect((await getActiveWordbook())?.id).toBe(bookA.id);

    // 1) Pick Book B via WordbookPicker -> joins Book B without changing active wordbook!
    let view = renderApp('/custom/new?word=alphaone');
    await user.type(await screen.findByLabelText('中文释义（选填）'), '测试加入他本');
    await user.click(screen.getByRole('button', { name: '选择其他单词本…' }));
    const picker = await screen.findByRole('dialog', { name: '选择目标单词本' });
    await user.click(within(picker).getByRole('option', { name: /扩展词本/ }));
    expect(await screen.findByText('同时加入目标单词本「扩展词本」')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '创建词条' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'alphaone' })).toBeTruthy();
    expect((await listWordbookWords(bookA.id)).total).toBe(0);
    expect((await listWordbookWords(bookB.id)).total).toBe(1);
    expect((await getActiveWordbook())?.id).toBe(bookA.id);
    view.unmount();

    // 2) Uncheck -> do not join any wordbook
    view = renderApp('/custom/new?word=betatwo');
    await user.type(await screen.findByLabelText('中文释义（选填）'), '仅存词库');
    await user.click(screen.getByRole('checkbox', { name: '同时加入当前单词本「当前学习本」' }));
    expect(screen.getByText('暂不加入')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '创建词条' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'betatwo' })).toBeTruthy();
    expect((await listWordbookWords(bookA.id)).total).toBe(0);
    expect((await listWordbookWords(bookB.id)).total).toBe(1);
    view.unmount();

    // 3) Partial success: saveCustomWord succeeds, addWordbookWords fails once -> safe add-only retry
    //    does NOT call saveCustomWord again and does NOT overwrite peer's edit to the custom word!
    const realAdd = wordbooksService.addWordbookWords;
    let addAttempts = 0;
    const addSpy = vi
      .spyOn(wordbooksService, 'addWordbookWords')
      .mockImplementation(async (id, wordIds, gen) => {
        addAttempts += 1;
        if (addAttempts === 1) {
          throw new Error('transient-member-error');
        }
        return realAdd(id, wordIds, gen);
      });
    const saveSpy = vi.spyOn(dictionaryService, 'saveCustomWord');

    view = renderApp('/custom/new?word=gammathree');
    await user.type(await screen.findByLabelText('中文释义（选填）'), '初版释义');
    await user.click(screen.getByRole('button', { name: '创建词条' }));

    expect(await screen.findByText(/词条已保存。加入「当前学习本」失败/)).toBeTruthy();
    expect(saveSpy).toHaveBeenCalledTimes(1);

    // Peer edits the saved custom word before user clicks retry
    await dictionaryService.saveCustomWord({ word: 'gammathree', translation: '他页修改后的释义' });
    const callsAfterPeer = saveSpy.mock.calls.length;

    await user.click(screen.getByRole('button', { name: '重试加入「当前学习本」' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'gammathree' })).toBeTruthy();

    // saveCustomWord was NOT called again; peer's edit is preserved; member added cleanly once!
    expect(saveSpy).toHaveBeenCalledTimes(callsAfterPeer);
    expect((await dictionaryService.getWordDetails('word:v1:gammathree'))?.custom?.translation).toBe(
      '他页修改后的释义',
    );
    expect((await listWordbookWords(bookA.id)).total).toBe(1);
    addSpy.mockRestore();
    saveSpy.mockRestore();
    view.unmount();

    // 4) Target deleted before join -> hides dead target retry, allows picking another existing book
    view = renderApp('/custom/new?word=deltafour');
    await user.type(await screen.findByLabelText('中文释义（选填）'), '删本测试');
    await deleteWordbook(bookA.id);
    await user.click(screen.getByRole('button', { name: '创建词条' }));

    expect(
      await screen.findByText(/词条已保存。加入「当前学习本」失败。找不到该单词本，可能已被删除/),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: '重试加入「当前学习本」' })).toBeNull();
    await user.click(screen.getByRole('button', { name: '选择其他单词本加入…' }));
    const retryPicker = await screen.findByRole('dialog', { name: '选择目标单词本' });
    await user.click(within(retryPicker).getByRole('option', { name: /扩展词本/ }));
    expect(await screen.findByRole('heading', { level: 1, name: 'deltafour' })).toBeTruthy();
    expect((await listWordbookWords(bookB.id)).total).toBe(2);
    view.unmount();

    // 5) No-broadcast full restore after partial failure -> retry rejects with generation-changed, zero cross-gen write
    const peerBackup = createBackupService(db);
    const backupFile = await peerBackup.exportBackup();
    let failFirstAdd = true;
    const addSpy2 = vi
      .spyOn(wordbooksService, 'addWordbookWords')
      .mockImplementation(async (id, wordIds, gen) => {
        if (failFirstAdd) {
          failFirstAdd = false;
          throw new Error('temp-error');
        }
        return realAdd(id, wordIds, gen);
      });

    view = renderApp('/custom/new?word=epsilonfive');
    await user.type(await screen.findByLabelText('中文释义（选填）'), '恢复拒绝重试测试');
    await user.click(screen.getByRole('button', { name: '创建词条' }));
    const retryBtn = await screen.findByRole('button', { name: '重试加入「扩展词本」' });

    // Perform full restore via peer instance (no broadcast to singleton UI listener) -> advances persisted generation
    const validated = await peerBackup.validateBackup(backupFile.text);
    const prep = await peerBackup.prepareRestore(validated);
    await peerBackup.restoreBackup(prep, true);
    const afterRestore = await snapshotAllUserTables();

    // Click old retry button -> rejected cleanly without writing across generations
    await user.click(retryBtn);
    expect(await screen.findByText(/数据已恢复，旧操作未执行/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '重新打开页面' })).toBeTruthy();
    expect(await snapshotAllUserTables()).toEqual(afterRestore);
    addSpy2.mockRestore();
    view.unmount();
  });

  it('9. 词条详情 6 层信息架构顺序清晰，历史首读失败可局部重试不阻断词条释义与笔记阅读', async () => {
    const user = userEvent.setup();
    const version = await seedDictionary([
      {
        word: 'hierarchy',
        phonetic: "'haɪərɑːki",
        translation: 'n. 等级制度',
        definition: 'n. a system of ranking',
        partOfSpeech: 'n.',
        inflections: [{ label: '复数', form: 'hierarchies' }],
        tags: ['ky'],
        collins: 2,
        oxford: false,
      },
    ]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });
    const gen = await getDataGeneration();
    await saveCustomWord({ word: 'hierarchy', translation: '自定义：层级结构' }, undefined, gen);
    await saveWordNote('word:v1:hierarchy', { text: '层级助记', examples: ['Clear hierarchy.'] }, gen);

    const realGetHistory = historyService.getWordLearningHistory;
    let calls = 0;
    const historySpy = vi
      .spyOn(historyService, 'getWordLearningHistory')
      .mockImplementation(async (id, options) => {
        calls += 1;
        if (calls === 1) throw new Error('history-initial-fail');
        return realGetHistory(id, options);
      });

    renderApp(wordPath('word:v1:hierarchy'));

    // Core meaning & notes are visible even when learning history initial read fails
    const heroHeading = await screen.findByRole('heading', { level: 1, name: 'hierarchy' });
    const customMeaning = screen.getByText('自定义：层级结构');
    const dictMeaning = screen.getByText('等级制度');
    const inflection = screen.getByText('hierarchies');
    const note = screen.getByText('层级助记');
    const historyRegion = screen.getByRole('region', { name: '学习记录' });

    // Strict visual DOM order: Layer 1 -> Layer 2 (custom -> builtin) -> Layer 3 -> Layer 4 -> Layer 5/6
    expect(heroHeading.compareDocumentPosition(customMeaning) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(customMeaning.compareDocumentPosition(dictMeaning) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(dictMeaning.compareDocumentPosition(inflection) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(inflection.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(note.compareDocumentPosition(historyRegion) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // Retry initial history load inside learning region
    const retryHistory = await within(historyRegion).findByRole('button', { name: '重新读取' });
    await user.click(retryHistory);
    expect(await within(historyRegion).findByRole('region', { name: '背诵学习状态' })).toBeTruthy();
    expect(within(historyRegion).getByRole('region', { name: '拼写学习状态' })).toBeTruthy();
    historySpy.mockRestore();
  });

  it('10. 无广播完整恢复后，查词页快捷加入与词条详情笔记保存均拒绝旧代次写入且零表变更', async () => {
    const user = userEvent.setup();
    const version = await seedDictionary([
      { word: 'restoreguard', phonetic: 'rɪˈstɔː', translation: 'v. 恢复保护' },
    ]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });
    const gen = await getDataGeneration();
    const book = await createWordbook('恢复保护本', gen);
    const peerBackup = createBackupService(db);
    const backupFile = await peerBackup.exportBackup();

    // A) SearchPage quick-add after no-broadcast restore
    const view1 = renderApp('/search?q=restoreguard');
    const quickAddBtn = await screen.findByRole('button', {
      name: '将 restoreguard 加入「恢复保护本」',
    });

    const validated1 = await peerBackup.validateBackup(backupFile.text);
    const prep1 = await peerBackup.prepareRestore(validated1);
    await peerBackup.restoreBackup(prep1, true);
    const afterRestore1 = await snapshotAllUserTables();

    await user.click(quickAddBtn);
    expect(await screen.findByRole('button', { name: '重新打开页面' })).toBeTruthy();
    expect((quickAddBtn as HTMLButtonElement).disabled).toBe(true);
    expect(await snapshotAllUserTables()).toEqual(afterRestore1);
    view1.unmount();

    // B) WordDetailPage note save after no-broadcast restore
    const view2 = renderApp(wordPath('word:v1:restoreguard'));
    const noteRegion = within(await screen.findByRole('region', { name: '我的笔记' }));
    await user.click(noteRegion.getByRole('button', { name: '添加笔记' }));
    await user.type(noteRegion.getByLabelText('笔记'), '恢复前草稿');

    const validated2 = await peerBackup.validateBackup(backupFile.text);
    const prep2 = await peerBackup.prepareRestore(validated2);
    await peerBackup.restoreBackup(prep2, true);
    const afterRestore2 = await snapshotAllUserTables();

    await user.click(noteRegion.getByRole('button', { name: '保存笔记' }));
    expect(await noteRegion.findByText(/数据已恢复，旧操作未执行/)).toBeTruthy();
    expect((noteRegion.getByLabelText('笔记') as HTMLTextAreaElement).value).toBe('恢复前草稿');
    expect(await snapshotAllUserTables()).toEqual(afterRestore2);
    expect(book.id).toBeTruthy();
    view2.unmount();
  });
});
