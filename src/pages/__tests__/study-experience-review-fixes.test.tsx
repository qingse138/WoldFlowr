// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
import { updateDailySpellingPlan } from '../../services/spelling-sessions';
import {
  addWordbookWords,
  createWordbook,
  deleteWordbook,
  setActiveWordbook,
} from '../../services/wordbooks';
import { renderApp, resetDb, seedDictionary } from './helpers';
import { dictionaryInitController } from './mock-dictionary-init';
import type { WordbookId, WordId } from '../../types';

const interceptors = vi.hoisted(() => ({
  getWordDetailsOverride: null as null | ((wordId: WordId) => Promise<unknown> | null),
  deleteWordNoteCount: 0,
  saveWordNoteCount: 0,
  getDataGenerationOverride: null as null | (() => Promise<number>),
  setActiveWordbookOverride: null as null | ((id: WordbookId) => Promise<unknown> | null),
  getConsolidationCandidatesOverride: null as null | (() => Promise<unknown> | null),
  startConsolidationOverride: null as null | ((input: unknown, gen: unknown, reqId?: string) => Promise<unknown> | null),
  consolidationRequestIds: [] as Array<string | undefined>,
  startSpellingOverride: null as null | ((input: { requestId: string }, gen: unknown) => Promise<unknown> | null),
  spellingRequestIds: [] as string[],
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

vi.mock('../../services/consolidation-sessions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/consolidation-sessions')>();
  return {
    ...actual,
    getConsolidationCandidates: (...args: Parameters<typeof actual.getConsolidationCandidates>) => {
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
    startSpellingSession: (
      input: Parameters<typeof actual.startSpellingSession>[0],
      gen: Parameters<typeof actual.startSpellingSession>[1],
    ) => {
      interceptors.spellingRequestIds.push(input.requestId);
      const custom = interceptors.startSpellingOverride?.(input, gen) ?? null;
      if (custom) return custom as ReturnType<typeof actual.startSpellingSession>;
      return actual.startSpellingSession(input, gen);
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

describe('PR #21 独立审查七项定向修复回归测试（CE-1 至 CE-5、P3-2、P3-3）', () => {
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
    interceptors.startConsolidationOverride = null;
    interceptors.consolidationRequestIds = [];
    interceptors.startSpellingOverride = null;
    interceptors.spellingRequestIds = [];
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

    // 同上下文前台 focus 刷新不应误清除有效重试
    fireEvent(window, new Event('focus'));
    await waitFor(() => expect(screen.getByRole('button', { name: '重试开始练习' })).toBeTruthy());

    await user.click(retryBtn);
    await screen.findByRole('button', { name: '重试开始练习' });
    expect(interceptors.consolidationRequestIds).toHaveLength(2);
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
    // 迟到 resolve 返回一个伪造/旧轮次视图，不得拉走当前处于巩固A页面的用户
    resolveLate({ session: { id: 'consolidation:stale-book-b' } });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '切换词本' }).textContent).toContain('巩固A'),
    );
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

    fireEvent(window, new Event('focus'));
    await waitFor(() => expect(screen.getByRole('button', { name: '重试保存' })).toBeTruthy());

    await user.click(retryBtn);
    await screen.findByText(/保存失败，可重试/);
    expect(interceptors.spellingRequestIds).toHaveLength(2);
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
    rejectLateSpelling(new Error('迟到的旧本错误'));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '切换词本' }).textContent).toContain('拼写A'),
    );
    expect(screen.queryByRole('button', { name: '重试保存' })).toBeNull();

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
});
