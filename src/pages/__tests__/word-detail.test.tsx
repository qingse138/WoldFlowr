// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../App';
import { customEditPath, wordPath } from '../../components/format';
import { db } from '../../db/instance';
import { getWordDetails, saveCustomWord, saveWordNote } from '../../services/dictionary';
import { previewRecallReset, resetWordRecall } from '../../services/recall-reset';
import { rateRecall, startRecallSession } from '../../services/recall-sessions';
import { importWordInput } from '../../services/word-import';
import * as historyService from '../../services/word-learning-history';
import {
  addWordbookWords,
  createWordbook,
  listWordbookWords,
  removeWordbookWords,
} from '../../services/wordbooks';
import type { RecallReview, SpellingReview, WordId } from '../../types';
import { renderApp, resetDb, seedDictionary } from './helpers';
import { dictionaryInitController } from './mock-dictionary-init';

vi.mock('../../services/dictionary-init', async () => {
  const mod = await import('./mock-dictionary-init');
  return mod.dictionaryInitMock;
});

function spellingReview(wordId: WordId, index: number, rating: SpellingReview['rating']): SpellingReview {
  return {
    id: `${wordId}:spelling:${index}`,
    wordId,
    sessionId: 'existing-spelling-session',
    studyDate: '2026-12-08',
    reviewedAt: 1_797_000_000_000 + index * 60_000,
    rating,
  };
}

