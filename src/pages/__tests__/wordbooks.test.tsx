// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../App';
import { bookPath } from '../../components/format';
import { db } from '../../db/instance';
import {
  listLearningWords,
  type LearningWordListOptions,
  type LearningWordListPage,
} from '../../services/learning-word-list';
import { getSettings } from '../../services/settings';
import { importWordInput } from '../../services/word-import';
import {
  addWordbookWords,
  createWordbook,
  listWordbooks,
  listWordbookWords,
} from '../../services/wordbooks';
import { renderApp, resetDb, seedDictionary } from './helpers';
import { dictionaryInitController } from './mock-dictionary-init';

const wordbookListInterceptor = vi.hoisted(() => ({
  override: null as
    | null
    | ((id: string, options?: LearningWordListOptions) => Promise<LearningWordListPage> | null),
}));

vi.mock('../../services/dictionary-init', async () => {
  const mod = await import('./mock-dictionary-init');
  return mod.dictionaryInitMock;
});

vi.mock('../../services/learning-word-list', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/learning-word-list')>();
  return {
    ...actual,
    listLearningWords: (id: string, options?: LearningWordListOptions) => {
      const intercepted = wordbookListInterceptor.override?.(id, options) ?? null;
      if (intercepted) {
        return intercepted;
      }
      return actual.listLearningWords(id, options);
    },
  };
});

