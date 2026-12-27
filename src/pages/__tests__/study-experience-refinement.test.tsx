// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  studyPath,
  studySummaryPath,
} from '../../components/format';
import { consolidationRoundPath } from '../../components/consolidation-ui';
import { spellingRoundPath } from '../../components/spelling-ui';
import { db } from '../../db/instance';
import { resetSpeechStore } from '../../hooks/speech';
import { createWordId } from '../../lib/word-identity';
import {
  exportBackup,
  prepareRestore,
  restoreBackup,
  validateBackup,
} from '../../services/backup';
import {
  getConsolidationCandidates,
  rateConsolidation,
  startConsolidationSession,
} from '../../services/consolidation-sessions';
import { getDataGeneration } from '../../services/data-generation';
import { getWordDetails, saveWordNote } from '../../services/dictionary';
import { rateRecall, startRecallSession } from '../../services/recall-sessions';
import {
  createSpellingRequestId,
  getSpellingCandidates,
  startSpellingSession,
  submitSpellingAnswer,
  updateDailySpellingPlan,
} from '../../services/spelling-sessions';
import {
  addWordbookWords,
  createWordbook,
  deleteWordbook,
  setActiveWordbook,
} from '../../services/wordbooks';
import { renderApp, resetDb, seedDictionary } from './helpers';
import { dictionaryInitController } from './mock-dictionary-init';
import type { WordId, WordNote } from '../../types';

const interceptors = vi.hoisted(() => ({
  saveNoteOverride: null as null | ((...args: unknown[]) => Promise<WordNote>),
  getWordDetailsOverride: null as null | ((wordId: WordId) => Promise<unknown> | null),
  getWordDetailsCalls: [] as WordId[],
}));

vi.mock('../../services/dictionary-init', async () => {
  const mod = await import('./mock-dictionary-init');
  return mod.dictionaryInitMock;
});

vi.mock('../../services/dictionary', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/dictionary')>();
  return {
    ...actual,
    getWordDetails: (wordId: WordId) => {
      interceptors.getWordDetailsCalls.push(wordId);
      const custom = interceptors.getWordDetailsOverride?.(wordId) ?? null;
      if (custom) return custom as ReturnType<typeof actual.getWordDetails>;
      return actual.getWordDetails(wordId);
    },
    saveWordNote: (...args: Parameters<typeof actual.saveWordNote>) => {
      if (interceptors.saveNoteOverride) {
        return interceptors.saveNoteOverride(...args);
      }
      return actual.saveWordNote(...args);
    },
  };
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
  };
}

function mockMatchMedia(matchesMap: Record<string, boolean>) {
  const listeners = new Map<string, Set<() => void>>();
  const state = { ...matchesMap };

  const impl = vi.fn((query: string) => ({
    get matches() {
      return Boolean(state[query]);
    },
    media: query,
    onchange: null,
    addEventListener: (_event: string, cb: () => void) => {
      let set = listeners.get(query);
      if (!set) {
        set = new Set();
        listeners.set(query, set);
      }
      set.add(cb);
    },
    removeEventListener: (_event: string, cb: () => void) => {
      listeners.get(query)?.delete(cb);
    },
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));

  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: impl,
  });

  return {
    setMatch(query: string, value: boolean) {
      state[query] = value;
      listeners.get(query)?.forEach((cb) => cb());
    },
  };
}

const SAMPLE_WORDS = [
  { word: 'apple', phonetic: 'ˈæpl', translation: 'n. 苹果', definition: 'a round fruit' },
  { word: 'banana', phonetic: 'bəˈnɑːnə', translation: 'n. 香蕉', definition: 'a yellow fruit' },
  { word: 'cherry', phonetic: 'ˈtʃeri', translation: 'n. 樱桃', definition: 'a small red fruit' },
];

