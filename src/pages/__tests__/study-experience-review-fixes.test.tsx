// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spellingRoundPath } from '../../components/spelling-ui';
import { studyPath, studySummaryPath } from '../../components/format';
import { consolidationRoundPath } from '../../components/consolidation-ui';
import buttonStyles from '../../components/Button.module.css';
import { db } from '../../db/instance';
import { resetSpeechStore } from '../../hooks/speech';
import { createWordId } from '../../lib/word-identity';
import { createBackupService, exportBackup } from '../../services/backup';
import {
  getConsolidationCandidates,
  startConsolidationSession,
} from '../../services/consolidation-sessions';
import { getDataGeneration } from '../../services/data-generation';
import { getWordDetails, saveWordNote } from '../../services/dictionary';
import { rateRecall, startRecallSession } from '../../services/recall-sessions';
import { getSettings, updateSettings } from '../../services/settings';
import {
  createSpellingRequestId,
  startSpellingSession,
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
import type { AppSettings, WordbookId, WordId } from '../../types';

const interceptors = vi.hoisted(() => ({
  getWordDetailsOverride: null as null | ((wordId: WordId) => Promise<unknown> | null),
  deleteWordNoteCount: 0,
  saveWordNoteCount: 0,
  getDataGenerationOverride: null as null | (() => Promise<number>),
  setActiveWordbookOverride: null as null | ((id: WordbookId) => Promise<unknown> | null),
  getConsolidationCandidatesOverride: null as null | (() => Promise<unknown> | null),
  consolidationCandidatesCount: 0,
  startConsolidationOverride: null as null | ((input: unknown, gen: unknown, reqId?: string) => Promise<unknown> | null),
  consolidationRequestIds: [] as Array<string | undefined>,
  getSpellingCandidatesOverride: null as null | ((options: unknown) => Promise<unknown> | null),
  spellingCandidatesCount: 0,
  startSpellingOverride: null as null | ((input: { requestId: string }, gen: unknown) => Promise<unknown> | null),
  spellingRequestIds: [] as string[],
  resumeSpellingOverride: null as null | ((id: string, gen: unknown) => Promise<unknown> | null),
  resumeSpellingCount: 0,
  getSpellingHintOverride: null as null | (() => Promise<unknown> | null),
  subscribeSettingsOverride: null as null | ((next: (settings: AppSettings) => void, error: (reason: unknown) => void) => () => void),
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
      const custom = interceptors.getWordDetailsOverride?.(wordId) ?? null;
      if (custom) return custom as ReturnType<typeof actual.getWordDetails>;
      return actual.getWordDetails(wordId);
    },
    saveWordNote: (...args: Parameters<typeof actual.saveWordNote>) => {
      interceptors.saveWordNoteCount += 1;
      return actual.saveWordNote(...args);
    },
    deleteWordNote: (...args: Parameters<typeof actual.deleteWordNote>) => {
      interceptors.deleteWordNoteCount += 1;
      return actual.deleteWordNote(...args);
    },
  };
});

vi.mock('../../services/data-generation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/data-generation')>();
  return {
    ...actual,
    getDataGeneration: () => {
      if (interceptors.getDataGenerationOverride) {
        return interceptors.getDataGenerationOverride();
      }
      return actual.getDataGeneration();
    },
  };
});

vi.mock('../../services/wordbooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/wordbooks')>();
  return {
    ...actual,
    setActiveWordbook: (id: WordbookId, gen?: number) => {
      const custom = interceptors.setActiveWordbookOverride?.(id) ?? null;
      if (custom) return custom as ReturnType<typeof actual.setActiveWordbook>;
      return actual.setActiveWordbook(id, gen);
    },
  };
});

vi.mock('../../services/settings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/settings')>();
  return {
    ...actual,
    subscribeSettings: (
      next: Parameters<typeof actual.subscribeSettings>[0],
      error: Parameters<typeof actual.subscribeSettings>[1],
    ) => {
      if (interceptors.subscribeSettingsOverride) {
        return interceptors.subscribeSettingsOverride(next, error);
      }
      return actual.subscribeSettings(next, error);
    },
  };
});

vi.mock('../../services/consolidation-sessions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/consolidation-sessions')>();
  return {
    ...actual,
    getConsolidationCandidates: (...args: Parameters<typeof actual.getConsolidationCandidates>) => {
      interceptors.consolidationCandidatesCount += 1;
      const custom = interceptors.getConsolidationCandidatesOverride?.() ?? null;
      if (custom) return custom as ReturnType<typeof actual.getConsolidationCandidates>;
      return actual.getConsolidationCandidates(...args);
    },
    startConsolidationSession: (
      input: Parameters<typeof actual.startConsolidationSession>[0],
      gen: Parameters<typeof actual.startConsolidationSession>[1],
      requestId?: string,
    ) => {
      interceptors.consolidationRequestIds.push(requestId);
      const custom = interceptors.startConsolidationOverride?.(input, gen, requestId) ?? null;
      if (custom) return custom as ReturnType<typeof actual.startConsolidationSession>;
      return actual.startConsolidationSession(input, gen, requestId);
    },
  };
});

vi.mock('../../services/spelling-sessions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/spelling-sessions')>();
  return {
    ...actual,
    getSpellingCandidates: (...args: Parameters<typeof actual.getSpellingCandidates>) => {
      interceptors.spellingCandidatesCount += 1;
      const custom = interceptors.getSpellingCandidatesOverride?.(args[0]) ?? null;
      if (custom) return custom as ReturnType<typeof actual.getSpellingCandidates>;
      return actual.getSpellingCandidates(...args);
    },
    startSpellingSession: (
      input: Parameters<typeof actual.startSpellingSession>[0],
      gen: Parameters<typeof actual.startSpellingSession>[1],
    ) => {
      interceptors.spellingRequestIds.push(input.requestId);
      const custom = interceptors.startSpellingOverride?.(input, gen) ?? null;
      if (custom) return custom as ReturnType<typeof actual.startSpellingSession>;
      return actual.startSpellingSession(input, gen);
    },
    resumeSpellingSession: (
      id: Parameters<typeof actual.resumeSpellingSession>[0],
      gen: Parameters<typeof actual.resumeSpellingSession>[1],
    ) => {
      interceptors.resumeSpellingCount += 1;
      const custom = interceptors.resumeSpellingOverride?.(id, gen) ?? null;
      if (custom) return custom as ReturnType<typeof actual.resumeSpellingSession>;
      return actual.resumeSpellingSession(id, gen);
    },
    getSpellingHint: (...args: Parameters<typeof actual.getSpellingHint>) => {
      const custom = interceptors.getSpellingHintOverride?.() ?? null;
      if (custom) return custom as ReturnType<typeof actual.getSpellingHint>;
      return actual.getSpellingHint(...args);
    },
  };
});

const SAMPLE_WORDS = [
  { word: 'apple', phonetic: 'ˈæpl', translation: 'n. 苹果', definition: 'a round fruit' },
  { word: 'banana', phonetic: 'bəˈnɑːnə', translation: 'n. 香蕉', definition: 'a yellow fruit' },
  { word: 'cherry', phonetic: 'ˈtʃeri', translation: 'n. 樱桃', definition: 'a small red fruit' },
];