describe('单词本管理、切换、成员批量操作、分页与搜索', () => {
  beforeEach(async () => {
    await resetDb();
    dictionaryInitController.reset();
    wordbookListInterceptor.override = null;
  });

  afterEach(() => {
    cleanup();
    wordbookListInterceptor.override = null;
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
    const copyButton = within(sheet).getByRole('button', { name: '复制单词本' });
    act(() => {
      fireEvent.click(copyButton);
      fireEvent.click(copyButton);
    });
    expect(await screen.findByText('已复制为「真题高频（副本）」')).toBeTruthy();
    await vi.waitFor(async () => {
      const all = await listWordbooks();
      expect(all.map((b) => b.name).sort()).toEqual(['真题高频', '真题高频（副本）']);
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
    const loadMoreBtn = screen.getByRole<HTMLButtonElement>('button', { name: /加载更多（已显示 50 \/ 55）/ });
    await waitFor(() => expect(loadMoreBtn.disabled).toBe(false));
    await user.click(loadMoreBtn);
    expect(await screen.findByText('word54')).toBeTruthy();

    // Search member by translation
    const searchInput = screen.getByLabelText('搜索单词本成员');
    await user.type(searchInput, '特殊含义');
    expect(await screen.findByText('共匹配 1 条')).toBeTruthy();
    expect(screen.getByText('word54')).toBeTruthy();
    expect(screen.queryByText('word01')).toBeNull();
  });

  it('P2-3：加载更多慢响应期间快速切换单词本路由，旧单词本分页结果不会追加到新单词本', async () => {
    const user = userEvent.setup();
    const entriesA = Array.from({ length: 55 }, (_, i) => ({
      word: `alpha${String(i + 1).padStart(2, '0')}`,
      translation: `甲词义 ${i + 1}`,
    }));
    const entriesB = [
      { word: 'bravo01', translation: '乙词义 1' },
      { word: 'bravo02', translation: '乙词义 2' },
    ];
    const version = await seedDictionary([...entriesA, ...entriesB]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    const bookA = await createWordbook('大词本甲');
    const bookB = await createWordbook('小词本乙');
    await addWordbookWords(
      bookA.id,
      entriesA.map((e) => `word:v1:${e.word}` as const),
    );
    await addWordbookWords(
      bookB.id,
      entriesB.map((e) => `word:v1:${e.word}` as const),
    );

    let resolvePage2A!: (page: LearningWordListPage) => void;
    wordbookListInterceptor.override = (id, options) => {
      if (id === bookA.id && options?.offset === 50) {
        return new Promise<LearningWordListPage>((resolve) => {
          resolvePage2A = resolve;
        });
      }
      return null;
    };

    const router = createMemoryRouter([{ path: '*', element: <App /> }], {
      initialEntries: [bookPath(bookA.id)],
    });
    render(<RouterProvider router={router} />);
    expect(await screen.findByText('alpha01')).toBeTruthy();

    // Trigger page 2 load on bookA, then immediately switch route to bookB before it resolves
    const loadMore = screen.getByRole<HTMLButtonElement>('button', { name: /加载更多（已显示 50 \/ 55）/ });
    await waitFor(() => expect(loadMore.disabled).toBe(false));
    await user.click(loadMore);
    await vi.waitFor(() => expect(resolvePage2A).toBeTypeOf('function'));

    await act(async () => router.navigate(bookPath(bookB.id)));
    expect(await screen.findByText('bravo01')).toBeTruthy();

    // Resolve delayed page 2 of bookA -> must be completely ignored on bookB
    await act(async () => {
      resolvePage2A({
        total: 55,
        items: [
          {
            wordId: 'word:v1:alpha51',
            word: 'alpha51',
            position: 50,
            translation: '',
            recallStatus: 'unlearned',
            spellingStatus: 'unpracticed',
            firstLearnedAt: null,
            nextReviewAt: null,
            isDue: false,
          },
        ],
      });
    });

    expect(screen.getByText('bravo01')).toBeTruthy();
    expect(screen.getByText('bravo02')).toBeTruthy();
    expect(screen.queryByText('alpha51')).toBeNull();
  });

  it('先刷新已显示的词条，再追加下一页，且保留两个分页结果的新版释义', async () => {
    const user = userEvent.setup();
    const entries = Array.from({ length: 51 }, (_, index) => ({
      word: `member${String(index + 1).padStart(2, '0')}`,
      translation: `旧释义 ${index + 1}`,
    }));
    const version = await seedDictionary(entries);
    dictionaryInitController.reset({ availability: { status: 'available', activeVersion: version } });
    const book = await createWordbook('分页刷新本');
    await addWordbookWords(book.id, entries.map(({ word }) => `word:v1:${word}` as const));

    renderApp(bookPath(book.id));
    expect(await screen.findByText('旧释义 1')).toBeTruthy();

    const nextVersion = await seedDictionary(entries.map((entry, index) => ({
      ...entry, translation: `新释义 ${index + 1}`,
    })));
    const refreshedPage = await listLearningWords(book.id, { offset: 0, limit: 50 });
    let release!: () => void;
    const refresh = new Promise<LearningWordListPage>((resolve) => {
      release = () => resolve(refreshedPage);
    });
    wordbookListInterceptor.override = (id, options) =>
      id === book.id && options?.offset === 0 ? refresh : null;

    act(() => dictionaryInitController.emitAvailability({ status: 'available', activeVersion: nextVersion }));
    const loadMore = screen.getByRole<HTMLButtonElement>('button', { name: /加载更多（已显示 50 \/ 51）/ });
    expect(loadMore.disabled).toBe(true);
    expect(screen.getByText('旧释义 1')).toBeTruthy();

    await act(async () => release());
    expect(await screen.findByText('新释义 1')).toBeTruthy();
    await user.click(loadMore);
    expect(await screen.findByText('新释义 51')).toBeTruthy();
    expect(screen.queryByText(/^旧释义 /)).toBeNull();
  });

  it('P2-2 & P3-1：词典就绪后单词本详情静默补齐释义且保留当前多选状态；同帧重复提交新建单词本仅创建一本', async () => {
    const user = userEvent.setup();
    dictionaryInitController.reset({
      availability: { status: 'unavailable', activeVersion: null },
    });

    const router = createMemoryRouter([{ path: '*', element: <App /> }], {
      initialEntries: ['/books'],
    });
    render(<RouterProvider router={router} />);
    await user.click(await screen.findByRole('button', { name: '新建单词本' }));
    const createDialog = await screen.findByRole('dialog', { name: '新建单词本' });
    await user.type(within(createDialog).getByLabelText('单词本名称'), '防连点测试本');

    // Same-frame synchronous double submit must create only one wordbook
    const submitBtn = within(createDialog).getByRole('button', { name: '创建单词本' });
    const form = submitBtn.closest('form')!;
    act(() => {
      fireEvent.submit(form);
      fireEvent.submit(form);
    });

    await vi.waitFor(async () => {
      const books = await listWordbooks();
      expect(books.filter((b) => b.name === '防连点测试本')).toHaveLength(1);
    });

    const [created] = await listWordbooks();
    await importWordInput(created.id, { format: 'manual', text: 'abandon' });

    await act(async () => router.navigate(bookPath(created.id)));
    expect(await screen.findByText('未匹配')).toBeTruthy();

    // Enter select mode and select "abandon"
    await user.click(screen.getByRole('button', { name: '选择' }));
    await user.click(screen.getByRole('checkbox', { name: /abandon/ }));
    expect(screen.getByText('已选 1')).toBeTruthy();

    // Activate dictionary in background -> translation appears, "未匹配" vanishes, selection stays intact
    const version = await seedDictionary([{ word: 'abandon', translation: 'vt. 放弃, 抛弃' }]);
    act(() => {
      dictionaryInitController.emitAvailability({
        status: 'available',
        activeVersion: version,
      });
    });

    expect(await screen.findByText('vt. 放弃, 抛弃')).toBeTruthy();
    expect(screen.queryByText('未匹配')).toBeNull();
    expect(screen.getByText('已选 1')).toBeTruthy();
    expect(
      (screen.getByRole('checkbox', { name: /abandon/ }) as HTMLButtonElement).getAttribute(
        'aria-checked',
      ),
    ).toBe('true');
  });
});