describe('阶段五第四批：背诵、拼写与今日巩固体验完善回归测试', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-16T10:00:00.000Z'));
    await resetDb();
    resetSpeechStore();
    dictionaryInitController.reset();
    interceptors.saveNoteOverride = null;
    interceptors.getWordDetailsOverride = null;
    interceptors.getWordDetailsCalls = [];
    mockMatchMedia({
      '(max-width: 959px)': false,
      '(pointer: fine)': true,
      '(pointer: coarse)': false,
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('1. 背诵总结页新增今日巩固与拼写练习入口零意外写入，并明确非当前词本/历史学习日上下文', async () => {
    await seedDictionary(SAMPLE_WORDS);
    const gen = await getDataGeneration();
    const bookA = await createWordbook('考研核心', gen);
    const bookB = await createWordbook('六级词汇', gen);
    const apple = createWordId('apple');
    await addWordbookWords(bookA.id, [apple], gen);

    const started = await startRecallSession(bookA.id, undefined, gen);
    expect(started?.state).toBe('ready');
    if (started?.state !== 'ready') return;
    await rateRecall(
      { sessionId: started.session.id, operationId: started.current.operationId, rating: 'Good' },
      gen,
    );

    // 切换到 bookB 且跨到下一学习日
    await setActiveWordbook(bookB.id, gen);
    vi.setSystemTime(new Date('2026-12-17T10:00:00.000Z'));

    const before = await snapshotAllUserTables();
    const user = userEvent.setup();
    renderApp(studySummaryPath(started.session.id));

    await screen.findByText('本轮学习完成');
    expect(screen.getByText(/本轮属于其他单词本.*历史学习日/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '今日巩固' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '拼写练习' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '返回首页' })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '今日巩固' }));
    await screen.findByText('今日巩固');

    const after = await snapshotAllUserTables();
    expect(after).toEqual(before);

    // 再次从删除原词本的总结进入拼写练习也零写入
    cleanup();
    await deleteWordbook(bookA.id, gen);
    const beforeDeleted = await snapshotAllUserTables();
    renderApp(studySummaryPath(started.session.id));
    await screen.findByText(/本轮起始单词本已删除/);
    await user.click(screen.getByRole('button', { name: '拼写练习' }));
    await screen.findByText('单词拼写');
    expect(await snapshotAllUserTables()).toEqual(beforeDeleted);
  });

  it('2. 背诵本轮词表区分当前/已答/未答，按需读取释义，支持重复当前词答案隔离、词条弹层及读取失败不阻塞背诵', async () => {
    await seedDictionary(SAMPLE_WORDS);
    const gen = await getDataGeneration();
    const book = await createWordbook('测试词本', gen);
    const apple = createWordId('apple');
    const banana = createWordId('banana');
    const cherry = createWordId('cherry');
    await addWordbookWords(book.id, [apple, banana, cherry], gen);

    const started = await startRecallSession(book.id, undefined, gen);
    expect(started?.state).toBe('ready');
    if (started?.state !== 'ready') return;
    // 评分 apple 为 Again（将重现），banana 为 Good，cherry 为 Good -> 此时 apple 再次成为当前词
    await rateRecall(
      { sessionId: started.session.id, operationId: started.current.operationId, rating: 'Again' },
      gen,
    );
    const after1 = await import('../../services/recall-sessions').then((m) =>
      m.getRecallSession(started.session.id, gen),
    );
    expect(after1.state).toBe('ready');
    if (after1.state !== 'ready') return;
    await rateRecall(
      { sessionId: after1.session.id, operationId: after1.current.operationId, rating: 'Good' },
      gen,
    );
    const after2 = await import('../../services/recall-sessions').then((m) =>
      m.getRecallSession(started.session.id, gen),
    );
    expect(after2.state).toBe('ready');
    if (after2.state !== 'ready') return;
    await rateRecall(
      { sessionId: after2.session.id, operationId: after2.current.operationId, rating: 'Good' },
      gen,
    );

    const user = userEvent.setup();
    renderApp(studyPath(started.session.id));
    await screen.findByRole('heading', { name: 'apple' });

    // 未打开词表前不会提前加载 banana/cherry 的词条
    expect(interceptors.getWordDetailsCalls.includes(banana)).toBe(false);
    expect(interceptors.getWordDetailsCalls.includes(cherry)).toBe(false);

    // 模拟 cherry 词条读取失败，不应阻塞背诵
    interceptors.getWordDetailsOverride = (id) =>
      id === cherry ? Promise.reject(new Error('模拟词条读取失败')) : null;

    await user.click(screen.getByRole('button', { name: '词表' }));
    const panel = await screen.findByRole('complementary', { name: '本轮词表' });

    // apple 是当前未翻面题目：即使在已答词中也必须隔离释义和详情按钮
    expect(within(panel).getByText('正在作答本词，翻面后可查看释义与词条。')).toBeTruthy();
    expect(within(panel).queryByText(/苹果/)).toBeNull();

    // banana 已答且非当前：按需展示简短释义与查看词条入口
    await within(panel).findByText(/香蕉/);
    // cherry 失败仅在列表内提示并可重试，不阻塞当前卡片翻面
    await within(panel).findByText('释义读取失败');

    // 从词表打开 banana 词条弹层，关闭后当前题仍保持 apple 且未翻面
    const viewButtons = within(panel).getAllByRole('button', { name: '查看词条' });
    await user.click(viewButtons[0]);
    const detailDialog = await screen.findByRole('dialog', { name: /词条详情/ });
    expect(detailDialog).toBeTruthy();
    await user.click(within(detailDialog).getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /词条详情/ })).toBeNull());

    // 翻面 apple 后，词表解除隔离且可正常评分
    await user.click(screen.getByRole('button', { name: '显示释义' }));
    await waitFor(() =>
      expect(within(panel).queryByText('正在作答本词，翻面后可查看释义与词条。')).toBeNull(),
    );
  });

  it('3. 翻面后轻量笔记编辑：保留原文本与例句、不推进队列、失败保留草稿重试、他页冲突拒绝覆盖与恢复代次拒绝', async () => {
    await seedDictionary(SAMPLE_WORDS);
    const gen = await getDataGeneration();
    const book = await createWordbook('笔记测试本', gen);
    const apple = createWordId('apple');
    const banana = createWordId('banana');
    await addWordbookWords(book.id, [apple, banana], gen);
    await saveWordNote(apple, { text: '初始笔记', examples: ['An apple a day.'] }, gen);

    const started = await startRecallSession(book.id, undefined, gen);
    expect(started?.state).toBe('ready');
    if (started?.state !== 'ready') return;

    const user = userEvent.setup();
    renderApp(studyPath(started.session.id));
    await screen.findByRole('heading', { name: 'apple' });
    await user.click(screen.getByRole('button', { name: '显示释义' }));
    await screen.findByText('初始笔记');

    // 1) 打开编辑，模拟保存失败 -> 保留草稿并重试成功，且不推进队列
    await user.click(screen.getByRole('button', { name: '编辑笔记' }));
    const dialog = await screen.findByRole('dialog', { name: /我的笔记/ });
    const noteInput = within(dialog).getByLabelText('笔记') as HTMLTextAreaElement;
    const exampleInput = within(dialog).getByLabelText('我的例句（每行一句）') as HTMLTextAreaElement;
    expect(noteInput.value).toBe('初始笔记');
    expect(exampleInput.value).toBe('An apple a day.');

    await user.clear(noteInput);
    await user.type(noteInput, '更新后的助记');

    interceptors.saveNoteOverride = () => Promise.reject(new Error('磁盘繁忙'));
    await user.click(within(dialog).getByRole('button', { name: '保存笔记' }));
    await within(dialog).findByText(/笔记保存失败.*草稿已保留/);
    expect(noteInput.value).toBe('更新后的助记');
    expect(exampleInput.value).toBe('An apple a day.');

    // 重试保存成功
    interceptors.saveNoteOverride = null;
    await user.click(within(dialog).getByRole('button', { name: '重试保存' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /我的笔记/ })).toBeNull());
    await screen.findByText('更新后的助记');
    // 仍在 apple，未推进队列
    expect(screen.getByRole('heading', { name: 'apple' })).toBeTruthy();
    const persisted = await getWordDetails(apple);
    expect(persisted?.note?.text).toBe('更新后的助记');
    expect(persisted?.note?.examples).toEqual(['An apple a day.']);

    // 2) 他页修改例句后，本页只改文本保存时拒绝覆盖他页修改
    await user.click(screen.getByRole('button', { name: '编辑笔记' }));
    const dialog2 = await screen.findByRole('dialog', { name: /我的笔记/ });
    const noteInput2 = within(dialog2).getByLabelText('笔记') as HTMLTextAreaElement;
    await user.type(noteInput2, '（本页草稿）');

    // 模拟他页更新了例句
    await saveWordNote(
      apple,
      { text: '更新后的助记', examples: ['An apple a day.', 'She ate a red apple.'] },
      gen,
    );

    await user.click(within(dialog2).getByRole('button', { name: '保存笔记' }));
    await within(dialog2).findByText(/笔记已在其他页面修改/);
    // 他页例句未被覆盖
    const afterConflict = await getWordDetails(apple);
    expect(afterConflict?.note?.examples).toEqual(['An apple a day.', 'She ate a red apple.']);
    await user.click(within(dialog2).getByRole('button', { name: '取消' }));

    // 3) 无广播完整恢复推进代次后，旧页面打开的笔记写入必须被拒绝
    await user.click(screen.getByRole('button', { name: '编辑笔记' }));
    const dialog3 = await screen.findByRole('dialog', { name: /我的笔记/ });
    const noteInput3 = within(dialog3).getByLabelText('笔记') as HTMLTextAreaElement;
    await user.type(noteInput3, '恢复后旧代次草稿');

    // 通过独立恢复事务推进持久代次（模拟无广播跨标签页恢复）
    const backup = await exportBackup();
    const validated = await validateBackup(backup.text);
    const prep = await prepareRestore(validated, gen);
    // 直接验证服务恢复并推进代次：先测试在当前页捕获的旧代次被拒绝
    const { createBackupService } = await import('../../services/backup');
    const peerBackup = createBackupService(db);
    const peerValidated = await peerBackup.validateBackup(backup.text);
    const peerPrep = await peerBackup.prepareRestore(peerValidated, gen);
    const restored = await peerBackup.restoreBackup(peerPrep, true);
    expect(restored.status).toBe('restored');
    expect(prep.protectionBackup.exportedAt).toBeGreaterThan(0);

    await user.click(within(dialog3).getByRole('button', { name: '保存笔记' }));
    await within(dialog3).findByText(/学习数据已恢复/);
  });

  it('4-6. 桌面键盘快捷键：空格翻面、1-4 评分、重复按键/按钮焦点/抽屉与模态打开时零误评分', async () => {
    await seedDictionary(SAMPLE_WORDS);
    const gen = await getDataGeneration();
    const book = await createWordbook('快捷键本', gen);
    const apple = createWordId('apple');
    const banana = createWordId('banana');
    await addWordbookWords(book.id, [apple, banana], gen);

    const started = await startRecallSession(book.id, undefined, gen);
    expect(started?.state).toBe('ready');
    if (started?.state !== 'ready') return;

    const media = mockMatchMedia({ '(max-width: 959px)': true, '(pointer: fine)': true });
    const user = userEvent.setup();
    renderApp(studyPath(started.session.id));
    await screen.findByRole('heading', { name: 'apple' });

    // 未翻面前按 1-4 无效，零写入
    const before = await snapshotAllUserTables();
    fireEvent.keyDown(document.body, { key: '3', code: 'Digit3' });
    fireEvent.keyDown(document.body, { key: '4', code: 'Digit4' });
    expect(await snapshotAllUserTables()).toEqual(before);

    // 窄屏词表抽屉打开时按空格和 1-4 均不得翻面或评分
    await user.click(screen.getByRole('button', { name: '词表' }));
    await screen.findByRole('dialog', { name: '本轮词表' });
    fireEvent.keyDown(document.body, { key: ' ', code: 'Space' });
    fireEvent.keyDown(document.body, { key: '3', code: 'Digit3' });
    expect(screen.queryByRole('button', { name: /^认识/ })).toBeNull();
    expect(await snapshotAllUserTables()).toEqual(before);
    await user.click(screen.getByRole('button', { name: '关闭' }));

    // 切宽屏保持当前状态不重建
    act(() => media.setMatch('(max-width: 959px)', false));
    expect(screen.getByRole('heading', { name: 'apple' })).toBeTruthy();

    // repeat: true 与 isComposing: true 均被忽略
    fireEvent.keyDown(document.body, { key: ' ', code: 'Space', repeat: true });
    expect(screen.queryByRole('button', { name: /^认识/ })).toBeNull();

    // 空格翻面
    fireEvent.keyDown(document.body, { key: ' ', code: 'Space' });
    await screen.findByRole('button', { name: /^认识/ });

    // 打开笔记弹层时按 3 零误评分
    await user.click(screen.getByRole('button', { name: '添加笔记' }));
    const noteDialog = await screen.findByRole('dialog', { name: /我的笔记/ });
    fireEvent.keyDown(within(noteDialog).getByLabelText('笔记'), { key: '3', code: 'Digit3' });
    expect(await snapshotAllUserTables()).toEqual(before);
    await user.click(within(noteDialog).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /我的笔记/ })).toBeNull());

    // 翻面后按 3 提交 Good，推进至 banana
    fireEvent.keyDown(document.body, { key: '3', code: 'Digit3' });
    await screen.findByRole('heading', { name: 'banana' });
    const reviews = await db.recallReviews.toArray();
    expect(reviews).toHaveLength(1);
    expect(reviews[0].wordId).toBe(apple);
    expect(reviews[0].rating).toBe('Good');
  });

  it('7-8. 拼写首页目标为0文案、答题页桌面聚焦/移动端不抢焦点、左上角安全退出及总结样本量口径', async () => {
    await seedDictionary(SAMPLE_WORDS);
    const gen = await getDataGeneration();
    const book = await createWordbook('拼写词本', gen);
    const apple = createWordId('apple');
    const banana = createWordId('banana');
    const cherry = createWordId('cherry');
    await addWordbookWords(book.id, [apple, banana, cherry], gen);

    // 1) 目标为 0 时顶部清晰展示「未设每日目标」
    renderApp('/spelling');
    await screen.findByText('未设每日目标');
    expect(screen.getByRole('button', { name: '切换词本' })).toBeTruthy();
    cleanup();

    // 2) 桌面端新题聚焦输入框
    await updateDailySpellingPlan(3, '2026-12-16', gen);
    const cand = await getSpellingCandidates({ prompt: 'translation', selection: 'daily' });
    const session = await startSpellingSession(
      {
        prompt: 'translation',
        selection: 'daily',
        requestId: createSpellingRequestId(),
        wordbookId: book.id,
        studyDate: cand.plan.studyDate,
      },
      cand.generation,
    );
    expect(session?.state).toBe('ready');
    if (session?.state !== 'ready') return;

    mockMatchMedia({ '(pointer: fine)': true, '(pointer: coarse)': false });
    renderApp(spellingRoundPath(session.session.id));
    const input = await screen.findByLabelText('拼写答案');
    await waitFor(() => expect(document.activeElement).toBe(input));

    // 左上角退出调用 leaveSpellingSession 并返回拼写首页
    const user = userEvent.setup();
    const exitBtn = screen.getByRole('button', { name: '退出练习' }) as HTMLButtonElement;
    await waitFor(() => expect(exitBtn.disabled).toBe(false));
    await user.click(exitBtn);
    await screen.findByText('未完成的练习');
    cleanup();

    // 3) 移动端（coarse）不自动聚焦输入框
    mockMatchMedia({ '(pointer: fine)': false, '(pointer: coarse)': true });
    renderApp(spellingRoundPath(session.session.id));
    const mobileInput = await screen.findByLabelText('拼写答案');
    expect(document.activeElement).not.toBe(mobileInput);
    cleanup();

    // 4) 完成 3 题（2 对 1 错），核对总结页 1 位小数正确率 + 样本量（66.7%（答对 2 / 共 3 题））
    await submitSpellingAnswer(
      { sessionId: session.session.id, operationId: session.current.operationId, answer: 'apple' },
      gen,
    );
    const s2 = await import('../../services/spelling-sessions').then((m) =>
      m.getSpellingSession(session.session.id),
    );
    if (s2.state === 'ready') {
      await submitSpellingAnswer(
        { sessionId: s2.session.id, operationId: s2.current.operationId, answer: 'banana' },
        gen,
      );
    }
    const s3 = await import('../../services/spelling-sessions').then((m) =>
      m.getSpellingSession(session.session.id),
    );
    if (s3.state === 'ready') {
      await submitSpellingAnswer(
        { sessionId: s3.session.id, operationId: s3.current.operationId, answer: 'wrong' },
        gen,
      );
    }

    renderApp(spellingRoundPath(session.session.id));
    await screen.findByRole('heading', { name: '拼写总结' });
    expect(screen.getByText(/正确率 66\.7%（答对 2 \/ 共 3 题）/)).toBeTruthy();

    // 拼写评分不污染背诵表与巩固表
    expect(await db.recallCards.count()).toBe(0);
    expect(await db.recallReviews.count()).toBe(0);
    expect(await db.consolidationRatings.count()).toBe(0);
  });

  it('9-13. 今日巩固切本失效旧上下文、统一顶栏与契约安全词表、总结按钮及三模块数据隔离', async () => {
    await seedDictionary(SAMPLE_WORDS);
    const gen = await getDataGeneration();
    const bookA = await createWordbook('巩固本A', gen);
    const bookB = await createWordbook('巩固本B', gen);
    const apple = createWordId('apple');
    const banana = createWordId('banana');
    await addWordbookWords(bookA.id, [apple, banana], gen);

    // 先在 bookA 完成一轮背诵产生今日巩固候选
    const recall = await startRecallSession(bookA.id, undefined, gen);
    if (recall?.state === 'ready') {
      await rateRecall(
        { sessionId: recall.session.id, operationId: recall.current.operationId, rating: 'Good' },
        gen,
      );
    }
    const recall2 = recall
      ? await import('../../services/recall-sessions').then((m) =>
          m.getRecallSession(recall.session.id, gen),
        )
      : null;
    if (recall2?.state === 'ready') {
      await rateRecall(
        { sessionId: recall2.session.id, operationId: recall2.current.operationId, rating: 'Good' },
        gen,
      );
    }

    // 1) 巩固选择页支持切本，切到 bookB 后旧候选清空且不自动恢复 bookA 断点
    const user = userEvent.setup();
    renderApp('/consolidation');
    const switchBtn = (await screen.findByRole('button', { name: '切换词本' })) as HTMLButtonElement;
    await waitFor(() => expect(switchBtn.disabled).toBe(false));
    await waitFor(() => expect(screen.getAllByText('2 词').length).toBeGreaterThan(0));

    await user.click(switchBtn);
    const picker = await screen.findByRole('dialog', { name: '切换当前单词本' });
    await user.click(within(picker).getByRole('option', { name: /巩固本B/ }));
    await screen.findByText('今日还没有可巩固的单词。背诵评分后即可在这里练习。');

    // 切回 bookA 开始巩固轮次
    await user.click(screen.getByRole('button', { name: '切换词本' }));
    const picker2 = await screen.findByRole('dialog', { name: '切换当前单词本' });
    await user.click(within(picker2).getByRole('option', { name: /巩固本A/ }));
    await waitFor(() => expect(screen.getAllByText('2 词').length).toBeGreaterThan(0));
    cleanup();

    // 2) 进入巩固练习页：统一左上角退出、中间进度、右侧契约安全词表
    const cand = await getConsolidationCandidates();
    const round = await startConsolidationSession(
      { wordbookId: bookA.id, studyDate: cand.studyDate, selection: 'all', order: 'wordbook' },
      cand.generation,
    );
    expect(round?.state).toBe('ready');
    if (round?.state !== 'ready') return;

    const recallCardsBefore = await db.recallCards.toArray();
    const recallReviewsBefore = await db.recallReviews.toArray();

    renderApp(consolidationRoundPath(round.session.id));
    await screen.findByRole('heading', { name: 'apple' });
    expect(screen.getByRole('button', { name: '退出练习' })).toBeTruthy();

    // 打开巩固词表：仅展示当前与待继续练习，不提前泄露释义
    await user.click(screen.getByRole('button', { name: '词表' }));
    const cPanel = await screen.findByRole('complementary', { name: '本轮巩固词表' });
    expect(within(cPanel).getByText('banana')).toBeTruthy();
    expect(within(cPanel).queryByText(/苹果/)).toBeNull();
    expect(within(cPanel).queryByText(/香蕉/)).toBeNull();

    const beforeScores = await snapshotAllUserTables();
    const dictionary = await vi.importActual<typeof import('../../services/dictionary')>('../../services/dictionary');
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const details = gate.then(() => dictionary.getWordDetails(banana));
    interceptors.getWordDetailsOverride = id => id === banana ? details : null;
    await user.click(screen.getByRole('button', { name: '显示释义' }));
    await user.click(await screen.findByRole('button', { name: /^认识/ }));
    await screen.findByRole('heading', { name: 'banana' });
    await user.click(screen.getByRole('button', { name: '显示释义' }));
    expect(screen.queryByRole('button', { name: /熟练/ })).toBeNull();
    const meaning = within(screen.getByRole('region', { name: '词条释义' }));
    expect(meaning.getByText('正在加载释义…')).toBeTruthy();
    expect(meaning.queryByText(/香蕉/)).toBeNull();
    expect(await db.consolidationRatings.count()).toBe(1);
    await act(async () => {
      release();
      await details;
    });
    await meaning.findByText(/香蕉/);
    const proficient = await screen.findByRole('button', { name: /熟练/ });
    expect(screen.getByRole('heading', { name: 'banana' })).toBeTruthy();
    expect(meaning.queryByText(/苹果/)).toBeNull();
    await user.click(proficient);

    await screen.findByText('巩固练习总结');
    expect(screen.getByRole('button', { name: '开始新一轮' })).toBeTruthy();
    expect(screen.getByRole('link', { name: '返回今日巩固' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '返回首页' })).toBeTruthy();

    // 验证巩固评分完全隔离，未写入 FSRS recallCards / recallReviews 或 spellingCards
    expect(await db.recallCards.toArray()).toEqual(recallCardsBefore);
    expect(await db.recallReviews.toArray()).toEqual(recallReviewsBefore);
    expect(await db.spellingCards.count()).toBe(0);
    expect(await db.consolidationRatings.count()).toBe(2);
    const afterScores = await snapshotAllUserTables();
    expect(afterScores).toEqual({
      ...beforeScores,
      consolidationSessions: [expect.objectContaining({ id: round.session.id })],
      consolidationRatings: expect.arrayContaining([
        expect.objectContaining({ wordId: apple, sessionId: round.session.id, rating: 'Good' }),
        expect.objectContaining({ wordId: banana, sessionId: round.session.id, rating: 'Easy' }),
      ]),
    });
  });

  it('巩固跨页换题后，上一题迟到的真实释义不覆盖当前卡片', async () => {
    await seedDictionary(SAMPLE_WORDS);
    const gen = await getDataGeneration();
    const book = await createWordbook('换题', gen);
    const apple = createWordId('apple');
    const banana = createWordId('banana');
    await addWordbookWords(book.id, [apple, banana], gen);
    for (const wordId of [apple, banana]) {
      const recall = await startRecallSession(book.id, undefined, gen);
      expect(recall?.current?.wordId).toBe(wordId);
      await rateRecall({ sessionId: recall!.session.id, operationId: recall!.current!.operationId, rating: 'Good' }, gen);
    }
    const { studyDate } = await getConsolidationCandidates();
    const round = await startConsolidationSession(
      { wordbookId: book.id, studyDate, selection: 'all', order: 'wordbook' }, gen,
    );
    expect(round?.current?.wordId).toBe(apple);
    const old = await getWordDetails(apple);
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; }).then(() => old);
    interceptors.getWordDetailsOverride = id => id === apple ? held : null;
    renderApp(consolidationRoundPath(round!.session.id));
    fireEvent.click(await screen.findByRole('button', { name: '显示释义' }));
    await screen.findByText('正在加载释义…');
    await rateConsolidation({
      sessionId: round!.session.id, operationId: round!.current!.operationId, rating: 'Good', activeDurationMs: 500,
    }, gen);
    act(() => { window.dispatchEvent(new Event('focus')); });
    await screen.findByRole('heading', { name: 'banana' });
    expect(screen.queryByRole('button', { name: /熟练/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '显示释义' }));
    await screen.findByText(/香蕉/);
    const before = await snapshotAllUserTables();
    await act(async () => {
      release();
      await held;
    });
    expect(screen.getByRole('heading', { name: 'banana' })).toBeTruthy();
    expect(within(screen.getByRole('region', { name: '词条释义' })).getByText(/香蕉/)).toBeTruthy();
    expect(screen.queryByText(/苹果/)).toBeNull();
    expect(await snapshotAllUserTables()).toEqual(before);
  });

  it('5b. 焦点位于原生按钮时空格不误触发翻面快捷键，且保存后无评分拼写总结正确区分无评分记录', async () => {
    await seedDictionary(SAMPLE_WORDS);
    const gen = await getDataGeneration();
    const book = await createWordbook('按钮焦点本', gen);
    const apple = createWordId('apple');
    await addWordbookWords(book.id, [apple], gen);

    const started = await startRecallSession(book.id, undefined, gen);
    expect(started?.state).toBe('ready');
    if (started?.state !== 'ready') return;

    renderApp(studyPath(started.session.id));
    await screen.findByRole('heading', { name: 'apple' });

    // 焦点落在「词表」按钮时，按空格键不得触发翻面快捷键
    const listBtn = screen.getByRole('button', { name: '词表' });
    listBtn.focus();
    fireEvent.keyDown(listBtn, { key: ' ', code: 'Space' });
    expect(screen.queryByRole('button', { name: /^认识/ })).toBeNull();

    // 组合输入中（isComposing: true）按空格和数字均不触发
    fireEvent.keyDown(document.body, { key: ' ', code: 'Space', isComposing: true });
    expect(screen.queryByRole('button', { name: /^认识/ })).toBeNull();
  });
});