function mockDesktopMedia() {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn((query: string) => ({
      matches: query === '(pointer: fine)',
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })),
  });
}

async function performNoBroadcastRestore(expectedGen: number, mutateAfterRestore?: (newGen: number) => Promise<void>) {
  const backup = await exportBackup();
  const peer = createBackupService(db);
  const validated = await peer.validateBackup(backup.text);
  const prep = await peer.prepareRestore(validated, expectedGen);
  const restored = await peer.restoreBackup(prep, true);
  expect(restored.status).toBe('restored');
  const nextGen = await getDataGeneration();
  expect(nextGen).toBeGreaterThan(expectedGen);
  if (mutateAfterRestore) {
    await mutateAfterRestore(nextGen);
  }
  return nextGen;
}

async function snapshot13TablesAndGeneration() {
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
  const tables = {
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
  expect(Object.keys(tables)).toHaveLength(13);
  return { generation, tables };
}

describe('PR #21 独立审查定向修复回归测试（CE-1 至 CE-5、P3-2、P3-3、NB-2/2b/3/3b/5）', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-16T10:00:00.000Z'));
    await resetDb();
    resetSpeechStore();
    dictionaryInitController.reset();
    interceptors.getWordDetailsOverride = null;
    interceptors.deleteWordNoteCount = 0;
    interceptors.saveWordNoteCount = 0;
    interceptors.getDataGenerationOverride = null;
    interceptors.setActiveWordbookOverride = null;
    interceptors.getConsolidationCandidatesOverride = null;
    interceptors.consolidationCandidatesCount = 0;
    interceptors.startConsolidationOverride = null;
    interceptors.consolidationRequestIds = [];
    interceptors.getSpellingCandidatesOverride = null;
    interceptors.spellingCandidatesCount = 0;
    interceptors.startSpellingOverride = null;
    interceptors.spellingRequestIds = [];
    interceptors.resumeSpellingOverride = null;
    interceptors.resumeSpellingCount = 0;
    interceptors.getSpellingHintOverride = null;
    interceptors.subscribeSettingsOverride = null;
    mockDesktopMedia();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('CE-1 (P2-1)：笔记删除冲突后重读失败不伪造空笔记、保留父卡片与草稿、只读重试不重复执行删除', async () => {
    await seedDictionary(SAMPLE_WORDS);
    const gen = await getDataGeneration();
    const book = await createWordbook('笔记冲突本', gen);
    const apple = createWordId('apple');
    await addWordbookWords(book.id, [apple], gen);
    await saveWordNote(apple, { text: '原笔记内容', examples: ['Original example.'] }, gen);

    const started = await startRecallSession(book.id, undefined, gen);
    expect(started?.state).toBe('ready');
    if (started?.state !== 'ready') return;

    const user = userEvent.setup();
    renderApp(studyPath(started.session.id));
    await screen.findByRole('heading', { name: 'apple' });
    await user.click(screen.getByRole('button', { name: '显示释义' }));
    await screen.findByText('原笔记内容');

    // 打开轻量笔记并清空全部内容准备删除
    await user.click(screen.getByRole('button', { name: '编辑笔记' }));
    const dialog = await screen.findByRole('dialog', { name: /我的笔记/ });
    const noteInput = within(dialog).getByLabelText('笔记') as HTMLTextAreaElement;
    const exInput = within(dialog).getByLabelText('我的例句（每行一句）') as HTMLTextAreaElement;
    await user.clear(noteInput);
    await user.clear(exInput);

    // 另一标签页修改笔记导致 deleteWordNote 返回 false，同时模拟随后的重读失败
    await saveWordNote(apple, { text: '他页新增内容', examples: ['Peer example.'] }, gen);
    interceptors.getWordDetailsOverride = () => Promise.reject(new Error('IndexedDB 临时读取失败'));
    interceptors.deleteWordNoteCount = 0;

    await user.click(within(dialog).getByRole('button', { name: '保存笔记' }));
    await within(dialog).findByText(/本次删除未生效，且重新读取最新笔记失败/);

    // 断言：绝不伪造空笔记，父卡片仍展示原笔记，无「加载最新笔记」，仅提供只读「重新读取最新笔记」
    expect(interceptors.deleteWordNoteCount).toBe(1);
    expect(screen.getByText('原笔记内容')).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: '加载最新笔记' })).toBeNull();
    const retryReadBtn = within(dialog).getByRole('button', { name: '重新读取最新笔记' });
    expect(retryReadBtn).toBeTruthy();

    // 点击只读重试读取 -> 成功后更新父卡片并允许用户主动加载最新笔记，且不重复调用 deleteWordNote
    interceptors.getWordDetailsOverride = null;
    await user.click(retryReadBtn);
    await within(dialog).findByRole('button', { name: '加载最新笔记' });
    expect(interceptors.deleteWordNoteCount).toBe(1);
    expect(screen.getByText('他页新增内容')).toBeTruthy();

    // 用户主动加载最新笔记
    await user.click(within(dialog).getByRole('button', { name: '加载最新笔记' }));
    expect(noteInput.value).toBe('他页新增内容');
    expect(exInput.value).toBe('Peer example.');

    // 场景 B：删除冲突后重读返回 null（他页已删除笔记）-> 明确区分「已被删除」与读取失败
    await user.clear(noteInput);
    await user.clear(exInput);
    const { deleteWordNote } = await import('../../services/dictionary');
    // 他页已修改为新内容后又删除 -> 当前库中已无笔记；再模拟先冲突后重试读到 null
    await saveWordNote(apple, { text: '临时内容', examples: [] }, gen);
    interceptors.getWordDetailsOverride = () => Promise.reject(new Error('临时读错'));
    await user.click(within(dialog).getByRole('button', { name: '保存笔记' }));
    await within(dialog).findByRole('button', { name: '重新读取最新笔记' });
    // 重试前他页删除笔记，然后重试读取成功返回 null
    await deleteWordNote(apple, undefined, gen);
    interceptors.getWordDetailsOverride = null;
    await user.click(within(dialog).getByRole('button', { name: '重新读取最新笔记' }));
    await within(dialog).findByText(/已在其他页面被删除/);
    await user.click(within(dialog).getByRole('button', { name: '加载最新笔记' }));
    expect(noteInput.value).toBe('');
  });

  it('CE-2 (P2-2)：无广播完整恢复后代次优先于笔记冲突（含内容不同/相同/已删除及代次读取失败），不污染旧卡片', async () => {
    await seedDictionary(SAMPLE_WORDS);
    const gen = await getDataGeneration();
    const book = await createWordbook('恢复代次本', gen);
    const apple = createWordId('apple');
    await addWordbookWords(book.id, [apple], gen);
    await saveWordNote(apple, { text: '恢复前旧笔记', examples: ['Old ex.'] }, gen);

    const started = await startRecallSession(book.id, undefined, gen);
    expect(started?.state).toBe('ready');
    if (started?.state !== 'ready') return;

    // 场景 A：无广播恢复后新代次笔记内容与旧卡片不同 -> 必须报代次失效，不得把新代次笔记刷入旧卡片
    const user = userEvent.setup();
    renderApp(studyPath(started.session.id));
    await screen.findByRole('heading', { name: 'apple' });
    await user.click(screen.getByRole('button', { name: '显示释义' }));
    await screen.findByText('恢复前旧笔记');

    await user.click(screen.getByRole('button', { name: '编辑笔记' }));
    const dialog = await screen.findByRole('dialog', { name: /我的笔记/ });
    const noteInput = within(dialog).getByLabelText('笔记') as HTMLTextAreaElement;
    await user.type(noteInput, '草稿');

    const gen2 = await performNoBroadcastRestore(gen, async (newGen) => {
      await saveWordNote(apple, { text: '新代次恢复后的不同笔记', examples: ['New gen ex.'] }, newGen);
    });

    interceptors.saveWordNoteCount = 0;
    await user.click(within(dialog).getByRole('button', { name: '保存笔记' }));
    await within(dialog).findByText(/学习数据已恢复/);
    expect(interceptors.saveWordNoteCount).toBe(0);
    // 禁止将新代次笔记刷入旧代次卡片
    expect(screen.getByText('恢复前旧笔记')).toBeTruthy();
    expect(screen.queryByText('新代次恢复后的不同笔记')).toBeNull();
    expect(within(dialog).queryByRole('button', { name: '加载最新笔记' })).toBeNull();
    cleanup();

    // 场景 B：无广播恢复后笔记内容完全相同 -> 写前复核 getDataGeneration() 仍立即拦截，零写入
    const started2 = await startRecallSession(book.id, undefined, gen2);
    expect(started2?.state).toBe('ready');
    if (started2?.state !== 'ready') return;

    renderApp(studyPath(started2.session.id));
    await screen.findByRole('heading', { name: 'apple' });
    await user.click(screen.getByRole('button', { name: '显示释义' }));
    await screen.findByText('新代次恢复后的不同笔记');

    await user.click(screen.getByRole('button', { name: '编辑笔记' }));
    const dialog2 = await screen.findByRole('dialog', { name: /我的笔记/ });
    await user.type(within(dialog2).getByLabelText('笔记'), '同内容恢复测试');

    // 无广播恢复但不改动笔记内容
    const gen3 = await performNoBroadcastRestore(gen2);
    interceptors.saveWordNoteCount = 0;
    await user.click(within(dialog2).getByRole('button', { name: '保存笔记' }));
    await within(dialog2).findByText(/学习数据已恢复/);
    expect(interceptors.saveWordNoteCount).toBe(0);
    cleanup();

    // 场景 C：无广播恢复后新代次笔记已被删除（null）-> 必须报代次失效，不得把旧卡片笔记清空
    const started3 = await startRecallSession(book.id, undefined, gen3);
    expect(started3?.state).toBe('ready');
    if (started3?.state !== 'ready') return;

    renderApp(studyPath(started3.session.id));
    await screen.findByRole('heading', { name: 'apple' });
    await user.click(screen.getByRole('button', { name: '显示释义' }));
    await screen.findByText('新代次恢复后的不同笔记');

    await user.click(screen.getByRole('button', { name: '编辑笔记' }));
    const dialogDel = await screen.findByRole('dialog', { name: /我的笔记/ });
    await user.type(within(dialogDel).getByLabelText('笔记'), '恢复删笔记草稿');

    const gen4 = await performNoBroadcastRestore(gen3, async (newGen) => {
      const { deleteWordNote } = await import('../../services/dictionary');
      await deleteWordNote(apple, undefined, newGen);
    });
    interceptors.saveWordNoteCount = 0;
    await user.click(within(dialogDel).getByRole('button', { name: '保存笔记' }));
    await within(dialogDel).findByText(/学习数据已恢复/);
    expect(interceptors.saveWordNoteCount).toBe(0);
    expect(screen.getByText('新代次恢复后的不同笔记')).toBeTruthy();
    cleanup();

    // 场景 D：getDataGeneration() 读取失败 -> 不继续写入也不调用 onConflictRefresh，保留草稿可重试
    await saveWordNote(apple, { text: '恢复前保留展示', examples: [] }, gen4);
    const started4 = await startRecallSession(book.id, undefined, gen4);
    expect(started4?.state).toBe('ready');
    if (started4?.state !== 'ready') return;

    renderApp(studyPath(started4.session.id));
    await screen.findByRole('heading', { name: 'apple' });
    await user.click(screen.getByRole('button', { name: '显示释义' }));
    await user.click(screen.getByRole('button', { name: '编辑笔记' }));
    const dialog3 = await screen.findByRole('dialog', { name: /我的笔记/ });
    const noteInput3 = within(dialog3).getByLabelText('笔记') as HTMLTextAreaElement;
    await user.type(noteInput3, '代次读失败草稿');

    interceptors.getDataGenerationOverride = () => Promise.reject(new Error('代次读取超时'));
    interceptors.saveWordNoteCount = 0;
    await user.click(within(dialog3).getByRole('button', { name: '保存笔记' }));
    await within(dialog3).findByText(/无法核对最新笔记.*草稿已保留/);
    expect(interceptors.saveWordNoteCount).toBe(0);
    expect(noteInput3.value).toContain('代次读失败草稿');
    expect((await getWordDetails(apple))?.note?.text).toBe('恢复前保留展示');
  });

  it('CE-3 (P1-1)：今日巩固切本写失败、目标/当前本同时被删及重读失败后关闭选择器均保持可操作界面', async () => {
    await seedDictionary(SAMPLE_WORDS);
    const gen = await getDataGeneration();
    const bookA = await createWordbook('巩固源本', gen);
    const bookB = await createWordbook('巩固目标本', gen);
    const apple = createWordId('apple');
    await addWordbookWords(bookA.id, [apple], gen);

    const recall = await startRecallSession(bookA.id, undefined, gen);
    if (recall?.state === 'ready') {
      await rateRecall(
        { sessionId: recall.session.id, operationId: recall.current.operationId, rating: 'Good' },
        gen,
      );
    }

    const user = userEvent.setup();
    renderApp('/consolidation');
    const switchBtn = (await screen.findByRole('button', { name: '切换词本' })) as HTMLButtonElement;
    expect(switchBtn.textContent).toContain('巩固源本');

    // 1) 存储写失败 -> 关闭选择器后仍停留在可信原词本界面，非空白死页
    await user.click(switchBtn);
    const picker1 = await screen.findByRole('dialog', { name: '切换当前单词本' });
    interceptors.setActiveWordbookOverride = () => Promise.reject(new Error('存储写入拒绝'));
    await user.click(within(picker1).getByRole('option', { name: /巩固目标本/ }));
    await within(picker1).findByRole('alert');
    await user.click(within(picker1).getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '切换当前单词本' })).toBeNull());

    expect(screen.getByRole('button', { name: '切换词本' }).textContent).toContain('巩固源本');
    expect(screen.getByRole('button', { name: '开始练习' })).toBeTruthy();

    // 2) 切本失败且随后重读也失败 -> 展示明确错误与「重新读取」按钮，绝不出现空白状态
    await user.click(screen.getByRole('button', { name: '切换词本' }));
    const picker2 = await screen.findByRole('dialog', { name: '切换当前单词本' });
    interceptors.getConsolidationCandidatesOverride = () => Promise.reject(new Error('重读数据库异常'));
    await user.click(within(picker2).getByRole('option', { name: /巩固目标本/ }));
    await within(picker2).findByRole('alert');
    await user.click(within(picker2).getByRole('button', { name: '关闭' }));
    await screen.findByText(/操作失败，请稍后重试/);
    expect(screen.getByRole('button', { name: '重新读取' })).toBeTruthy();

    // 恢复正常读取后点重新读取恢复界面
    interceptors.setActiveWordbookOverride = null;
    interceptors.getConsolidationCandidatesOverride = null;
    await user.click(screen.getByRole('button', { name: '重新读取' }));
    await screen.findByRole('button', { name: '开始练习' });

    // 3) 目标词本与当前词本同时被他页删除 -> 切本失败后关闭选择器显示明确无词本提示与可操作入口
    await user.click(screen.getByRole('button', { name: '切换词本' }));
    const picker3 = await screen.findByRole('dialog', { name: '切换当前单词本' });
    await deleteWordbook(bookB.id, gen);
    await deleteWordbook(bookA.id, gen);
    await user.click(within(picker3).getByRole('option', { name: /巩固目标本/ }));
    await within(picker3).findByRole('alert');
    await user.click(within(picker3).getByRole('button', { name: '关闭' }));
    await screen.findByText(/当前没有可用的单词本/);
    expect(screen.getByRole('button', { name: '重新读取' })).toBeTruthy();
  });

  it('CE-4 (P2-3)：今日巩固跨页切本失效旧重试与迟到旧启动，同上下文重试保持原 requestId 幂等性', async () => {
    await seedDictionary(SAMPLE_WORDS);
    const gen = await getDataGeneration();
    const bookA = await createWordbook('巩固A', gen);
    const bookB = await createWordbook('巩固B', gen);
    const apple = createWordId('apple');
    const banana = createWordId('banana');
    await addWordbookWords(bookA.id, [apple], gen);
    await addWordbookWords(bookB.id, [banana], gen);

    // bookA 和 bookB 均产生今日背诵记录
    const rA = await startRecallSession(bookA.id, undefined, gen);
    if (rA?.state === 'ready') {
      await rateRecall({ sessionId: rA.session.id, operationId: rA.current.operationId, rating: 'Good' }, gen);
    }
    await setActiveWordbook(bookB.id, gen);
    const rB = await startRecallSession(bookB.id, undefined, gen);
    if (rB?.state === 'ready') {
      await rateRecall({ sessionId: rB.session.id, operationId: rB.current.operationId, rating: 'Good' }, gen);
    }
    await setActiveWordbook(bookA.id, gen);

    const user = userEvent.setup();
    renderApp('/consolidation');
    await screen.findByRole('button', { name: '开始练习' });

    // 1) 同上下文首次失败 -> 进入重试态；前台同上下文刷新不清除重试；再次点击复用同一 requestId
    interceptors.startConsolidationOverride = () => Promise.reject(new Error('暂态写失败'));
    await user.click(screen.getByRole('button', { name: '开始练习' }));
    await screen.findByRole('alert');
    const retryBtn = await screen.findByRole('button', { name: '重试开始练习' });

    // 同上下文前台 focus 刷新不应误清除有效重试；等待该次刷新真实完成且按钮恢复可点击后再重试
    const readsBeforeFocus = interceptors.consolidationCandidatesCount;
    fireEvent(window, new Event('focus'));
    await waitFor(() => {
      expect(interceptors.consolidationCandidatesCount).toBeGreaterThan(readsBeforeFocus);
      const button = screen.getByRole('button', { name: '重试开始练习' }) as HTMLButtonElement;
      expect(button.disabled).toBe(false);
    });

    await user.click(screen.getByRole('button', { name: '重试开始练习' }));
    await waitFor(() => {
      expect(interceptors.consolidationRequestIds).toHaveLength(2);
      const button = screen.getByRole('button', { name: '重试开始练习' }) as HTMLButtonElement;
      expect(button.disabled).toBe(false);
    });
    expect(interceptors.consolidationRequestIds[0]).toBeTruthy();
    expect(interceptors.consolidationRequestIds[1]).toBe(interceptors.consolidationRequestIds[0]);

    // 2) 他页切换至 bookB -> 立即清除 bookA 的旧重试与错误，bookB 可正常开始
    interceptors.startConsolidationOverride = null;
    await setActiveWordbook(bookB.id, gen);

    await waitFor(() =>
      expect(screen.getByRole('button', { name: '切换词本' }).textContent).toContain('巩固B'),
    );
    expect(screen.queryByRole('button', { name: '重试开始练习' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();

    const startB = screen.getByRole('button', { name: '开始练习' }) as HTMLButtonElement;
    await waitFor(() => expect(startB.disabled).toBe(false));

    // 3) 迟到旧请求隔离：在 bookB 发起受控慢请求期间他页切回 bookA，慢请求迟到返回不得跳转到 bookB 轮次
    let resolveLate!: (val: unknown) => void;
    interceptors.startConsolidationOverride = () =>
      new Promise((resolve) => {
        resolveLate = resolve;
      });
    await user.click(startB);
    await setActiveWordbook(bookA.id, gen);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '切换词本' }).textContent).toContain('巩固A'),
    );

    const candB = await getConsolidationCandidates();
    expect(candB.wordbookId).toBe(bookA.id);
    // 迟到 resolve 前 launch 仍处于 busy（开始按钮禁用）；resolve 后等待操作锁释放与 React 提交完成再断言无跳转无污染
    expect((screen.getByRole('button', { name: '开始练习' }) as HTMLButtonElement).disabled).toBe(true);
    resolveLate({ session: { id: 'consolidation:stale-book-b' } });
    await waitFor(() => {
      expect((screen.getByRole('button', { name: '切换词本' }) as HTMLButtonElement).disabled).toBe(false);
      expect((screen.getByRole('button', { name: '开始练习' }) as HTMLButtonElement).disabled).toBe(false);
    });
    expect(screen.getByRole('button', { name: '切换词本' }).textContent).toContain('巩固A');
    expect(screen.queryByRole('button', { name: '重试开始练习' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'banana' })).toBeNull();
  });

  it('CE-5 (P2-3)：拼写跨页切本失效旧 retry 与 actionError，同上下文重试保留原 requestId 幂等性', async () => {
    await seedDictionary(SAMPLE_WORDS);
    const gen = await getDataGeneration();
    const bookA = await createWordbook('拼写A', gen);
    const bookB = await createWordbook('拼写B', gen);
    const apple = createWordId('apple');
    const banana = createWordId('banana');
    await addWordbookWords(bookA.id, [apple], gen);
    await addWordbookWords(bookB.id, [banana], gen);
    await updateDailySpellingPlan(2, '2026-12-16', gen);

    const user = userEvent.setup();
    renderApp('/spelling');
    await screen.findByText('可练习 1 词');

    // 1) bookA 首次开始失败 -> 进入 retry 态，同上下文刷新不清除，点击「重试保存」保留原 requestId
    interceptors.startSpellingOverride = () => Promise.reject(new Error('拼写写事务失败'));
    await user.click(screen.getByRole('button', { name: '开始练习' }));
    await screen.findByText(/保存失败，可重试/);
    const retryBtn = await screen.findByRole('button', { name: '重试保存' });

    const spellingReadsBeforeFocus = interceptors.spellingCandidatesCount;
    fireEvent(window, new Event('focus'));
    await waitFor(() => {
      expect(interceptors.spellingCandidatesCount).toBeGreaterThan(spellingReadsBeforeFocus);
      const button = screen.getByRole('button', { name: '重试保存' }) as HTMLButtonElement;
      expect(button.disabled).toBe(false);
    });

    await user.click(screen.getByRole('button', { name: '重试保存' }));
    await waitFor(() => {
      expect(interceptors.spellingRequestIds).toHaveLength(2);
      const button = screen.getByRole('button', { name: '重试保存' }) as HTMLButtonElement;
      expect(button.disabled).toBe(false);
    });
    expect(interceptors.spellingRequestIds[1]).toBe(interceptors.spellingRequestIds[0]);

    // 2) 他页切到 bookB -> 立即清除 bookA 的 retry 与 actionError，bookB 可正常切本与开始练习
    interceptors.startSpellingOverride = null;
    await setActiveWordbook(bookB.id, gen);

    await waitFor(() =>
      expect(screen.getByRole('button', { name: '切换词本' }).textContent).toContain('拼写B'),
    );
    expect(screen.queryByRole('button', { name: '重试保存' })).toBeNull();
    expect(screen.queryByText(/保存失败，可重试/)).toBeNull();

    const switchBtn = screen.getByRole('button', { name: '切换词本' }) as HTMLButtonElement;
    const startBtn = screen.getByRole('button', { name: '开始练习' }) as HTMLButtonElement;
    await waitFor(() => {
      expect(switchBtn.disabled).toBe(false);
      expect(startBtn.disabled).toBe(false);
    });

    // 3) 迟到旧请求隔离：在 bookB 发起受控慢拼写请求期间他页切回 bookA，慢请求迟到返回不得跳转到 bookB 轮次或写入旧错误
    let rejectLateSpelling!: (reason: unknown) => void;
    interceptors.startSpellingOverride = () =>
      new Promise((_resolve, reject) => {
        rejectLateSpelling = reject;
      });
    await user.click(startBtn);
    await setActiveWordbook(bookA.id, gen);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '切换词本' }).textContent).toContain('拼写A'),
    );
    expect((screen.getByRole('button', { name: '开始练习' }) as HTMLButtonElement).disabled).toBe(true);
    rejectLateSpelling(new Error('迟到的旧本错误'));
    await waitFor(() => {
      expect((screen.getByRole('button', { name: '切换词本' }) as HTMLButtonElement).disabled).toBe(false);
      expect((screen.getByRole('button', { name: '开始练习' }) as HTMLButtonElement).disabled).toBe(false);
    });
    expect(screen.getByRole('button', { name: '切换词本' }).textContent).toContain('拼写A');
    expect(screen.queryByRole('button', { name: '重试保存' })).toBeNull();
    expect(screen.queryByText(/保存失败，可重试/)).toBeNull();

    // 切回 bookB 正常进入拼写轮次
    interceptors.startSpellingOverride = null;
    await setActiveWordbook(bookB.id, gen);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '切换词本' }).textContent).toContain('拼写B'),
    );
    const startBtnB = screen.getByRole('button', { name: '开始练习' }) as HTMLButtonElement;
    await waitFor(() => expect(startBtnB.disabled).toBe(false));
    await user.click(startBtnB);
    await screen.findByLabelText('拼写答案');
  });

  it('P3-2 & P3-3：巩固总结次级按钮样式统一，背诵总结异本/历史日主按钮明确标注「学习当前任务」且保留原轮次续学语义', async () => {
    await seedDictionary(SAMPLE_WORDS);
    const gen = await getDataGeneration();
    const bookA = await createWordbook('原词本A', gen);
    const bookB = await createWordbook('新词本B', gen);
    const apple = createWordId('apple');
    const banana = createWordId('banana');
    const cherry = createWordId('cherry');
    await addWordbookWords(bookA.id, [apple, banana], gen);
    await addWordbookWords(bookB.id, [cherry], gen);

    // 1) 完成 bookA 一轮背诵，切到 bookB（bookB 有待学任务）
    const sA = await startRecallSession(bookA.id, undefined, gen);
    if (sA?.state === 'ready') {
      await rateRecall({ sessionId: sA.session.id, operationId: sA.current.operationId, rating: 'Good' }, gen);
    }
    const sA2 = sA
      ? await import('../../services/recall-sessions').then((m) => m.getRecallSession(sA.session.id, gen))
      : null;
    if (sA2?.state === 'ready') {
      await rateRecall({ sessionId: sA2.session.id, operationId: sA2.current.operationId, rating: 'Good' }, gen);
    }

    await setActiveWordbook(bookB.id, gen);
    renderApp(studySummaryPath(sA!.session.id));
    await screen.findByText('本轮学习完成');

    // 主按钮应为「学习当前任务」而非「继续学习」，且上下文明确主按钮与巩固/拼写均指向新词本B
    expect(screen.getByRole('button', { name: '学习当前任务' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '继续学习' })).toBeNull();
    expect(
      screen.getByText(/「学习当前任务」、「今日巩固」和「拼写练习」均指向当前单词本「新词本B」/),
    ).toBeTruthy();
    cleanup();

    // 2) 未完成且当前仍可恢复的 bookB 轮次，主按钮保持「继续学习」
    const sB = await startRecallSession(bookB.id, undefined, gen);
    expect(sB?.state).toBe('ready');
    renderApp(studySummaryPath(sB!.session.id));
    await screen.findByText('学习会话小结');
    expect(screen.getByRole('button', { name: '继续学习' })).toBeTruthy();
    cleanup();

    // 3) 今日巩固总结页「返回今日巩固」与「返回首页」共用同一套次级按钮样式类
    await setActiveWordbook(bookA.id, gen);
    const cand = await getConsolidationCandidates();
    const cRound = await startConsolidationSession(
      { wordbookId: bookA.id, studyDate: cand.studyDate, selection: 'all', order: 'wordbook' },
      cand.generation,
    );
    expect(cRound?.state).toBe('ready');
    if (cRound?.state !== 'ready') return;

    const user = userEvent.setup();
    renderApp(consolidationRoundPath(cRound.session.id));
    await screen.findByRole('heading', { name: 'apple' });
    await user.click(screen.getByRole('button', { name: '显示释义' }));
    await user.click(screen.getByRole('button', { name: /^熟练/ }));
    await screen.findByRole('heading', { name: 'banana' });
    await user.click(screen.getByRole('button', { name: '显示释义' }));
    await user.click(screen.getByRole('button', { name: /^熟练/ }));

    await screen.findByRole('heading', { name: '巩固练习总结' });
    const backConsolidation = screen.getByRole('link', { name: '返回今日巩固' });
    const backHome = screen.getByRole('button', { name: '返回首页' });
    expect(backConsolidation.className).toContain(buttonStyles.button);
    expect(backConsolidation.className).toContain(buttonStyles.secondary);
    expect(backConsolidation.className).toContain(buttonStyles.fullWidth);
    expect(backHome.className).toContain(buttonStyles.button);
    expect(backHome.className).toContain(buttonStyles.secondary);
    expect(backHome.className).toContain(buttonStyles.fullWidth);
  });

  it('NB-2 & NB-2b (NEW-P2-1)：首次设置加载完成前他页切本或改日界触发必要补充刷新，且初始就绪不重复刷、初始化失败不卡死', async () => {
    await seedDictionary(SAMPLE_WORDS);
    // 设为本地 05:00：日界 240（04:00）对应 2026-12-16，日界 480（08:00）对应 2026-12-15
    vi.setSystemTime(new Date(2026, 11, 16, 5, 0, 0));
    const gen = await getDataGeneration();
    const bookA = await createWordbook('同步词本A', gen);
    const bookB = await createWordbook('同步词本B', gen);
    const apple = createWordId('apple');
    const banana = createWordId('banana');
    await addWordbookWords(bookA.id, [apple], gen);
    await addWordbookWords(bookB.id, [banana], gen);
    await setActiveWordbook(bookA.id, gen);

    // 1) NB-2：首次业务读取拿到词本 A，subscribeSettings 尚未回调前他页切换到词本 B -> 首次设置回调必须触发补充刷新同步到词本 B
    let deliverSettings!: (s: AppSettings) => void;
    interceptors.subscribeSettingsOverride = (next) => {
      deliverSettings = next;
      return () => {};
    };
    renderApp('/consolidation');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '切换词本' }).textContent).toContain('同步词本A'),
    );
    expect(screen.getByText('学习日 2026-12-16')).toBeTruthy();

    await setActiveWordbook(bookB.id, gen);
    const beforeSyncBookB = await snapshot13TablesAndGeneration();
    const settingsBookB = await getSettings();
    deliverSettings(settingsBookB);

    await waitFor(() =>
      expect(screen.getByRole('button', { name: '切换词本' }).textContent).toContain('同步词本B'),
    );
    expect(await snapshot13TablesAndGeneration()).toEqual(beforeSyncBookB);
    cleanup();

    // 2) NB-2b：首次业务读取拿到日界 240（2026-12-16），subscribeSettings 尚未回调前他页将日界改为 480（2026-12-15）
    await setActiveWordbook(bookA.id, gen);
    let deliverBoundarySettings!: (s: AppSettings) => void;
    interceptors.subscribeSettingsOverride = (next) => {
      deliverBoundarySettings = next;
      return () => {};
    };
    renderApp('/consolidation');
    await waitFor(() => expect(screen.getByText('学习日 2026-12-16')).toBeTruthy());

    await updateSettings({ dayBoundaryMinutes: 480 }, gen);
    const beforeSyncBoundary = await snapshot13TablesAndGeneration();
    const settingsBoundary480 = await getSettings();
    deliverBoundarySettings(settingsBoundary480);

    await waitFor(() => expect(screen.getByText('学习日 2026-12-15')).toBeTruthy());
    expect(await snapshot13TablesAndGeneration()).toEqual(beforeSyncBoundary);
    cleanup();

    // 3) 初始 settings 已就绪（同步交付且与首次读取一致）-> 仅 1 次业务读取，无多余后台刷新
    const readySettings = await getSettings();
    interceptors.consolidationCandidatesCount = 0;
    interceptors.subscribeSettingsOverride = (next) => {
      next(readySettings);
      return () => {};
    };
    renderApp('/consolidation');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '切换词本' }).textContent).toContain('同步词本A'),
    );
    expect((screen.getByRole('button', { name: '切换词本' }) as HTMLButtonElement).disabled).toBe(false);
    expect(interceptors.consolidationCandidatesCount).toBe(1);
    cleanup();

    // 4) settings 初始化失败 -> 页面不因等待 settings 永久卡在加载态，仍正常展示首次业务读取结果
    interceptors.subscribeSettingsOverride = (_next, error) => {
      error(new Error('设置订阅初始化失败'));
      return () => {};
    };
    renderApp('/consolidation');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '切换词本' }).textContent).toContain('同步词本A'),
    );
    expect(screen.queryByText(/正在读取今日候选和断点/)).toBeNull();
  });

  it('NB-3 (NEW-P2-2)：拼写首页冷启动词典从 checking 直接激活、经 unavailable 激活、版本升级及早于首查返回均能恢复候选且无无限循环', async () => {
    await seedDictionary(SAMPLE_WORDS, 'v-init');
    const gen = await getDataGeneration();
    const book = await createWordbook('拼写词典冷启动本', gen);
    const apple = createWordId('apple');
    await addWordbookWords(book.id, [apple], gen);
    await updateDailySpellingPlan(2, '2026-12-16', gen);

    // 1) checking -> available('v1') 直接激活（晚于首次业务查询返回）
    await db.dictionary.clear();
    await db.dictionaryImports.clear();
    dictionaryInitController.reset({ availability: { status: 'checking', activeVersion: null } });
    const user = userEvent.setup();
    renderApp('/spelling');
    await screen.findByText(/1 词缺少中文释义/);
    expect((screen.getByRole('button', { name: '开始练习' }) as HTMLButtonElement).disabled).toBe(true);

    await seedDictionary(SAMPLE_WORDS, 'v1');
    const beforeDictActivate = await snapshot13TablesAndGeneration();
    const readsBeforeActivate = interceptors.spellingCandidatesCount;
    dictionaryInitController.emitAvailability({ status: 'available', activeVersion: 'v1' });

    await screen.findByText('可练习 1 词');
    expect((screen.getByRole('button', { name: '开始练习' }) as HTMLButtonElement).disabled).toBe(false);
    expect(interceptors.spellingCandidatesCount).toBe(readsBeforeActivate + 1);
    expect(await snapshot13TablesAndGeneration()).toEqual(beforeDictActivate);

    // 2) available('v1') -> available('v2') 版本升级触发一次补充查询，不循环
    const readsBeforeUpgrade = interceptors.spellingCandidatesCount;
    await seedDictionary(SAMPLE_WORDS, 'v2');
    dictionaryInitController.emitAvailability({ status: 'available', activeVersion: 'v2' });
    await waitFor(() => expect(interceptors.spellingCandidatesCount).toBe(readsBeforeUpgrade + 1));
    await waitFor(() => expect((screen.getByRole('button', { name: '开始练习' }) as HTMLButtonElement).disabled).toBe(false));
    expect(interceptors.spellingCandidatesCount).toBe(readsBeforeUpgrade + 1);
    cleanup();

    // 3) checking -> unavailable -> available('v3') 激活
    await db.dictionary.clear();
    await db.dictionaryImports.clear();
    dictionaryInitController.reset({ availability: { status: 'checking', activeVersion: null } });
    renderApp('/spelling');
    await screen.findByText(/1 词缺少中文释义/);

    const readsBeforeUnavailable = interceptors.spellingCandidatesCount;
    dictionaryInitController.emitAvailability({ status: 'unavailable', activeVersion: null });
    await waitFor(() => expect((screen.getByRole('button', { name: '开始练习' }) as HTMLButtonElement).disabled).toBe(true));
    // 已是 null，不需要多余重查
    expect(interceptors.spellingCandidatesCount).toBe(readsBeforeUnavailable);

    await seedDictionary(SAMPLE_WORDS, 'v3');
    dictionaryInitController.emitAvailability({ status: 'available', activeVersion: 'v3' });
    await screen.findByText('可练习 1 词');
    expect((screen.getByRole('button', { name: '开始练习' }) as HTMLButtonElement).disabled).toBe(false);
    cleanup();

    // 4) 词典激活早于首次业务查询返回（首次查询在词典未就绪时启动并挂起，随后词典激活，再让首次旧查询返回）
    await db.dictionary.clear();
    await db.dictionaryImports.clear();
    dictionaryInitController.reset({ availability: { status: 'checking', activeVersion: null } });
    const actualSpelling = await vi.importActual<typeof import('../../services/spelling-sessions')>(
      '../../services/spelling-sessions',
    );
    const staleFirstResult = await actualSpelling.getSpellingCandidates({ prompt: 'translation', selection: 'daily' });
    expect(staleFirstResult.unavailableWordIds).toHaveLength(1);

    let resolveFirstCandidates!: (value: unknown) => void;
    let interceptedOnce = false;
    interceptors.getSpellingCandidatesOverride = () => {
      if (interceptedOnce) return null;
      interceptedOnce = true;
      return new Promise((resolve) => {
        resolveFirstCandidates = resolve;
      });
    };

    renderApp('/spelling');
    await waitFor(() => expect(interceptedOnce).toBe(true));
    // 词典在首次查询返回之前就激活
    await seedDictionary(SAMPLE_WORDS, 'v4');
    dictionaryInitController.emitAvailability({ status: 'available', activeVersion: 'v4' });
    // 随后首次旧查询返回缺释义结果 -> 必须自动补充重查并恢复可开始状态
    resolveFirstCandidates(staleFirstResult);
    await screen.findByText('可练习 1 词');
    expect((screen.getByRole('button', { name: '开始练习' }) as HTMLButtonElement).disabled).toBe(false);
    // 验证正常点击可开始练习
    await user.click(screen.getByRole('button', { name: '开始练习' }));
    await screen.findByLabelText('拼写答案');
  });

  it('NB-3b (NEW-P2-2)：拼写答题页冷启动词典激活（含提交锁定期间激活）恢复中文释义题型，保留用户输入与 operationId 且移动端不抢焦点', async () => {
    await seedDictionary(SAMPLE_WORDS, 'v-seed');
    const gen = await getDataGeneration();
    const book = await createWordbook('答题页冷启动本', gen);
    const apple = createWordId('apple');
    await addWordbookWords(book.id, [apple], gen);
    await updateDailySpellingPlan(2, '2026-12-16', gen);

    const started = await startSpellingSession(
      {
        prompt: 'translation',
        selection: 'daily',
        requestId: createSpellingRequestId(),
        wordbookId: book.id,
        studyDate: '2026-12-16',
      },
      gen,
    );
    expect(started?.state).toBe('ready');
    if (started?.state !== 'ready') return;

    // 模拟冷启动：词典表尚未就绪且状态为 checking，答题页先降级为听写
    await db.dictionary.clear();
    await db.dictionaryImports.clear();
    dictionaryInitController.reset({ availability: { status: 'checking', activeVersion: null } });

    // 模拟移动端触控设备，验证词典刷新后不抢焦点
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn((query: string) => ({
        matches: query === '(pointer: coarse)',
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      })),
    });

    const user = userEvent.setup();
    renderApp(spellingRoundPath(started.session.id));
    await screen.findByText(/此词的中文释义当前不可用，已切换为听写/);

    const input = screen.getByLabelText('拼写答案') as HTMLInputElement;
    await user.type(input, 'app');
    input.blur();
    expect(document.activeElement).not.toBe(input);

    // 触发一次受控挂起的提示请求（占据 locked.current），在此期间直接 checking -> available('v1')
    let rejectHint!: (reason: unknown) => void;
    interceptors.getSpellingHintOverride = () =>
      new Promise((_resolve, reject) => {
        rejectHint = reject;
      });
    await user.click(screen.getByRole('button', { name: '首字母' }));
    await waitFor(() => expect((screen.getByRole('button', { name: '提交答案' }) as HTMLButtonElement).disabled).toBe(true));

    // 在 locked.current === true 期间词典激活，随后写请求失败走 catch（不会在 try 中调 read，验证 finally 中的 pendingRefresh 生效）
    await seedDictionary(SAMPLE_WORDS, 'v1');
    dictionaryInitController.emitAvailability({ status: 'available', activeVersion: 'v1' });
    rejectHint(new Error('提示写事务临时失败'));

    // 答题页必须从听写降级自动恢复为中文释义，同时保留已有输入「app」、失败重试提示且移动端不抢焦点
    await screen.findByText('根据中文释义拼写');
    expect(screen.getByText('n. 苹果')).toBeTruthy();
    expect((screen.getByLabelText('拼写答案') as HTMLInputElement).value).toBe('app');
    expect(screen.getByRole('button', { name: '重试保存' })).toBeTruthy();
    expect(document.activeElement).not.toBe(screen.getByLabelText('拼写答案'));
  });

  it('NB-5 (NEW-P2-3)：拼写前台刷新在途及刷新失败期间禁用并拦截旧重试，同上下文恢复保留原 requestId，跨本清除旧意图', async () => {
    await seedDictionary(SAMPLE_WORDS);
    const gen = await getDataGeneration();
    const bookA = await createWordbook('重试守卫A', gen);
    const bookB = await createWordbook('重试守卫B', gen);
    const apple = createWordId('apple');
    const banana = createWordId('banana');
    await addWordbookWords(bookA.id, [apple], gen);
    await addWordbookWords(bookB.id, [banana], gen);
    await updateDailySpellingPlan(2, '2026-12-16', gen);

    // 为 bookA 先建立一个可续练轮次，方便同时覆盖 resumeSpellingSession 不被误触发
    const existingRound = await startSpellingSession(
      {
        prompt: 'translation',
        selection: 'daily',
        requestId: createSpellingRequestId(),
        wordbookId: bookA.id,
        studyDate: '2026-12-16',
      },
      gen,
    );
    expect(existingRound?.state).toBe('ready');
    interceptors.spellingRequestIds = [];
    interceptors.resumeSpellingCount = 0;

    const user = userEvent.setup();
    renderApp('/spelling');
    await screen.findByText('可练习 1 词');

    // 1) bookA 发起新练习失败，留下可重试操作
    interceptors.startSpellingOverride = () => Promise.reject(new Error('首次写失败'));
    await user.click(screen.getByRole('button', { name: '开始练习' }));
    await screen.findByRole('button', { name: '重试保存' });
    expect(interceptors.spellingRequestIds).toHaveLength(1);
    const originalRequestId = interceptors.spellingRequestIds[0];

    // 2) 他页切换到 bookB，先挂载拦截器捕获设置变更与前台 focus 触发的所有刷新请求
    const inFlightRejectors: Array<(reason: unknown) => void> = [];
    interceptors.getSpellingCandidatesOverride = () =>
      new Promise((_resolve, reject) => {
        inFlightRejectors.push(reject);
      });
    await setActiveWordbook(bookB.id, gen);
    const beforeBlockedRetry = await snapshot13TablesAndGeneration();
    // 同一事件循环竞态验证：触发 focus 同步立即点击「重试保存」（在 React 提交 disabled 前也必须被 loadingRef 拦下）
    const retryBeforeCommit = screen.getByRole('button', { name: '重试保存' }) as HTMLButtonElement;
    fireEvent(window, new Event('focus'));
    fireEvent.click(retryBeforeCommit);
    expect(interceptors.spellingRequestIds).toHaveLength(1);
    expect(interceptors.resumeSpellingCount).toBe(0);

    // 刷新在途期间：重试按钮必须禁用，点击不会发起任何新的 startSpellingSession / resumeSpellingSession
    await waitFor(() => expect((screen.getByRole('button', { name: '重试保存' }) as HTMLButtonElement).disabled).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: '重试保存' }));
    expect(interceptors.spellingRequestIds).toHaveLength(1);
    expect(interceptors.resumeSpellingCount).toBe(0);

    // 3) 刷新失败期间（readError !== null）：重试按钮仍禁用，允许点「重新读取」核实上下文
    // 即使 setActiveWordbook 触发的 liveQuery 并发再刷一次，也保持同一读取失败态以便稳定断言
    interceptors.getSpellingCandidatesOverride = () => Promise.reject(new Error('网络或存储临时读取失败'));
    while (inFlightRejectors.length > 0) {
      inFlightRejectors.shift()!(new Error('网络或存储临时读取失败'));
    }
    await waitFor(() => {
      const btn = screen.getByRole('button', { name: '重新读取' }) as HTMLButtonElement;
      expect(btn.disabled).toBe(false);
    });
    expect((screen.getByRole('button', { name: '重试保存' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '重试保存' }));
    expect(interceptors.spellingRequestIds).toHaveLength(1);
    expect(interceptors.resumeSpellingCount).toBe(0);
    expect(await snapshot13TablesAndGeneration()).toEqual(beforeBlockedRetry);

    // 4) 放行重新读取 -> 确认已切换至 bookB -> 自动清除 bookA 的旧 retry 和旧错误，且无意外写入
    interceptors.getSpellingCandidatesOverride = null;
    interceptors.startSpellingOverride = null;
    await user.click(screen.getByRole('button', { name: '重新读取' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '切换词本' }).textContent).toContain('重试守卫B'),
    );
    expect(screen.queryByRole('button', { name: '重试保存' })).toBeNull();
    expect(screen.queryByText(/保存失败，可重试/)).toBeNull();
    expect(interceptors.spellingRequestIds).toHaveLength(1);
    expect(interceptors.resumeSpellingCount).toBe(0);
    expect(await snapshot13TablesAndGeneration()).toEqual(beforeBlockedRetry);

    // 5) 同一有效上下文（bookB）失败 -> 刷新失败时禁用 -> 重新读取确认仍是 bookB 后恢复重试并复用原 requestId
    interceptors.startSpellingOverride = () => Promise.reject(new Error('bookB 首次暂态失败'));
    const startB = screen.getByRole('button', { name: '开始练习' }) as HTMLButtonElement;
    await waitFor(() => expect(startB.disabled).toBe(false));
    await user.click(startB);
    await screen.findByRole('button', { name: '重试保存' });
    expect(interceptors.spellingRequestIds).toHaveLength(2);
    const bookBRequestId = interceptors.spellingRequestIds[1];
    expect(bookBRequestId).not.toBe(originalRequestId);

    interceptors.getSpellingCandidatesOverride = () => Promise.reject(new Error('同上下文刷新失败'));
    fireEvent(window, new Event('focus'));
    const reloadSameBook = (await screen.findByRole('button', { name: '重新读取' })) as HTMLButtonElement;
    await waitFor(() => expect(reloadSameBook.disabled).toBe(false));
    expect((screen.getByRole('button', { name: '重试保存' }) as HTMLButtonElement).disabled).toBe(true);

    interceptors.getSpellingCandidatesOverride = null;
    interceptors.startSpellingOverride = null;
    await user.click(reloadSameBook);
    await waitFor(() =>
      expect((screen.getByRole('button', { name: '重试保存' }) as HTMLButtonElement).disabled).toBe(false),
    );
    await user.click(screen.getByRole('button', { name: '重试保存' }));
    await screen.findByLabelText('拼写答案');
    expect(interceptors.spellingRequestIds).toHaveLength(3);
    expect(interceptors.spellingRequestIds[2]).toBe(bookBRequestId);
    expect(interceptors.resumeSpellingCount).toBe(0);

    // 6) 同时验证 resumeSpellingSession 失败留下的旧重试在切本刷新在途期间不被重新执行
    cleanup();
    await setActiveWordbook(bookA.id, gen);
    renderApp('/spelling');
    const resumeBtn = (await screen.findByRole('button', { name: /继续拼写/ })) as HTMLButtonElement;
    await waitFor(() => expect(resumeBtn.disabled).toBe(false));
    interceptors.resumeSpellingOverride = () => Promise.reject(new Error('续练暂态写失败'));
    await user.click(resumeBtn);
    await screen.findByRole('button', { name: '重试保存' });
    expect(interceptors.resumeSpellingCount).toBe(1);

    const resumeResolvers: Array<(val: unknown) => void> = [];
    const actualSpelling = await vi.importActual<typeof import('../../services/spelling-sessions')>(
      '../../services/spelling-sessions',
    );
    interceptors.getSpellingCandidatesOverride = () =>
      new Promise((resolve) => {
        resumeResolvers.push(resolve);
      });
    await setActiveWordbook(bookB.id, gen);
    fireEvent(window, new Event('focus'));
    await waitFor(() =>
      expect((screen.getByRole('button', { name: '重试保存' }) as HTMLButtonElement).disabled).toBe(true),
    );
    fireEvent.click(screen.getByRole('button', { name: '重试保存' }));
    expect(interceptors.resumeSpellingCount).toBe(1);

    interceptors.getSpellingCandidatesOverride = null;
    const bookBCandidates = await actualSpelling.getSpellingCandidates({ prompt: 'translation', selection: 'daily' });
    while (resumeResolvers.length > 0) {
      resumeResolvers.shift()!(bookBCandidates);
    }
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '切换词本' }).textContent).toContain('重试守卫B'),
    );
    expect(screen.queryByRole('button', { name: '重试保存' })).toBeNull();
    expect(interceptors.resumeSpellingCount).toBe(1);
  });
});
