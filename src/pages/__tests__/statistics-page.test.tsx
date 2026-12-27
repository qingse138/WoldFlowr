// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Dexie from 'dexie';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../db/instance';
import { DataGenerationProvider } from '../../hooks/useDataGeneration';
import { SettingsProvider, useSettings } from '../../hooks/useSettings';
import * as clock from '../../lib/clock';
import { exportBackup, prepareRestore, restoreBackup, validateBackup } from '../../services/backup';
import { getDataGeneration } from '../../services/data-generation';
import * as dataGeneration from '../../services/data-generation';
import * as learningStatistics from '../../services/learning-statistics';
import * as statisticsData from '../../services/statistics-data';
import { createRecallSessionService } from '../../services/recall-sessions';
import { updateSettings } from '../../services/settings';
import { addWordbookWords, createWordbook, setActiveWordbook } from '../../services/wordbooks';
import { StatisticsPage } from '../StatisticsPage';
import { parseStatisticsRange, parseStatisticsView, VIEW_TITLES } from '../statistics-utils';
import { resetDb, seedDictionary } from './helpers';

const FIXED_TIME = new Date(2028, 1, 29, 13, 0, 0);

function createMatchMediaController(initialWide: boolean) {
  let wide = initialWide;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  const mock = vi.fn().mockImplementation((query: string) => ({
    matches: query.includes('min-width: 960px') ? wide : !wide,
    media: query,
    onchange: null,
    addEventListener: (_: string, listener: (event: MediaQueryListEvent) => void) => {
      listeners.add(listener);
    },
    removeEventListener: (_: string, listener: (event: MediaQueryListEvent) => void) => {
      listeners.delete(listener);
    },
    dispatchEvent: () => true,
  }));
  Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: mock });
  return {
    setWide(next: boolean) {
      wide = next;
      const event = { matches: next, media: '(min-width: 960px)' } as MediaQueryListEvent;
      for (const listener of listeners) listener(event);
    },
  };
}

async function readAllUserData() {
  const [
    generation,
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
  ] = await Promise.all([
    getDataGeneration(),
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
  ]);
  return {
    generation,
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
  };
}

function LocationProbe() {
  const location = useLocation();
  const { settings } = useSettings();
  return (
    <>
      <output data-testid="location">{`${location.pathname}${location.search}`}</output>
      {settings !== null && <span data-testid="settings-ready" />}
    </>
  );
}

async function waitForReady(expected: 'ready' | 'error' = 'ready') {
  await screen.findByTestId('settings-ready');
  // Flush any useStudyRefresh effect triggered by settings hydration or range remount before checking idle state.
  await act(async () => {});
  await waitFor(() => {
    const url = new URL(screen.getByTestId('location').textContent!, 'https://example.test');
    const range = parseStatisticsRange(url.searchParams.get('range'));
    const view = parseStatisticsView(url.searchParams.get('view'));
    const shell = within(document.querySelector<HTMLElement>(`[data-statistics-range="${range}"]`)!);
    expect(shell.queryByText('正在读取学习统计…')).toBeNull();
    expect((shell.getByRole('button', { name: '重新读取' }) as HTMLButtonElement).disabled).toBe(false);
    const content = shell.queryByRole('region', { name: view ? VIEW_TITLES[view] : '区间摘要' });
    if (expected === 'error') {
      expect(shell.getByRole('alert').textContent).toBe('读取学习统计失败。请重新读取。');
      expect(content).toBeNull();
      expect(shell.queryByRole('region', { name: '学习趋势' })).toBeNull();
    } else {
      expect(shell.queryByText('读取学习统计失败。请重新读取。')).toBeNull();
      expect(content).toBeTruthy();
    }
  });
}

function renderStatistics(initialEntries: string[] = ['/statistics']) {
  return render(
    <MemoryRouter initialEntries={initialEntries}>
      <DataGenerationProvider restored={false}>
        <SettingsProvider>
          <LocationProbe />
          <Routes>
            <Route path="/statistics" element={<StatisticsPage />} />
            <Route path="/books/:bookId" element={<h1>词本浏览页</h1>} />
            <Route path="/search" element={<h1>查词页</h1>} />
            <Route path="/settings" element={<h1>设置页</h1>} />
          </Routes>
        </SettingsProvider>
      </DataGenerationProvider>
    </MemoryRouter>,
  );
}

