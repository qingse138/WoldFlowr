// @vitest-environment jsdom
import { cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bookPath } from '../../components/format';
import { db } from '../../db/instance';
import { getSettings } from '../../services/settings';
import {
  addWordbookWords,
  createWordbook,
  listWordbooks,
  listWordbookWords,
} from '../../services/wordbooks';
import { renderApp, resetDb, seedDictionary } from './helpers';
import { dictionaryInitController } from './mock-dictionary-init';

vi.mock('../../services/dictionary-init', async () => {
  const mod = await import('./mock-dictionary-init');
  return mod.dictionaryInitMock;
});

describe('单词本管理、切换、成员批量操作、分页与搜索', () => {
  beforeEach(async () => {
    await resetDb();
    dictionaryInitController.reset();
  });

  afterEach(() => {
    cleanup();
  });

  it('支持首次使用创建单词本，以及在首页切换当前单词本并持久化', async () => {
    const user = userEvent.setup();
    renderApp('/');

    expect(await screen.findByText('还没有单词本')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '新建单词本' }));

    const createDialog = await screen.findByRole('dialog', { name: '新建单词本' });
    await user.type(within(createDialog).getByLabelText('单词本名称'), '考研核心');
    await user.click(within(createDialog).getByRole('button', { name: '创建单词本' }));

    expect(await screen.findByLabelText('切换当前单词本：考研核心')).toBeTruthy();

    const bookB = await createWordbook('阅读生词');

    await user.click(screen.getByLabelText('切换当前单词本：考研核心'));
    const picker = await screen.findByRole('dialog', { name: '切换当前单词本' });
    await user.click(await within(picker).findByRole('option', { name: /阅读生词/ }));

    expect(await screen.findByLabelText('切换当前单词本：阅读生词')).toBeTruthy();
    expect((await getSettings()).activeWordbookId).toBe(bookB.id);
  });

  it('支持重命名、复制和确认删除单词本，且删除单词本保留全局学习记录', async () => {
    const user = userEvent.setup();
    const version = await seedDictionary([
      { word: 'abandon', translation: 'vt. 放弃' },
    ]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    const book = await createWordbook('旧词本');
    await addWordbookWords(book.id, ['word:v1:abandon']);

    // Seed an existing recall card to verify data preservation
    await db.recallCards.put({
      wordId: 'word:v1:abandon',
      fsrs: {
        state: 'review',
        dueAt: 2000,
        lastReviewAt: 1000,
        stability: 2.5,
        difficulty: 5,
        elapsedDays: 1,
        scheduledDays: 2,
        learningSteps: 0,
        reps: 1,
        lapses: 0,
      },
      firstLearnedAt: 1000,
      learningCount: 1,
      reviewCount: 1,
    });

    renderApp(bookPath(book.id));
    expect(await screen.findByRole('heading', { name: '旧词本' })).toBeTruthy();

    // Rename
    await user.click(screen.getByRole('button', { name: '单词本更多操作' }));
    let sheet = await screen.findByRole('dialog', { name: '旧词本' });
    await user.click(within(sheet).getByRole('button', { name: '重命名' }));
    const renameDialog = await screen.findByRole('dialog', { name: '重命名单词本' });
    const nameInput = within(renameDialog).getByLabelText('新名称');
    await user.clear(nameInput);
    await user.type(nameInput, '真题高频');
    await user.click(within(renameDialog).getByRole('button', { name: '保存名称' }));
    expect(await screen.findByRole('heading', { name: '真题高频' })).toBeTruthy();

    // Copy wordbook
    await user.click(screen.getByRole('button', { name: '单词本更多操作' }));
    sheet = await screen.findByRole('dialog', { name: '真题高频' });
    await user.click(within(sheet).getByRole('button', { name: '复制单词本' }));
    await vi.waitFor(async () => {
      const all = await listWordbooks();
      expect(all.some((b) => b.name === '真题高频（副本）')).toBe(true);
    });

    // Delete wordbook with confirmation
    await user.click(screen.getByRole('button', { name: '单词本更多操作' }));
    sheet = await screen.findByRole('dialog', { name: '真题高频' });
    await user.click(within(sheet).getByRole('button', { name: '删除单词本' }));
    const confirm = await screen.findByRole('dialog', { name: '删除「真题高频」？' });
    expect(within(confirm).getByText(/学习记录、笔记和自定义词条都会保留/)).toBeTruthy();
    await user.click(within(confirm).getByRole('button', { name: '删除单词本' }));

    expect(await screen.findByRole('heading', { name: '单词本' })).toBeTruthy();

    // Verify global recall card was NOT deleted
    const preservedCard = await db.recallCards.get('word:v1:abandon');
    expect(preservedCard?.firstLearnedAt).toBe(1000);
  });

  it('支持批量复制、移动和移出成员，并正确同步数据库', async () => {
    const user = userEvent.setup();
    const version = await seedDictionary([
      { word: 'apple', translation: 'n. 苹果' },
      { word: 'banana', translation: 'n. 香蕉' },
      { word: 'cherry', translation: 'n. 樱桃' },
    ]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    const source = await createWordbook('源词本');
    const dest = await createWordbook('目标词本');
    await addWordbookWords(source.id, ['word:v1:apple', 'word:v1:banana', 'word:v1:cherry']);

    renderApp(bookPath(source.id));
    expect(await screen.findByText('apple')).toBeTruthy();

    // Enter select mode and copy apple -> dest
    await user.click(screen.getByRole('button', { name: '选择' }));
    await user.click(screen.getByRole('checkbox', { name: /apple/ }));
    await user.click(screen.getByRole('button', { name: '复制到…' }));
    let picker = await screen.findByRole('dialog', { name: '复制到其他单词本' });
    await user.click(within(picker).getByRole('option', { name: /目标词本/ }));

    await vi.waitFor(async () => {
      expect((await listWordbookWords(dest.id)).total).toBe(1);
    });
    expect((await listWordbookWords(source.id)).total).toBe(3);

    // Move banana -> dest (requires confirmation)
    await user.click(screen.getByRole('button', { name: '选择' }));
    await user.click(screen.getByRole('checkbox', { name: /banana/ }));
    await user.click(screen.getByRole('button', { name: '移动到…' }));
    picker = await screen.findByRole('dialog', { name: '移动到其他单词本' });
    await user.click(within(picker).getByRole('option', { name: /目标词本/ }));
    const moveConfirm = await screen.findByRole('dialog', { name: '移动单词' });
    await user.click(within(moveConfirm).getByRole('button', { name: '确认移动' }));

    await vi.waitFor(async () => {
      expect((await listWordbookWords(dest.id)).total).toBe(2);
      expect((await listWordbookWords(source.id)).total).toBe(2);
    });

    // Remove cherry from source
    await user.click(screen.getByRole('button', { name: '选择' }));
    await user.click(screen.getByRole('checkbox', { name: /cherry/ }));
    await user.click(screen.getByRole('button', { name: '移出' }));
    const removeConfirm = await screen.findByRole('dialog', { name: /移出 1 个单词/ });
    await user.click(within(removeConfirm).getByRole('button', { name: '移出' }));

    await vi.waitFor(async () => {
      expect((await listWordbookWords(source.id)).total).toBe(1);
    });
  });

  it('支持分页加载更多与单词本内成员搜索', async () => {
    const user = userEvent.setup();
    const entries = Array.from({ length: 55 }, (_, i) => ({
      word: `word${String(i + 1).padStart(2, '0')}`,
      translation: i === 53 ? '特殊含义词条' : `普通释义 ${i + 1}`,
    }));
    const version = await seedDictionary(entries);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    const book = await createWordbook('大词本');
    await addWordbookWords(
      book.id,
      entries.map((entry) => `word:v1:${entry.word}` as const),
    );

    renderApp(bookPath(book.id));

    expect(await screen.findByText('word01')).toBeTruthy();
    expect(screen.queryByText('word54')).toBeNull();

    // Load more pagination
    const loadMoreBtn = screen.getByRole('button', { name: /加载更多（已显示 50 \/ 55）/ });
    await user.click(loadMoreBtn);
    expect(await screen.findByText('word54')).toBeTruthy();

    // Search member by translation
    const searchInput = screen.getByLabelText('搜索单词本成员');
    await user.type(searchInput, '特殊含义');
    expect(await screen.findByText('共匹配 1 条')).toBeTruthy();
    expect(screen.getByText('word54')).toBeTruthy();
    expect(screen.queryByText('word01')).toBeNull();
  });
});