describe('词条详情页：空字段隐藏、加入单词本、笔记与自定义词安全删除', () => {
  beforeEach(async () => {
    await resetDb();
    dictionaryInitController.reset();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('隐藏空的词性、例句与短语字段，不编造内容，支持加入当前本与指定单词本', async () => {
    const user = userEvent.setup();
    const version = await seedDictionary([
      {
        word: 'abandon',
        phonetic: "ə'bændən",
        translation: 'vt. 放弃, 抛弃\nn. 放任',
        definition: 'v. forsake, leave behind',
        partOfSpeech: '',
        inflections: [{ label: '过去式', form: 'abandoned' }],
        tags: ['ky', 'cet4'],
        collins: 3,
        oxford: true,
      },
    ]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    const bookA = await createWordbook('考研核心');
    const bookB = await createWordbook('阅读生词');

    renderApp(wordPath('word:v1:abandon'));

    expect(await screen.findByRole('heading', { level: 1, name: 'abandon' })).toBeTruthy();
    expect(screen.getByText("/ə'bændən/")).toBeTruthy();
    expect(screen.getByText('考研')).toBeTruthy();
    expect(screen.getByText('四级')).toBeTruthy();
    expect(screen.getByText('过去式：')).toBeTruthy();
    expect(screen.getByText('abandoned')).toBeTruthy();

    // Empty fields hidden; no fabricated phrases or dict examples
    expect(screen.queryByText('词性')).toBeNull();
    expect(screen.queryByText('短语')).toBeNull();
    expect(screen.queryByText('词典例句')).toBeNull();

    // Add to active wordbook (bookA)
    await user.click(await screen.findByRole('button', { name: '加入「考研核心」' }));
    expect(await screen.findByText('已加入「考研核心」')).toBeTruthy();
    expect((await listWordbookWords(bookA.id)).total).toBe(1);

    // Add to another wordbook (bookB) via picker
    await user.click(screen.getByRole('button', { name: '加入其他单词本…' }));
    const dialog = await screen.findByRole('dialog', { name: '选择目标单词本' });
    await user.click(within(dialog).getByRole('option', { name: /阅读生词/ }));
    expect(await screen.findByText('已加入「阅读生词」')).toBeTruthy();
    expect((await listWordbookWords(bookB.id)).total).toBe(1);
  });

  it('支持添加、编辑和删除我的笔记与个人例句', async () => {
    const user = userEvent.setup();
    const version = await seedDictionary([
      { word: 'study', phonetic: "'stʌdi", translation: 'n. 学习' },
    ]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    renderApp(wordPath('word:v1:study'));

    await user.click(await screen.findByRole('button', { name: '添加笔记' }));
    await user.type(screen.getByLabelText('笔记'), '考研高频词');
    await user.type(
      screen.getByLabelText('我的例句（每行一句）'),
      'I study every day.\nKeep studying.',
    );
    await user.click(screen.getByRole('button', { name: '保存笔记' }));

    expect(await screen.findByText('I study every day.')).toBeTruthy();
    expect(screen.getByText('考研高频词')).toBeTruthy();
    expect(screen.getByText('Keep studying.')).toBeTruthy();

    // Edit note
    await user.click(screen.getByRole('button', { name: '编辑' }));
    const noteInput = screen.getByLabelText('笔记');
    await user.clear(noteInput);
    await user.type(noteInput, '更新后的助记');
    await user.click(screen.getByRole('button', { name: '保存笔记' }));
    expect(await screen.findByText('更新后的助记')).toBeTruthy();

    // Delete note
    await user.click(await screen.findByRole('button', { name: '删除笔记' }));
    const confirmDialog = await screen.findByRole('dialog', { name: '删除笔记' });
    await user.click(within(confirmDialog).getByRole('button', { name: '删除' }));
    expect(await screen.findByText('还没有笔记，可以记录助记法或自己的例句。')).toBeTruthy();
    expect((await getWordDetails('word:v1:study'))?.note).toBeNull();
  });

  it('自定义词条被单词本引用时阻止删除并提示 WORD_IN_USE，解除引用后可安全删除', async () => {
    const user = userEvent.setup();
    const saved = await saveCustomWord({
      word: 'wordflow',
      translation: '自定义单词流',
    });
    const book = await createWordbook('测试本');
    await addWordbookWords(book.id, [saved.id]);

    renderApp(wordPath(saved.id));

    expect(await screen.findByRole('heading', { level: 1, name: 'wordflow' })).toBeTruthy();

    // Attempt delete while referenced -> WORD_IN_USE
    await user.click(screen.getByRole('button', { name: '删除自定义词条' }));
    let dialog = await screen.findByRole('dialog', { name: '删除自定义词条' });
    await user.click(within(dialog).getByRole('button', { name: '删除' }));

    expect(
      await screen.findByRole('alert'),
    ).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('无法删除');
    expect(await getWordDetails(saved.id)).not.toBeNull();

    // Remove reference, then delete succeeds
    await removeWordbookWords(book.id, [saved.id]);
    await user.click(screen.getByRole('button', { name: '删除自定义词条' }));
    dialog = await screen.findByRole('dialog', { name: '删除自定义词条' });
    await user.click(within(dialog).getByRole('button', { name: '删除' }));

    await vi.waitFor(async () => {
      expect(await getWordDetails(saved.id)).toBeNull();
    });
  });

  it('P1-2：保存空白笔记不创建空记录、清空已有笔记调用 deleteWordNote、遗留空记录可一键清理并正常删除自定义词条', async () => {
    const user = userEvent.setup();
    const saved = await saveCustomWord({
      word: 'ghostnote',
      translation: '测试空白笔记保护',
    });

    const view = renderApp(wordPath(saved.id));
    expect(await screen.findByRole('heading', { level: 1, name: 'ghostnote' })).toBeTruthy();

    // 1. Submitting whitespace-only note & examples must NOT create a WordNote row
    await user.click(screen.getByRole('button', { name: '添加笔记' }));
    await user.type(screen.getByLabelText('笔记'), '   ');
    await user.type(screen.getByLabelText('我的例句（每行一句）'), '  \n   ');
    await user.click(screen.getByRole('button', { name: '保存笔记' }));

    expect(await db.wordNotes.get(saved.id)).toBeUndefined();
    expect(screen.getByText('还没有笔记，可以记录助记法或自己的例句。')).toBeTruthy();

    // 2. Save a real note, then edit and clear all fields -> calls deleteWordNote and removes row
    await user.click(screen.getByRole('button', { name: '添加笔记' }));
    await user.type(screen.getByLabelText('笔记'), '临时助记');
    await user.click(screen.getByRole('button', { name: '保存笔记' }));
    const noteRegion = screen.getByRole('region', { name: '我的笔记' });
    const edit = await within(noteRegion).findByRole('button', { name: '编辑' });
    expect((await db.wordNotes.get(saved.id))?.text).toBe('临时助记');

    await user.click(edit);
    await user.clear(within(noteRegion).getByLabelText('笔记'));
    await user.click(within(noteRegion).getByRole('button', { name: '保存笔记' }));

    await vi.waitFor(async () => {
      expect(await db.wordNotes.get(saved.id)).toBeUndefined();
    });

    // 3. Pre-existing blank WordNote row in IndexedDB exposes explicit cleanup button and respects WORD_IN_USE until cleaned
    await db.wordNotes.put({
      wordId: saved.id,
      text: '',
      examples: [],
      updatedAt: 1000,
    });
    view.unmount();

    renderApp(wordPath(saved.id));
    expect(
      await screen.findByText('存在一条空白笔记记录，清理后即可解除对词条的笔记引用。'),
    ).toBeTruthy();

    // Before cleaning, WORD_IN_USE is still faithfully reported
    await user.click(screen.getByRole('button', { name: '删除自定义词条' }));
    let delCustomDialog = await screen.findByRole('dialog', { name: '删除自定义词条' });
    await user.click(within(delCustomDialog).getByRole('button', { name: '删除' }));
    expect((await screen.findByRole('alert')).textContent).toContain('无法删除');

    // Clean up the blank note record via the dedicated UI button
    await user.click(screen.getByRole('button', { name: '清理空白笔记' }));
    const cleanNoteDialog = await screen.findByRole('dialog', { name: '删除笔记' });
    await user.click(within(cleanNoteDialog).getByRole('button', { name: '删除' }));
    await vi.waitFor(async () => {
      expect(await db.wordNotes.get(saved.id)).toBeUndefined();
    });

    // Now custom word deletion succeeds cleanly
    await user.click(screen.getByRole('button', { name: '删除自定义词条' }));
    delCustomDialog = await screen.findByRole('dialog', { name: '删除自定义词条' });
    await user.click(within(delCustomDialog).getByRole('button', { name: '删除' }));
    await vi.waitFor(async () => {
      expect(await getWordDetails(saved.id)).toBeNull();
    });
  });

  it('P2-2：词典版本激活后静默刷新词条详情，且不覆盖用户正在编辑的笔记草稿', async () => {
    const user = userEvent.setup();
    dictionaryInitController.reset({
      availability: { status: 'unavailable', activeVersion: null },
    });

    const book = await createWordbook('临时词本');
    await importWordInput(book.id, { format: 'manual', text: 'abandon' });

    renderApp(wordPath('word:v1:abandon'));
    expect(await screen.findByText('尚未填写自定义释义。')).toBeTruthy();

    // User opens note editor and types an unsaved draft
    await user.click(screen.getByRole('button', { name: '添加笔记' }));
    const noteArea = screen.getByLabelText('笔记') as HTMLTextAreaElement;
    await user.type(noteArea, '正在编辑中的个人助记草稿');

    // Builtin dictionary finishes importing in background
    const version = await seedDictionary([
      { word: 'abandon', phonetic: "ə'bændən", translation: 'vt. 放弃, 抛弃' },
    ]);
    act(() => {
      dictionaryInitController.emitAvailability({
        status: 'available',
        activeVersion: version,
      });
    });

    // Builtin meaning silently appears while user's unsaved note textarea remains intact
    expect(await screen.findByText('放弃, 抛弃')).toBeTruthy();
    expect((screen.getByLabelText('笔记') as HTMLTextAreaElement).value).toBe(
      '正在编辑中的个人助记草稿',
    );
  });

  it('确认清理空白笔记时保留其他页面刚写入的内容', async () => {
    const user = userEvent.setup();
    const wordId = 'word:v1:retained';
    await saveCustomWord({ word: 'retained', translation: '保留' });
    await db.wordNotes.put({ wordId, text: ' ', examples: [' '], updatedAt: 1000 });

    renderApp(wordPath(wordId));
    await user.click(await screen.findByRole('button', { name: '清理空白笔记' }));
    const dialog = screen.getByRole('dialog', { name: '删除笔记' });

    const note = await saveWordNote(wordId, { text: '刚写入的个人内容', examples: [] });
    await user.click(within(dialog).getByRole('button', { name: '删除' }));

    expect(await screen.findByText('笔记已在其他页面修改。请查看最新内容后重新操作。'))
      .toBeTruthy();
    expect(screen.getByText(note.text)).toBeTruthy();
    expect(await db.wordNotes.get(wordId)).toEqual(note);
  });

  it('词条详情优先显示自定义释义并保留内置释义', async () => {
    const version = await seedDictionary([{ word: 'meaning', translation: '内置释义内容' }]);
    dictionaryInitController.reset({ availability: { status: 'available', activeVersion: version } });
    const saved = await saveCustomWord({ word: 'meaning', translation: '个人释义内容' });
    renderApp(wordPath(saved.id));

    const custom = await screen.findByText('个人释义内容');
    const builtin = screen.getByText('内置释义内容');
    expect(custom.compareDocumentPosition(builtin) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('完整词条编辑遇到其他页面的新内容时保留草稿并阻止覆盖', async () => {
    const user = userEvent.setup();
    const saved = await saveCustomWord({ word: 'retain', translation: '原有释义' });
    renderApp(customEditPath(saved.id));

    const definition = await screen.findByLabelText<HTMLTextAreaElement>('英文释义（选填）');
    await user.type(definition, 'draft');
    await saveCustomWord({ word: saved.word, translation: '另一页面保存的最新释义' });
    await user.click(screen.getByRole('button', { name: '保存修改' }));

    expect(await screen.findByRole('button', { name: '放弃草稿并重新载入' })).toBeTruthy();
    expect(definition.value).toBe('draft');
    expect((await getWordDetails(saved.id))?.custom).toMatchObject({
      translation: '另一页面保存的最新释义', definition: '',
    });

    await user.click(screen.getByRole('button', { name: '放弃草稿并重新载入' }));
    expect((await screen.findByLabelText<HTMLTextAreaElement>('中文释义（选填）')).value)
      .toBe('另一页面保存的最新释义');
  });

  it('接入学习历史：展示已进入复习阶段说明、折叠 FSRS 参数、分页历史，重置后显式标注未学习并保留历史流水', async () => {
    const user = userEvent.setup();
    const version = await seedDictionary([
      { word: 'historyword', translation: 'n. 历史测试词' },
    ]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    const book = await createWordbook('详情历史本');
    await addWordbookWords(book.id, ['word:v1:historyword']);

    // 评 Easy -> 进入 FSRS review 阶段
    const started = await startRecallSession(book.id);
    if (started?.state === 'ready') {
      await rateRecall({
        sessionId: started.session.id,
        operationId: started.current.operationId,
        rating: 'Easy',
        activeDurationMs: 1200,
      });
    }

    const view1 = renderApp(wordPath('word:v1:historyword'));
    const region = await screen.findByRole('region', { name: '学习记录' });
    expect(await within(region).findByText('已进入复习阶段')).toBeTruthy();
    expect(within(region).getByText(/并非永久免复习/)).toBeTruthy();
    expect(within(region).getByText('未拼写')).toBeTruthy();
    expect(within(region).getByText('历史背诵记录（共 1 条）')).toBeTruthy();

    // FSRS 参数默认折叠，展开后可见稳定性与难度
    expect(within(region).queryByText('稳定性 (Stability)')).toBeNull();
    await user.click(within(region).getByRole('button', { name: '展开 FSRS 记忆参数' }));
    expect(within(region).getByText('稳定性 (Stability)')).toBeTruthy();
    expect(within(region).getByText('难度 (Difficulty)')).toBeTruthy();
    view1.unmount();

    const wordId = 'word:v1:historyword';
    const recallCard = await db.recallCards.get(wordId);
    if (!recallCard) throw new Error('Expected a saved recall card');
    const spellingCard = {
      wordId,
      fsrs: recallCard.fsrs,
      status: 'correct',
      consecutiveFirstTryWithoutHints: 0,
    } as const;
    const spelling = spellingReview(wordId, 0, 'Hard');
    await db.spellingCards.add(spellingCard);
    await db.spellingReviews.add(spelling);
    const preview = await previewRecallReset(book.id, [wordId]);
    await resetWordRecall({
      wordbookId: preview.wordbookId,
      wordIds: preview.wordIds,
      confirmation: preview.confirmation,
      confirmed: true,
    });

    renderApp(wordPath(wordId));
    const resetRegion = await screen.findByRole('region', { name: '学习记录' });
    expect(await within(resetRegion).findByText('未学习')).toBeTruthy();
    expect(within(resetRegion).getByText(/当前背诵状态为未学习.*保留 1 条历史背诵记录/)).toBeTruthy();
    expect(within(resetRegion).getByText('熟练 (Easy)')).toBeTruthy();
    expect(within(resetRegion).getByText('拼写正确')).toBeTruthy();
    expect(within(resetRegion).getByText('提示后拼对 (Hard)')).toBeTruthy();
    expect(await db.spellingCards.get(wordId)).toEqual(spellingCard);
    expect(await db.spellingReviews.toArray()).toEqual([spelling]);
  });

  it('分别加载背诵和拼写分页，遇到另一页追加拼写时从最新记录重新读取', async () => {
    const user = userEvent.setup();
    const { id: wordId } = await saveCustomWord({ word: 'pagedhistory', translation: '分页测试词' });
    const spelling = Array.from({ length: 21 }, (_, index) =>
      spellingReview(wordId, index, index === 0 ? 'Again' : 'Good'),
    );
    const recall: RecallReview[] = spelling.map(({ id, ...row }) => ({
      ...row,
      id: `recall:${id}`,
      rating: 'Easy',
      task: 'review',
    }));
    await db.spellingReviews.bulkAdd(spelling);
    await db.recallReviews.bulkAdd(recall);

    renderApp(wordPath(wordId));
    const spellSection = within(await screen.findByRole('region', { name: '历史拼写记录' }));
    const recallSection = within(screen.getByRole('region', { name: '历史背诵记录' }));
    expect(spellSection.getAllByRole('listitem')).toHaveLength(20);
    expect(recallSection.getAllByRole('listitem')).toHaveLength(20);

    await db.spellingReviews.add(spellingReview(wordId, 21, 'Hard'));
    await user.click(spellSection.getByRole('button', { name: /加载更多拼写记录/ }));
    expect(await spellSection.findByText('历史拼写记录（共 22 条）')).toBeTruthy();
    expect(spellSection.getAllByRole('listitem')[0].textContent).toContain('提示后拼对 (Hard)');
    expect(recallSection.getAllByRole('listitem')).toHaveLength(20);

    await user.click(spellSection.getByRole('button', { name: /加载更多拼写记录/ }));
    expect(await spellSection.findByText('拼错 (Again)')).toBeTruthy();
    expect(spellSection.getAllByRole('listitem')).toHaveLength(22);
    expect(recallSection.getAllByRole('listitem')).toHaveLength(20);

    await user.click(recallSection.getByRole('button', { name: /加载更多历史记录/ }));
    await vi.waitFor(() => expect(recallSection.getAllByRole('listitem')).toHaveLength(21));
    expect(spellSection.getAllByRole('listitem')).toHaveLength(22);
  });

  it('切换词条并返回后，忽略上一页面迟到的拼写分页', async () => {
    const user = userEvent.setup();
    const first = await saveCustomWord({ word: 'firsthistory', translation: '甲词' });
    const second = await saveCustomWord({ word: 'secondhistory', translation: '乙词' });
    await db.spellingReviews.bulkAdd(Array.from({ length: 21 }, (_, index) =>
      spellingReview(first.id, index, index === 0 ? 'Again' : 'Good'),
    ));
    await db.spellingReviews.add(spellingReview(second.id, 0, 'Hard'));

    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const read = historyService.getWordLearningHistory;
    const query = vi.spyOn(historyService, 'getWordLearningHistory').mockImplementation(async (id, options) => {
      const result = await read(id, options);
      if (id === first.id && options?.spelling?.offset === 20) await pending;
      return result;
    });

    const router = createMemoryRouter([{ path: '*', element: <App /> }], {
      initialEntries: [wordPath(first.id)],
    });
    render(<RouterProvider router={router} />);
    await user.click(await screen.findByRole('button', { name: /加载更多拼写记录/ }));
    const stalePage = query.mock.results.find((_, index) => query.mock.calls[index][1]?.spelling?.offset === 20);
    expect(stalePage).toBeDefined();

    await act(async () => router.navigate(wordPath(second.id)));
    expect(await screen.findByText('提示后拼对 (Hard)')).toBeTruthy();
    await act(async () => router.navigate(wordPath(first.id)));
    const section = within(await screen.findByRole('region', { name: '历史拼写记录' }));
    expect(section.getAllByRole('listitem')).toHaveLength(20);

    await act(async () => {
      release();
      await stalePage?.value;
    });
    expect(section.queryByText('拼错 (Again)')).toBeNull();
    expect(section.getAllByRole('listitem')).toHaveLength(20);
    await user.click(section.getByRole('button', { name: /加载更多拼写记录/ }));
    expect(await section.findByText('拼错 (Again)')).toBeTruthy();
  });
});