beforeEach(async () => {
  vi.spyOn(clock, 'now').mockReturnValue(FIXED_TIME);
  await resetDb();
  createMatchMediaController(false);
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('StatisticsPage 统计中心与四个独立子视图', () => {
  it('总览隐藏 7 天无意义分页、按区间去重、支持时间范围切换与点击日期查看四项明细，且不写入任何用户数据', async () => {
    const gen = await getDataGeneration();
    const book = await createWordbook('核心词汇', gen);
    await db.wordbookMembers.bulkAdd([
      { wordbookId: book.id, wordId: 'word:v1:alpha', position: 0 },
      { wordbookId: book.id, wordId: 'word:v1:beta', position: 1 },
    ]);
    // Same word alpha reviewed across 2 days: daily sum = 2, interval deduplicated review count = 1.
    await db.learningSessions.bulkAdd([
      {
        id: 'sess-day1',
        wordbookId: book.id,
        scope: 'wordbook',
        mode: 'recall',
        queue: [
          { wordId: 'word:v1:alpha', task: 'new' },
          { wordId: 'word:v1:alpha', task: 'review' },
        ],
        position: 2,
        status: 'completed',
        studyDate: '2028-02-28',
        startedAt: +FIXED_TIME - 86_400_000,
        updatedAt: +FIXED_TIME - 86_400_000,
        completedAt: +FIXED_TIME - 86_400_000,
        activeDurationMs: 25_000,
      },
      {
        id: 'sess-day2',
        wordbookId: book.id,
        scope: 'wordbook',
        mode: 'recall',
        queue: [{ wordId: 'word:v1:alpha', task: 'review' }],
        position: 1,
        status: 'completed',
        studyDate: '2028-02-29',
        startedAt: +FIXED_TIME - 5_000,
        updatedAt: +FIXED_TIME,
        completedAt: +FIXED_TIME,
        activeDurationMs: 12_000,
      },
    ]);
    await db.recallReviews.bulkAdd([
      {
        id: 'r1',
        wordId: 'word:v1:alpha',
        sessionId: 'sess-day1',
        task: 'new',
        rating: 'Good',
        studyDate: '2028-02-28',
        reviewedAt: +FIXED_TIME - 86_400_000,
      },
      {
        id: 'r2',
        wordId: 'word:v1:alpha',
        sessionId: 'sess-day1',
        task: 'review',
        rating: 'Easy',
        studyDate: '2028-02-28',
        reviewedAt: +FIXED_TIME - 86_390_000,
      },
      {
        id: 'r3',
        wordId: 'word:v1:alpha',
        sessionId: 'sess-day2',
        task: 'review',
        rating: 'Good',
        studyDate: '2028-02-29',
        reviewedAt: +FIXED_TIME - 1_000,
      },
    ]);
    await db.consolidationRatings.add({
      id: 'c1',
      sessionId: 'cons-1',
      wordId: 'word:v1:alpha',
      position: 0,
      rating: 'Easy',
      studyDate: '2028-02-28',
      ratedAt: +FIXED_TIME - 86_000_000,
      activeDurationMs: 4_000,
    });

    const baseline = await readAllUserData();
    const user = userEvent.setup();
    renderStatistics();

    await waitForReady();
    expect(screen.getByRole('region', { name: '区间摘要' })).toBeTruthy();

    // 7d must NOT render disabled pagination controls.
    expect(screen.queryByRole('button', { name: '更早日期' })).toBeNull();
    expect(screen.queryByRole('button', { name: '较新日期' })).toBeNull();

    // Interval summary shows deduplicated counts (review = 1 word, NOT 1+1=2).
    const summary = within(screen.getByRole('region', { name: '区间摘要' }));
    expect(summary.getByText('连续学习 2 天')).toBeTruthy();
    expect(summary.getAllByText('1 词')).toHaveLength(2); // new=1, review=1
    expect(summary.getByText('37秒')).toBeTruthy();

    // Click 2028-02-28 bar and verify daily breakdown includes recall, spelling, consolidation, duration.
    const trend = within(screen.getByRole('region', { name: '学习趋势' }));
    await user.click(trend.getByRole('button', { name: '2028-02-28 新学 1 词' }));
    expect(trend.getByText(/新学 1 词 · 复习 1 词 · 拼写 0 词 · 时长 25秒/)).toBeTruthy();
    expect(trend.getByText(/1 词 · 1 次 · 1 轮 · 4秒/)).toBeTruthy();

    // Switch range to 30d: pagination appears and URL updates.
    await user.click(screen.getByRole('radio', { name: '30天' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '更早日期' })).toBeTruthy();
    });
    expect(screen.getByTestId('location').textContent).toContain('range=30d');

    // Switch to 90d and all.
    await user.click(screen.getByRole('radio', { name: '90天' }));
    await waitFor(() => {
      expect(screen.getByTestId('location').textContent).toContain('range=90d');
    });
    await user.click(screen.getByRole('radio', { name: '全部' }));
    await waitFor(() => {
      expect(screen.getByTestId('location').textContent).toContain('range=all');
    });

    // Zero writes to all 13 user tables and generation.
    expect(await readAllUserData()).toEqual(baseline);
  });

  it('详细记录展示拼写正确率及实际样本量，今日巩固默认突出有记录日期并支持查询零记录日期', async () => {
    const gen = await getDataGeneration();
    const book = await createWordbook('拼写测试', gen);
    // 10 spelling scores: 5 Good + 3 Hard + 2 Again => 80%（8/10 次）
    const ratings = ['Good', 'Good', 'Good', 'Good', 'Good', 'Hard', 'Hard', 'Hard', 'Again', 'Again'] as const;
    await db.spellingReviews.bulkAdd(
      ratings.map((rating, index) => ({
        id: `sp-${index}`,
        wordId: `word:v1:w${index}`,
        sessionId: 'sp-sess',
        rating,
        studyDate: '2028-02-29',
        reviewedAt: +FIXED_TIME - (10 - index) * 1000,
        submission: {
          prompt: 'translation',
          source: 'selected',
          position: index,
          answer: `w${index}`,
          hintsUsed: rating === 'Hard' ? ['first-letter'] : [],
          activeDurationMs: 2_000,
        },
      })),
    );
    await db.consolidationRatings.add({
      id: 'cons-r1',
      sessionId: 'cons-s1',
      wordId: 'word:v1:w0',
      position: 0,
      rating: 'Good',
      studyDate: '2028-02-27',
      ratedAt: +FIXED_TIME - 2 * 86_400_000,
      activeDurationMs: 6_000,
    });
    // Unallocated historical recall session (cross-day) to verify honest history display.
    await db.learningSessions.add({
      id: 'cross-day-recall',
      wordbookId: book.id,
      scope: 'wordbook',
      mode: 'recall',
      queue: [{ wordId: 'word:v1:w0', task: 'new' }],
      position: 1,
      status: 'completed',
      studyDate: '2028-02-26',
      startedAt: +FIXED_TIME - 3 * 86_400_000,
      updatedAt: +FIXED_TIME - 2 * 86_400_000,
      completedAt: +FIXED_TIME - 2 * 86_400_000,
      activeDurationMs: 45_000,
    });

    const baseline = await readAllUserData();
    const user = userEvent.setup();
    renderStatistics(['/statistics?range=7d&view=records&tab=spelling']);

    await waitForReady();
    expect(screen.getByRole('heading', { name: '拼写区间汇总' })).toBeTruthy();
    expect(screen.getAllByText('80%（8/10 次）').length).toBeGreaterThanOrEqual(1);

    // Switch to Consolidation tab: default highlights only recorded date 2028-02-27.
    await user.click(screen.getByRole('radio', { name: '今日巩固' }));
    const accordion = within(screen.getByLabelText('今日巩固每日记录'));
    expect(accordion.getByRole('button', { name: /2028-02-27/ })).toBeTruthy();
    expect(accordion.queryByRole('button', { name: /2028-02-29/ })).toBeNull();

    // Toggle "显示无记录日期": zero-record dates become queryable and expandable.
    await user.click(screen.getByRole('button', { name: '显示无记录日期' }));
    const zeroDayButton = accordion.getByRole('button', { name: /2028-02-29/ });
    expect(zeroDayButton.getAttribute('aria-expanded')).toBe('false');
    await user.click(zeroDayButton);
    expect(zeroDayButton.getAttribute('aria-expanded')).toBe('true');

    // Return to overview and open History subview: verify lifetime accuracy with sample & unallocated time.
    await user.click(screen.getByRole('button', { name: '统计总览' }));
    await user.click(screen.getByRole('button', { name: /累计学习历史/ }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '累计拼写历史' })).toBeTruthy();
    });
    expect(screen.getByText('80%（8/10 次）')).toBeTruthy();
    expect(screen.getByText('45秒')).toBeTruthy(); // unallocatedRecallMs preserved without fabricating daily time

    expect(await readAllUserData()).toEqual(baseline);
  });

  it('各词本进度展示全局去重进度并支持进入其他词本词表，且绝不改变当前学习词本', async () => {
    const gen = await getDataGeneration();
    const bookA = await createWordbook('当前词本 A', gen);
    const bookB = await createWordbook('其他词本 B', gen);
    await setActiveWordbook(bookA.id, gen);
    // Shared word alpha in both books, beta only in bookB => global unique total = 2 (NOT 3).
    await db.wordbookMembers.bulkAdd([
      { wordbookId: bookA.id, wordId: 'word:v1:alpha', position: 0 },
      { wordbookId: bookB.id, wordId: 'word:v1:alpha', position: 0 },
      { wordbookId: bookB.id, wordId: 'word:v1:beta', position: 1 },
    ]);
    const baseline = await readAllUserData();
    const user = userEvent.setup();
    renderStatistics(['/statistics?range=7d&view=books']);

    await waitForReady();
    expect(screen.getByText('共 2 词')).toBeTruthy();
    expect(screen.getByText('当前词本 A')).toBeTruthy();
    expect(screen.getByText('其他词本 B')).toBeTruthy();

    await user.click(screen.getByRole('link', { name: '进入「其他词本 B」词表' }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '词本浏览页' })).toBeTruthy();
    });
    expect(screen.getByTestId('location').textContent).toBe(`/books/${encodeURIComponent(bookB.id)}`);
    // Active wordbook MUST remain bookA and zero writes occurred.
    const after = await readAllUserData();
    expect(after.settings[0]?.activeWordbookId).toBe(bookA.id);
    expect(after).toEqual(baseline);
  });

  it('复习预测支持未来 7/30 天和模式切换、点击日期柱查看具体数量与精确表格', async () => {
    const gen = await getDataGeneration();
    const book = await createWordbook('预测词本', gen);
    await db.wordbookMembers.bulkAdd([
      { wordbookId: book.id, wordId: 'word:v1:overdue', position: 0 },
      { wordbookId: book.id, wordId: 'word:v1:later', position: 1 },
      { wordbookId: book.id, wordId: 'word:v1:future2', position: 2 },
      { wordbookId: book.id, wordId: 'word:v1:future12', position: 3 },
    ]);
    const fsrsBase = {
      state: 'review' as const,
      stability: 5,
      difficulty: 5,
      elapsedDays: 1,
      scheduledDays: 5,
      reps: 2,
      lapses: 0,
      learningSteps: 0,
      lastReviewAt: +FIXED_TIME - 86_400_000,
    };
    await db.recallCards.bulkAdd([
      { wordId: 'word:v1:overdue', firstLearnedAt: +FIXED_TIME - 2 * 86_400_000, learningCount: 1, reviewCount: 1, fsrs: { ...fsrsBase, dueAt: +FIXED_TIME - 86_400_000 } },
      { wordId: 'word:v1:later', firstLearnedAt: +FIXED_TIME - 86_400_000, learningCount: 1, reviewCount: 1, fsrs: { ...fsrsBase, dueAt: +FIXED_TIME + 3_600_000 } },
      { wordId: 'word:v1:future2', firstLearnedAt: +FIXED_TIME - 86_400_000, learningCount: 1, reviewCount: 1, fsrs: { ...fsrsBase, dueAt: +FIXED_TIME + 2 * 86_400_000 } },
      { wordId: 'word:v1:future12', firstLearnedAt: +FIXED_TIME - 86_400_000, learningCount: 1, reviewCount: 1, fsrs: { ...fsrsBase, dueAt: +FIXED_TIME + 12 * 86_400_000 } },
    ]);
    await db.spellingCards.add({
      wordId: 'word:v1:future2',
      status: 'correct',
      consecutiveFirstTryWithoutHints: 1,
      fsrs: { ...fsrsBase, dueAt: +FIXED_TIME + 2 * 86_400_000 },
    });

    const baseline = await readAllUserData();
    const user = userEvent.setup();
    renderStatistics(['/statistics?range=7d&view=forecast']);

    await waitForReady();
    expect(screen.getByText(/基准时间：2028-02-29 13:00/)).toBeTruthy();

    // Click day +2 (2028-03-02): recall 1, spelling 1.
    await user.click(screen.getByRole('button', { name: '2028-03-02 预计到期 背诵 1 词 拼写 1 词' }));
    expect(screen.getByText('背诵预计到期 1 词 · 拼写预计到期 1 词')).toBeTruthy();

    // Switch to 30d and click day +12 (2028-03-12): recall 1, spelling 0.
    await user.click(screen.getByRole('radio', { name: '未来 30 天' }));
    await user.click(screen.getByRole('button', { name: '2028-03-12 预计到期 背诵 1 词 拼写 0 词' }));
    expect(screen.getByText('背诵预计到期 1 词 · 拼写预计到期 0 词')).toBeTruthy();

    // Expand exact table.
    await user.click(screen.getByRole('button', { name: /查看精确逐日预测表/ }));
    expect(within(screen.getByRole('table', { name: '每日待复习预测' })).getAllByRole('row')).toHaveLength(31);

    expect(await readAllUserData()).toEqual(baseline);
  });

  it('深链接、进入详情与返回保留范围/指标/日期/滚动位置，以及宽窄屏动态切换无状态丢失', async () => {
    const media = createMatchMediaController(false);
    const scrollToSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    Object.defineProperty(window, 'scrollY', { configurable: true, writable: true, value: 240 });
    const user = userEvent.setup();
    renderStatistics(['/statistics?range=30d']);

    await waitForReady();
    expect(screen.getByRole('region', { name: '学习趋势' })).toBeTruthy();

    // Select spelling metric and a specific date, then enter Detailed Records.
    await user.click(screen.getByRole('radio', { name: '拼写' }));
    await user.click(screen.getByRole('button', { name: '2028-02-20 拼写 0 词' }));
    await user.click(within(screen.getByRole('navigation', { name: '统计详情分类' })).getByRole('button', { name: /^详细记录/ }));

    expect(screen.getByTestId('location').textContent).toContain('range=30d');
    expect(screen.getByTestId('location').textContent).toContain('view=records');
    expect(screen.getByTestId('location').textContent).toContain('metric=spelling');
    expect(screen.getByTestId('location').textContent).toContain('date=2028-02-20');
    // Narrow screen hides overview when inside subview.
    expect(screen.queryByRole('region', { name: '学习趋势' })).toBeNull();

    // Resize to wide (>=960px): both overview and detail pane render side by side.
    act(() => media.setWide(true));
    expect(screen.getByRole('region', { name: '学习趋势' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: '详细记录' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '2028-02-20 拼写 0 词' }).getAttribute('aria-pressed')).toBe('true');

    // Resize back to narrow: returns to standalone subview with Back button.
    act(() => media.setWide(false));
    expect(screen.queryByRole('region', { name: '学习趋势' })).toBeNull();
    await user.click(screen.getByRole('button', { name: '统计总览' }));

    // Returned to overview with range, metric, date and saved scroll position restored.
    await waitForReady();
    expect(screen.getByRole('region', { name: '学习趋势' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: '30天' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('radio', { name: '拼写' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('button', { name: '2028-02-20 拼写 0 词' }).getAttribute('aria-pressed')).toBe('true');
    expect(scrollToSpy).toHaveBeenCalledWith(0, 240);
  });

  it('读取失败后可重新读取，快速范围往返隔离旧快照，真实 IndexedDB 恢复后自动更新统计', async () => {
    const user = userEvent.setup();
    const realSubscribe = learningStatistics.subscribeLearningStatistics;
    let failing = true;
    const heldCallbacks = new Map<string, (snapshot: learningStatistics.LearningStatisticsSnapshot) => void>();
    let holdRange: string | null = null;

    const spy = vi.spyOn(learningStatistics, 'subscribeLearningStatistics').mockImplementation(
      (range, onSnapshot, onError) => {
        if (failing) {
          queueMicrotask(() => onError(new Error('Injected failure')));
          return () => {};
        }
        if (holdRange === range) {
          heldCallbacks.set(range, onSnapshot);
          return () => {};
        }
        return realSubscribe(range, onSnapshot, onError);
      },
    );

    renderStatistics();

    // 1. Initial read failure & manual retry.
    await waitForReady('error');
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('读取学习统计失败');
    });
    failing = false;
    await user.click(screen.getByRole('button', { name: '重新读取' }));
    await waitForReady();
    await waitFor(() => {
      expect(screen.getByText('所选范围暂无学习记录')).toBeTruthy();
    });

    // 2. Rapid range round-trip (7d -> 30d held -> 7d live) ignores late 30d snapshot.
    holdRange = '30d';
    await user.click(screen.getByRole('radio', { name: '30天' }));
    await waitFor(() => {
      expect(screen.getByText('正在读取学习统计…')).toBeTruthy();
    });
    const stale30dSnapshot = await learningStatistics.getLearningStatistics('30d');
    holdRange = null;
    await user.click(screen.getByRole('radio', { name: '7天' }));
    await waitFor(() => {
      expect(screen.getByText(/最近 7 天/)).toBeTruthy();
    });
    // Fire stale 30d callback after returning to 7d: UI must stay on 7d!
    act(() => {
      heldCallbacks.get('30d')?.(stale30dSnapshot);
    });
    expect(screen.getByText(/最近 7 天/)).toBeTruthy();
    expect(screen.queryByText(/最近 30 天/)).toBeNull();

    spy.mockRestore();

    // 3. Real IndexedDB backup & restore updates live statistics snapshot automatically.
    await db.recallReviews.add({
      id: 'restore-r1',
      wordId: 'word:v1:restored',
      sessionId: 'legacy',
      task: 'new',
      rating: 'Good',
      studyDate: '2028-02-29',
      reviewedAt: +FIXED_TIME,
    });
    const exported = await exportBackup();
    await db.recallReviews.clear();
    await waitFor(() => {
      expect(screen.getByText('所选范围暂无学习记录')).toBeTruthy();
    });

    const validated = await validateBackup(exported.text);
    const preparation = await prepareRestore(validated);
    const restored = await restoreBackup(preparation, true);
    expect(restored.status).toBe('restored');
    const restoredBaseline = await readAllUserData();

    await waitFor(() => {
      expect(screen.queryByText('所选范围暂无学习记录')).toBeNull();
      expect(within(screen.getByRole('region', { name: '区间摘要' })).getByText('1 词')).toBeTruthy();
    });
    await waitForReady();
    expect(await readAllUserData()).toEqual(restoredBaseline);
  });

  it('8D-1 CE-19/20 真实只读事务连续中止，手动重读和已有快照刷新均区分成功与失败', async () => {
    const user = userEvent.setup();
    const baseline = await readAllUserData();
    let fail = true;
    let aborted = 0;
    const read = dataGeneration.readDataGeneration;
    vi.spyOn(dataGeneration, 'readDataGeneration').mockImplementation(async database => {
      const tx = Dexie.currentTransaction;
      const value = await read(database);
      if (fail && tx?.mode === 'readonly' && tx.storeNames.includes('user4_recallReviews')
        && tx.storeNames.includes('user4_consolidationRatings')) {
        aborted++;
        tx.abort();
      }
      return value;
    });
    renderStatistics();
    await waitForReady('error');
    expect(aborted).toBeGreaterThan(0);
    expect(await readAllUserData()).toEqual(baseline);
    const retry = () => user.click(screen.getByRole('button', { name: '重新读取' }));
    for (const abort of [true, false, true, false]) {
      const previous = aborted;
      fail = abort;
      await retry();
      await waitForReady(abort ? 'error' : 'ready');
      if (abort) expect(aborted).toBeGreaterThan(previous);
      else expect(screen.getByText('所选范围暂无学习记录')).toBeTruthy();
      expect(await readAllUserData()).toEqual(baseline);
    }
  });

  it('P2-1：窄屏子视图内切换时间范围后返回总览保留新范围，深链接返回不离开应用，且零写入', async () => {
    const baseline = await readAllUserData();
    const scrollToSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    Object.defineProperty(window, 'scrollY', { configurable: true, writable: true, value: 180 });
    const user = userEvent.setup();
    renderStatistics(['/statistics?range=7d']);

    await waitForReady();

    // 1. Detailed Records: 7d -> 30d -> Back to overview keeps 30d and restores scroll.
    const entryNav = await screen.findByRole('navigation', { name: '统计详情分类' });
    await user.click(within(entryNav).getByRole('button', { name: /^详细记录/ }));
    const recordsRangeGroup = await screen.findByRole('radiogroup', { name: '时间范围' });
    await user.click(within(recordsRangeGroup).getByRole('radio', { name: '30天' }));
    await waitForReady();
    await user.click(await screen.findByRole('button', { name: '统计总览' }));

    await waitForReady();
    expect(screen.getByTestId('location').textContent).toBe('/statistics?range=30d');
    expect(within(await screen.findByRole('radiogroup', { name: '时间范围' })).getByRole('radio', { name: '30天' }).getAttribute('aria-checked')).toBe('true');
    expect(scrollToSpy).toHaveBeenCalledWith(0, 180);

    // 2. Cumulative History: 30d -> all -> Back to overview keeps all.
    await user.click(within(await screen.findByRole('navigation', { name: '统计详情分类' })).getByRole('button', { name: /^累计学习历史/ }));
    await user.click(await screen.findByRole('button', { name: /切换至「全部」/ }));
    await waitForReady();
    await user.click(await screen.findByRole('button', { name: '统计总览' }));

    await waitForReady();
    expect(screen.getByTestId('location').textContent).toBe('/statistics?range=all');
    expect(within(await screen.findByRole('radiogroup', { name: '时间范围' })).getByRole('radio', { name: '全部' }).getAttribute('aria-checked')).toBe('true');

    // 3. Direct deep link with no prior overview returns cleanly to in-app overview.
    cleanup();
    renderStatistics(['/statistics?range=90d&view=forecast']);
    await waitForReady();
    await user.click(await screen.findByRole('button', { name: '统计总览' }));
    await waitForReady();
    expect(screen.getByTestId('location').textContent).toBe('/statistics?range=90d');
    expect(await screen.findByRole('region', { name: '学习趋势' })).toBeTruthy();

    expect(await readAllUserData()).toEqual(baseline);
  });

  it('P2-2：趋势翻页同步 URL 日期与详细记录，覆盖无记录日、无效日期与跨日刷新，且零写入', async () => {
    await db.recallReviews.bulkAdd([
      {
        id: 'r-28',
        wordId: 'word:v1:late',
        sessionId: 'legacy',
        task: 'new',
        rating: 'Good',
        studyDate: '2028-02-28',
        reviewedAt: +FIXED_TIME - 86_400_000,
      },
      {
        id: 'r-15',
        wordId: 'word:v1:mid',
        sessionId: 'legacy',
        task: 'new',
        rating: 'Easy',
        studyDate: '2028-02-15',
        reviewedAt: +FIXED_TIME - 14 * 86_400_000,
      },
    ]);
    await db.consolidationRatings.add({
      id: 'c-15',
      sessionId: 'cons-15',
      wordId: 'word:v1:mid',
      position: 0,
      rating: 'Good',
      studyDate: '2028-02-15',
      ratedAt: +FIXED_TIME - 14 * 86_400_000,
      activeDurationMs: 5_000,
    });

    const baseline = await readAllUserData();
    const user = userEvent.setup();
    renderStatistics(['/statistics?range=90d']);
    await waitForReady();

    // Select 2028-02-28 then page to earlier window (2028-02-02..2028-02-15).
    const trend = within(screen.getByRole('region', { name: '学习趋势' }));
    await user.click(trend.getByRole('button', { name: '2028-02-28 新学 1 词' }));
    expect(screen.getByTestId('location').textContent).toContain('date=2028-02-28');

    await user.click(trend.getByRole('button', { name: '更早日期' }));
    expect(screen.getByTestId('location').textContent).toContain('date=2028-02-15');
    expect(trend.getByRole('button', { name: '2028-02-15 新学 1 词' }).getAttribute('aria-pressed')).toBe('true');

    // Clicking "查看详细记录" opens records directly on 2028-02-15 and its paged window.
    await user.click(trend.getByRole('button', { name: '查看详细记录' }));
    expect(screen.getByTestId('location').textContent).toContain('view=records');
    expect(screen.getByTestId('location').textContent).toContain('date=2028-02-15');
    expect(screen.getByText('2028-02-02 至 2028-02-15')).toBeTruthy();
    const countsTable = screen.getByRole('table', { name: '每日学习数量' });
    expect(within(countsTable).getByRole('row', { name: /^2028-02-15 / }).getAttribute('data-selected')).toBe('true');

    // Page newer inside records syncs date to 2028-02-29.
    await user.click(screen.getByRole('button', { name: '较新日期' }));
    expect(screen.getByTestId('location').textContent).toContain('date=2028-02-29');
    expect(screen.getByText('2028-02-16 至 2028-02-29')).toBeTruthy();

    // Reopening a copied link with a zero-record date restores its exact window and highlight.
    cleanup();
    renderStatistics(['/statistics?range=90d&view=records&tab=consolidation&date=2028-02-10']);
    await waitForReady();
    await user.click(screen.getByRole('button', { name: '显示无记录日期' }));
    expect(screen.getByText('2028-02-02 至 2028-02-15')).toBeTruthy();
    const zeroBtn = within(screen.getByLabelText('今日巩固每日记录')).getByRole('button', { name: /2028-02-10/ });
    expect(zeroBtn.getAttribute('aria-expanded')).toBe('true');

    // Invalid calendar date and out-of-range date normalize cleanly without error.
    cleanup();
    renderStatistics(['/statistics?range=7d&date=2028-02-30']);
    await waitForReady();
    expect(screen.getByTestId('location').textContent).toBe('/statistics?range=7d');

    // Cross-day rollover normalizes a date that falls out of the new 7d window.
    cleanup();
    renderStatistics(['/statistics?range=7d&date=2028-02-23']);
    await waitForReady();
    expect(screen.getByTestId('location').textContent).toContain('date=2028-02-23');
    vi.spyOn(clock, 'now').mockReturnValue(new Date(2028, 2, 1, 13, 0, 0));
    await user.click(screen.getByRole('button', { name: '重新读取' }));
    await waitFor(() => {
      expect(screen.getByTestId('location').textContent).toContain('date=2028-03-01');
    });

    expect(await readAllUserData()).toEqual(baseline);
  });

  it('P3-1：窄屏进详情→扩宽切右侧面板（replace不增栈）→缩窄返回总览完整闭环', async () => {
    const baseline = await readAllUserData();
    const media = createMatchMediaController(false);
    const scrollToSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    Object.defineProperty(window, 'scrollY', { configurable: true, writable: true, value: 210 });
    const user = userEvent.setup();
    renderStatistics(['/statistics?range=7d']);
    await waitForReady();

    // Narrow: Overview -> Detailed Records (pushes).
    await user.click(within(screen.getByRole('navigation', { name: '统计详情分类' })).getByRole('button', { name: /^详细记录/ }));
    expect(screen.getByTestId('location').textContent).toBe('/statistics?range=7d&view=records');

    // Expand to wide: switch right-pane panels (all replace, preserving fromStatisticsOverview).
    act(() => media.setWide(true));
    const nav = within(screen.getByRole('navigation', { name: '统计详情分类' }));
    await user.click(nav.getByRole('button', { name: /^各词本进度/ }));
    expect(screen.getByTestId('location').textContent).toBe('/statistics?range=7d&view=books');
    await user.click(nav.getByRole('button', { name: /^复习预测/ }));
    expect(screen.getByTestId('location').textContent).toBe('/statistics?range=7d&view=forecast');

    // Shrink back to narrow and click Back to Overview: returns directly to overview & restores scroll.
    act(() => media.setWide(false));
    expect(screen.queryByRole('region', { name: '学习趋势' })).toBeNull();
    await user.click(screen.getByRole('button', { name: '统计总览' }));
    await waitForReady();
    expect(screen.getByTestId('location').textContent).toBe('/statistics?range=7d');
    expect(screen.getByRole('region', { name: '学习趋势' })).toBeTruthy();
    expect(scrollToSpy).toHaveBeenCalledWith(0, 210);

    expect(await readAllUserData()).toEqual(baseline);
  });
});


