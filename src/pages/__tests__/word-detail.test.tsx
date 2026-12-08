// @vitest-environment jsdom
import { cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { wordPath } from '../../components/format';
import { getWordDetails, saveCustomWord } from '../../services/dictionary';
import {
  addWordbookWords,
  createWordbook,
  listWordbookWords,
  removeWordbookWords,
} from '../../services/wordbooks';
import { renderApp, resetDb, seedDictionary } from './helpers';
import { dictionaryInitController } from './mock-dictionary-init';

vi.mock('../../services/dictionary-init', async () => {
  const mod = await import('./mock-dictionary-init');
  return mod.dictionaryInitMock;
});

describe('词条详情页：空字段隐藏、加入单词本、笔记与自定义词安全删除', () => {
  beforeEach(async () => {
    await resetDb();
    dictionaryInitController.reset();
  });

  afterEach(() => {
    cleanup();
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

    expect(await screen.findByText('考研高频词')).toBeTruthy();
    expect(screen.getByText('I study every day.')).toBeTruthy();
    expect(screen.getByText('Keep studying.')).toBeTruthy();

    // Edit note
    await user.click(screen.getByRole('button', { name: '编辑' }));
    const noteInput = screen.getByLabelText('笔记');
    await user.clear(noteInput);
    await user.type(noteInput, '更新后的助记');
    await user.click(screen.getByRole('button', { name: '保存笔记' }));
    expect(await screen.findByText('更新后的助记')).toBeTruthy();

    // Delete note
    await user.click(screen.getByRole('button', { name: '删除笔记' }));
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
});