describe('PR30 第二轮统计刷新', () => {
  beforeEach(async () => {
    await db.runtimeState.put({ id: 'generation', value: 0 });
  });
  // Observe subscriptions independently of actual snapshot reads (including liveQuery reruns).
  async function monitor(url = '/statistics?range=90d') {
    const query = vi.spyOn(statisticsData, 'readStatisticsSnapshot');
    const subscribe = learningStatistics.subscribeLearningStatistics;
    const read = dataGeneration.readDataGeneration;
    let aborted = 0;
    let failures = 0;
    let active = 0;
    let hold = false;
    const deliveries: (() => void)[] = [];
    vi.spyOn(dataGeneration, 'readDataGeneration').mockImplementation(async database => {
      const tx = Dexie.currentTransaction;
      const value = await read(database);
      if (failures && tx?.mode === 'readonly' && tx.storeNames.includes('user4_recallReviews') &&
          tx.storeNames.includes('user4_consolidationRatings')) {
        failures--;
        aborted++;
        tx.abort();
      }
      return value;
    });
    function deliver(callback: () => void) {
      if (hold) deliveries.push(callback);
      else callback();
    }
    const sub = vi.spyOn(learningStatistics, 'subscribeLearningStatistics').mockImplementation(
      (range, success, error) => {
        active++;
        const stop = subscribe(range, data => deliver(() => success(data)), reason => deliver(() => error(reason)));
        return () => { active--; stop(); };
      },
    );
    const view = renderStatistics([url]);
    await waitForReady();
    sub.mockClear();
    query.mockClear();
    const baseline = await readAllUserData();
    function batch() {
      act(() => {
        window.dispatchEvent(new Event('focus'));
        window.dispatchEvent(new Event('pageshow'));
        document.dispatchEvent(new Event('visibilitychange'));
      });
    }
    async function waitHeld() {
      await waitFor(() => expect(deliveries.length).toBeGreaterThan(0));
    }
    async function start(aborts = 0) {
      hold = true;
      failures = aborts;
      act(() => { window.dispatchEvent(new Event('focus')); });
      await waitHeld();
      expect(screen.getByText('正在读取学习统计…')).toBeTruthy();
      expect(await readAllUserData()).toEqual(baseline);
    }
    async function release(holdNext = false) {
      hold = holdNext;
      await act(async () => {
        deliveries.shift()!();
        // A successful subscription can already have queued a reactive snapshot.
        if (!holdNext) for (const deliver of deliveries.splice(0)) deliver();
      });
      if (holdNext) await waitHeld();
    }
    async function check(subscriptions: number, queries: number, errors: number, expected = baseline) {
      await act(async () => {});
      expect(await readAllUserData()).toEqual(expected);
      expect(sub).toHaveBeenCalledTimes(subscriptions);
      expect(query).toHaveBeenCalledTimes(queries);
      expect(aborted).toBe(errors);
      expect(active).toBe(1);
      expect(deliveries).toHaveLength(0);
      view.unmount();
      expect(active).toBe(0);
      batch();
      expect(query).toHaveBeenCalledTimes(queries);
    }
    return { start, release, batch, check, baseline, sub, query };
  }

  it.each([
    ['RF-3 默认边界', 240, false, false],
    ['RF-4 中止时跨日', 240, true, false],
    ['RF-10 自定义边界', 375, false, false],
    ['RF-11 显式历史日期', 240, false, true],
  ] as const)('%s，按当前学习日受控补读', async (_, boundary, abort, historical) => {
    await updateSettings({ dayBoundaryMinutes: boundary });
    const at = (minute: number) => new Date(2028, 2, 1, 0, minute);
    vi.mocked(clock.now).mockReturnValue(at(boundary - 1));
    const test = await monitor('/statistics?range=90d' + (historical ? '&date=2028-02-15' : ''));
    const initial = screen.getByTestId('location').textContent;
    expect(screen.getByText(/2027-12-02 至 2028-02-29/)).toBeTruthy();
    await test.start(abort ? 1 : 0);
    vi.mocked(clock.now).mockReturnValue(at(boundary + 1));
    test.batch();
    await test.release(true);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('正在读取学习统计…')).toBeTruthy();
    expect(document.querySelector('[inert][aria-hidden="true"]')).toBeTruthy();
    await test.release();
    await waitForReady();
    expect(screen.getByText(/2027-12-03 至 2028-03-01/)).toBeTruthy();
    expect(screen.getByRole('button', { pressed: true, name: historical ? /^2028-02-15 / : /^2028-03-01 / })).toBeTruthy();
    expect(screen.getByTestId('location').textContent).toBe(initial);
    await test.check(2, 2, abort ? 1 : 0);
  });

  it('RF-5/6/15 隐藏页不读，同日成功覆盖同批事件，卸载后无订阅', async () => {
    const test = await monitor();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    test.batch();
    expect(test.sub).not.toHaveBeenCalled();
    expect(test.query).not.toHaveBeenCalled();
    hidden.mockRestore();
    await test.start();
    test.batch();
    await test.release();
    await waitForReady();
    await test.check(1, 1, 0);
  });

  it.each([1, 2])('RF-7/8/15 %i 次失败无新需求即停止，手动恢复', async failures => {
    const test = await monitor();
    await test.start(failures);
    if (failures === 2) {
      test.batch();
      await test.release(true);
      expect(screen.queryByRole('alert')).toBeNull();
    }
    await test.release();
    await waitForReady('error');
    expect(test.query).toHaveBeenCalledTimes(failures);
    expect(await readAllUserData()).toEqual(test.baseline);
    await userEvent.setup().click(screen.getByRole('button', { name: '重试统计读取' }));
    await waitForReady();
    await test.check(failures + 1, failures + 1, failures);
  });

  it.each([0, 1, 2])('RF-1/2/9 真实评分，%i 次中止，分开计数订阅和查询', async failures => {
    const { startRecallSession, rateRecall, getRecallSession } = createRecallSessionService(db, () => FIXED_TIME);
    await seedDictionary([{ word: 'apple' }, { word: 'banana' }]);
    const book = await createWordbook('评分');
    await addWordbookWords(book.id, ['word:v1:apple', 'word:v1:banana']);
    const session = await startRecallSession(book.id);
    if (session?.state !== 'ready') throw new Error('Expected an active recall session');
    const test = await monitor();
    await test.start(failures);
    const rate = (operationId: string) => rateRecall({ sessionId: session.session.id, operationId, rating: 'Easy' });
    await rate(session.current.operationId);
    const first = await readAllUserData();
    expect(first.recallReviews).toMatchObject([{ studyDate: '2028-02-29' }]);
    test.batch();
    if (failures === 2) {
      await test.release(true);
      expect(await readAllUserData()).toEqual(first);
      const next = await getRecallSession(session.session.id);
      if (next.state !== 'ready') throw new Error('Expected second operation');
      await rate(next.current.operationId);
      test.batch();
    }
    const graded = await readAllUserData();
    const count = failures === 2 ? 2 : 1;
    expect(graded.recallReviews).toHaveLength(count);
    await test.release();
    await waitForReady();
    await screen.findByText(new RegExp('新学 ' + count + ' 词 · 复习 0 词 · 拼写 0 词'));
    await test.check(failures + 1, failures ? failures + 1 : 2, failures, graded);
  });
});
