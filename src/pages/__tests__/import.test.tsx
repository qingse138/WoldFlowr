// @vitest-environment jsdom
import { act, cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bookImportPath } from '../../components/format';
import { db } from '../../db/instance';
import { saveCustomWord } from '../../services/dictionary';
import { addWordbookWords, createWordbook, listWordbookWords } from '../../services/wordbooks';
import { renderApp, resetDb, seedDictionary } from './helpers';
import { dictionaryInitController } from './mock-dictionary-init';

const importInterceptor = vi.hoisted(() => ({
  onImportInput: null as null | ((...args: unknown[]) => Promise<unknown>),
  onSaveCustomWord: null as null | ((...args: unknown[]) => Promise<unknown>),
}));

vi.mock('../../services/dictionary-init', async () => {
  const mod = await import('./mock-dictionary-init');
  return mod.dictionaryInitMock;
});

vi.mock('../../services/dictionary', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/dictionary')>();
  return {
    ...actual,
    saveCustomWord: (...args: Parameters<typeof actual.saveCustomWord>) => {
      if (importInterceptor.onSaveCustomWord) {
        return importInterceptor.onSaveCustomWord(...args) as ReturnType<
          typeof actual.saveCustomWord
        >;
      }
      return actual.saveCustomWord(...args);
    },
  };
});

vi.mock('../../services/word-import', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/word-import')>();
  return {
    ...actual,
    importWordInput: (...args: Parameters<typeof actual.importWordInput>) => {
      if (importInterceptor.onImportInput) {
        return importInterceptor.onImportInput(...args) as ReturnType<typeof actual.importWordInput>;
      }
      return actual.importWordInput(...args);
    },
  };
});

function makeFile(content: string | Uint8Array, name: string, type = 'text/plain'): File {
  const bytes =
    typeof content === 'string' ? new TextEncoder().encode(content) : content;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const file = new File([copy], name, { type });
  if (typeof file.arrayBuffer !== 'function') {
    Object.defineProperty(file, 'arrayBuffer', {
      value: async () => copy.buffer.slice(0),
    });
  }
  return file;
}

describe('多格式单词导入流程', () => {
  beforeEach(async () => {
    await resetDb();
    dictionaryInitController.reset();
    importInterceptor.onImportInput = null;
    importInterceptor.onSaveCustomWord = null;
  });

  afterEach(() => {
    cleanup();
    importInterceptor.onImportInput = null;
    importInterceptor.onSaveCustomWord = null;
  });

  it('支持手动单个、批量粘贴、TXT、CSV、JSON 五种导入方式并展示真实计数', async () => {
    const user = userEvent.setup();
    const version = await seedDictionary([
      { word: 'apple', translation: 'n. 苹果' },
      { word: 'banana', translation: 'n. 香蕉' },
      { word: 'cherry', translation: 'n. 樱桃' },
      { word: 'date', translation: 'n. 日期' },
      { word: 'elderberry', translation: 'n. 接骨木果' },
      { word: 'fig', translation: 'n. 无花果' },
    ]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    const book = await createWordbook('水果词表');
    renderApp(bookImportPath(book.id));

    // Empty manual input -> button disabled
    const submitBtn = await screen.findByRole('button', { name: '开始导入' });
    expect((submitBtn as HTMLButtonElement).disabled).toBe(true);

    // 1. Manual single word
    await user.type(screen.getByLabelText('单词'), 'apple');
    await user.click(screen.getByRole('button', { name: '开始导入' }));
    expect(await screen.findByText('导入结果')).toBeTruthy();
    expect(screen.getByText('其中 1 个匹配词典')).toBeTruthy();
    expect((await listWordbookWords(book.id)).total).toBe(1);

    // 2. Paste batch (includes duplicate apple + new banana + unmatched zzqxw)
    await user.click(screen.getByRole('button', { name: '继续导入' }));
    await user.click(screen.getByRole('radio', { name: '批量粘贴' }));
    await user.type(screen.getByLabelText('粘贴单词列表'), 'apple, banana\nzzqxw');
    await user.click(screen.getByRole('button', { name: '开始导入' }));
    expect(await screen.findByText('其中 1 个匹配词典')).toBeTruthy();
    expect(screen.getByText('未匹配词条（1）')).toBeTruthy();
    expect((await listWordbookWords(book.id)).total).toBe(3);

    // 3. TXT file
    await user.click(screen.getByRole('button', { name: '继续导入' }));
    await user.click(screen.getByRole('radio', { name: '文件' }));
    await user.upload(
      screen.getByLabelText('选择导入文件'),
      makeFile('cherry; date', 'words.txt', 'text/plain'),
    );
    expect(await screen.findByText('识别到 2 个单词')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '开始导入' }));
    expect(await screen.findByText('其中 2 个匹配词典')).toBeTruthy();
    expect((await listWordbookWords(book.id)).total).toBe(5);

    // 4. CSV file (single column)
    await user.click(screen.getByRole('button', { name: '继续导入' }));
    await user.click(screen.getByRole('radio', { name: '文件' }));
    await user.upload(
      screen.getByLabelText('选择导入文件'),
      makeFile('Word\nelderberry', 'words.csv', 'text/csv'),
    );
    expect(await screen.findByText(/识别到 1 个单词/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '开始导入' }));
    expect(await screen.findByText('其中 1 个匹配词典')).toBeTruthy();
    expect((await listWordbookWords(book.id)).total).toBe(6);

    // 5. JSON file
    await user.click(screen.getByRole('button', { name: '继续导入' }));
    await user.click(screen.getByRole('radio', { name: '文件' }));
    await user.upload(
      screen.getByLabelText('选择导入文件'),
      makeFile(JSON.stringify({ words: ['fig'] }), 'words.json', 'application/json'),
    );
    expect(await screen.findByText('识别到 1 个单词')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '开始导入' }));
    expect(await screen.findByText('其中 1 个匹配词典')).toBeTruthy();
    expect((await listWordbookWords(book.id)).total).toBe(7);
  });

  it('多列 CSV 必须先选列才允许导入，支持无表头选项及 GB18030 编码恢复', async () => {
    const user = userEvent.setup();
    const version = await seedDictionary([
      { word: 'abandon', translation: 'vt. 放弃' },
      { word: 'ability', translation: 'n. 能力' },
    ]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    const book = await createWordbook('CSV测试本');
    renderApp(bookImportPath(book.id));

    await user.click(await screen.findByRole('radio', { name: '文件' }));

    // Multi-column CSV with unknown headers -> cannot import until column selected
    const multiColCsv = makeFile(
      'colA,colB\n1,abandon\n2,ability',
      'multi.csv',
      'text/csv',
    );
    await user.upload(screen.getByLabelText('选择导入文件'), multiColCsv);

    expect(await screen.findByText(/无法自动确定单词列/)).toBeTruthy();
    expect((screen.getByRole('button', { name: '开始导入' }) as HTMLButtonElement).disabled).toBe(true);

    // Switch to "无表头" (keeps first row as data) and choose column 2 ("第 2 列")
    await user.click(screen.getByRole('radio', { name: '无表头' }));
    const colGroup = await screen.findByRole('radiogroup', { name: '单词所在列' });
    await user.click(within(colGroup).getByRole('radio', { name: '第 2 列' }));

    expect(await screen.findByText(/共 3 行数据 · 识别到 3 个单词/)).toBeTruthy();

    // Switch to "首行是表头" -> first row treated as header "colA", "colB"
    await user.click(screen.getByRole('radio', { name: '首行是表头' }));
    const headerColGroup = await screen.findByRole('radiogroup', { name: '单词所在列' });
    await user.click(within(headerColGroup).getByRole('radio', { name: 'colB' }));
    expect(await screen.findByText(/共 2 行数据 · 识别到 2 个单词/)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '开始导入' }));
    expect(await screen.findByText('其中 2 个匹配词典')).toBeTruthy();

    // GB18030 file: header "苹果" (C6 BB B9 FB), comma, "Note", newline, "abandon,1"
    await user.click(screen.getByRole('button', { name: '继续导入' }));
    await user.click(screen.getByRole('radio', { name: '文件' }));
    const gbBytes = new Uint8Array([
      0xc6, 0xbb, 0xb9, 0xfb, 0x2c, 0x4e, 0x6f, 0x74, 0x65, 0x0a,
      ...new TextEncoder().encode('abandon,1\n'),
    ]);
    await user.upload(
      screen.getByLabelText('选择导入文件'),
      makeFile(gbBytes, 'legacy-excel.csv', 'text/csv'),
    );

    // Auto (UTF-8) fails with encoding message
    expect(await screen.findByText(/无法用所选编码读取/)).toBeTruthy();

    // Switch encoding to GB18030 -> decodes "苹果" header cleanly
    await user.selectOptions(screen.getByLabelText('文件编码'), 'gb18030');
    await user.click(screen.getByRole('radio', { name: '首行是表头' }));
    const gbCols = await screen.findByRole('radiogroup', { name: '单词所在列' });
    await user.click(within(gbCols).getByRole('radio', { name: '苹果' }));
    expect(await screen.findByText(/识别到 1 个单词/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '开始导入' }));
    expect(await screen.findByText('导入结果')).toBeTruthy();
  });

  it('支持未匹配词编辑释义、安全删除空白占位以及大小写歧义选择导入', async () => {
    const user = userEvent.setup();
    const version = await seedDictionary([
      { word: 'ABC', translation: 'n. 基础知识' },
    ]);
    await saveCustomWord({ word: 'Abc', translation: '自定义缩写' });
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    const book = await createWordbook('综合结果本');
    renderApp(bookImportPath(book.id));

    await user.click(await screen.findByRole('radio', { name: '批量粘贴' }));
    await user.type(screen.getByLabelText('粘贴单词列表'), 'abc\nkeepword\ndelword');
    await user.click(screen.getByRole('button', { name: '开始导入' }));

    // 1. Ambiguous choice for "abc"
    expect(await screen.findByText('待选择的大小写歧义（1）')).toBeTruthy();
    const ambGroup = screen.getByRole('radiogroup', { name: '选择 abc 的词条' });
    await user.click(await within(ambGroup).findByRole('radio', { name: /Abc/ }));
    await user.click(screen.getByRole('button', { name: '加入所选（1）' }));

    await vi.waitFor(() => {
      expect(screen.queryByText(/待选择的大小写歧义/)).toBeNull();
    });

    // 2. Edit unmatched word "keepword"
    const keepGroup = screen.getByRole('group', { name: '未匹配词条 keepword' });
    await user.click(within(keepGroup).getByRole('button', { name: '编辑释义' }));
    await user.type(await within(keepGroup).findByLabelText('中文释义'), '保留词释义');
    await user.click(within(keepGroup).getByRole('button', { name: '保存释义' }));

    await vi.waitFor(async () => {
      const saved = await db.customWords.get('word:v1:keepword');
      expect(saved?.translation).toBe('保留词释义');
    });

    // 3. Delete unmatched "delword" and its unreferenced import placeholder.
    const delGroup = screen.getByRole('group', { name: '未匹配词条 delword' });
    await user.click(within(delGroup).getByRole('button', { name: '删除' }));
    const confirm = await screen.findByRole('dialog', { name: '删除未匹配词「delword」？' });
    await user.click(within(confirm).getByRole('button', { name: '删除' }));

    await vi.waitFor(async () => {
      const words = await listWordbookWords(book.id);
      const ids = words.items.map((item) => item.detail.wordId);
      expect(ids).toContain('word:v1:Abc');
      expect(ids).toContain('word:v1:keepword');
      expect(ids).not.toContain('word:v1:delword');
      expect(await db.customWords.get('word:v1:delword')).toBeUndefined();
    });
  });

  it('P1-1：导入结果绑定原始目标单词本，结果页禁止切换目标本，路由切换时清理旧结果并丢弃过期异步响应', async () => {
    const user = userEvent.setup();
    const version = await seedDictionary([{ word: 'ABC', translation: 'n. 字母表' }]);
    await saveCustomWord({ word: 'Abc', translation: '自定义缩写' });
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    const bookA = await createWordbook('词本甲');
    const bookB = await createWordbook('词本乙');

    renderApp(bookImportPath(bookA.id));

    await user.click(await screen.findByRole('radio', { name: '批量粘贴' }));
    await user.type(screen.getByLabelText('粘贴单词列表'), 'abc\nonlyinbooka');
    await user.click(screen.getByRole('button', { name: '开始导入' }));

    expect(await screen.findByText('导入结果')).toBeTruthy();

    // Target wordbook switcher MUST be locked/disabled while import result is displayed
    const lockedSwitcher = screen.getByRole('button', {
      name: /本次导入目标单词本：词本甲/,
    }) as HTMLButtonElement;
    expect(lockedSwitcher.disabled).toBe(true);

    // Resolve ambiguous "abc" -> writes strictly to bookA, never bookB
    const ambGroup = screen.getByRole('radiogroup', { name: '选择 abc 的词条' });
    await user.click(await within(ambGroup).findByRole('radio', { name: /ABC/ }));
    await user.click(screen.getByRole('button', { name: '加入所选（1）' }));
    await vi.waitFor(() => {
      expect(screen.queryByText(/待选择的大小写歧义/)).toBeNull();
    });
    expect((await listWordbookWords(bookA.id)).total).toBe(2);
    expect((await listWordbookWords(bookB.id)).total).toBe(0);

    // Delete unmatched "onlyinbooka" -> removes strictly from bookA
    const unmatchedGroup = screen.getByRole('group', { name: '未匹配词条 onlyinbooka' });
    await user.click(within(unmatchedGroup).getByRole('button', { name: '删除' }));
    const confirm = await screen.findByRole('dialog', { name: '删除未匹配词「onlyinbooka」？' });
    expect(within(confirm).getByText(/将从「词本甲」移出该词/)).toBeTruthy();
    await user.click(within(confirm).getByRole('button', { name: '删除' }));

    await vi.waitFor(async () => {
      const wordsA = await listWordbookWords(bookA.id);
      expect(wordsA.items.map((w) => w.detail.wordId)).toEqual(['word:v1:ABC']);
      expect((await listWordbookWords(bookB.id)).total).toBe(0);
    });

    // Click "继续导入" -> switcher unlocks, switch to bookB, and verify stale async response on bookA cannot pollute bookB
    await user.click(screen.getByRole('button', { name: '继续导入' }));
    const unlockedSwitcher = screen.getByRole('button', {
      name: '选择目标单词本，当前为 词本甲',
    }) as HTMLButtonElement;
    expect(unlockedSwitcher.disabled).toBe(false);

    let resolveSlowImport!: (value: unknown) => void;
    importInterceptor.onImportInput = () =>
      new Promise((resolve) => {
        resolveSlowImport = resolve;
      });

    await user.click(screen.getByRole('radio', { name: '单个' }));
    await user.type(screen.getByLabelText('单词'), 'slowword');
    await user.click(screen.getByRole('button', { name: '开始导入' }));
    // Switcher is disabled during in-flight import
    expect(
      (screen.getByRole('button', { name: '选择目标单词本，当前为 词本甲' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    // Navigate away via main navigation -> confirm leave guard -> Wordbooks -> switch browsing to bookB -> Import while slow import is still pending
    const mainNav = screen.getByRole('navigation', { name: '主导航' });
    await user.click(within(mainNav).getByRole('link', { name: '单词本' }));
    const leaveDialog = await screen.findByRole('dialog', { name: '尚有未导入的内容' });
    await user.click(within(leaveDialog).getByRole('button', { name: '放弃并离开' }));
    await user.click(await screen.findByRole('button', { name: '切换浏览单词本：词本甲' }));
    const browserSheet = await screen.findByRole('dialog', { name: '选择浏览单词本' });
    await user.click(within(browserSheet).getByRole('option', { name: /词本乙/ }));
    await user.click(await screen.findByRole('button', { name: '导入单词' }));
    expect(
      await screen.findByRole('button', { name: '选择目标单词本，当前为 词本乙' }),
    ).toBeTruthy();

    // Resolve stale bookA import now -> must NOT render result on bookB's import page
    await act(async () => {
      resolveSlowImport({
        counts: { total: 1, added: 1, matched: 0, unmatched: 1, duplicate: 0, ambiguous: 0 },
        items: [{ input: 'slowword', wordId: 'word:v1:slowword', status: 'unmatched' }],
      });
    });
    expect(screen.queryByText('导入结果')).toBeNull();
    expect(screen.getByRole('button', { name: '开始导入' })).toBeTruthy();
  });

  it('P2-1 & P3-2：未匹配词展示既有个人释义、编辑与删除同步互斥，且跨标签页并发保存的释义在移出成员时绝不丢失', async () => {
    const user = userEvent.setup();
    await saveCustomWord({
      word: 'precustom',
      translation: '用户既有个人释义',
    });
    const otherBook = await createWordbook('其他单词本');
    const sharedCustom = await saveCustomWord({
      word: 'sharedterm',
      translation: '',
    });
    await addWordbookWords(otherBook.id, [sharedCustom.id]);

    const targetBook = await createWordbook('当前导入本');
    renderApp(bookImportPath(targetBook.id));

    await user.click(await screen.findByRole('radio', { name: '批量粘贴' }));
    await user.type(screen.getByLabelText('粘贴单词列表'), 'precustom\nsharedterm\ncrosstabword');
    await user.click(screen.getByRole('button', { name: '开始导入' }));

    // Pre-existing custom word shows its saved translation & badge
    const preGroup = await screen.findByRole('group', { name: '未匹配词条 precustom' });
    await vi.waitFor(() => {
      expect(within(preGroup).getByText('已有自定义释义')).toBeTruthy();
      expect(within(preGroup).getByText('用户既有个人释义')).toBeTruthy();
    });

    // Synchronous mutex: while saving an inline edit, Delete / Edit / Continue buttons are disabled
    let resolveSave!: (value: unknown) => void;
    importInterceptor.onSaveCustomWord = () =>
      new Promise((resolve) => {
        resolveSave = resolve;
      });

    const raceGroup = screen.getByRole('group', { name: '未匹配词条 crosstabword' });
    await user.click(within(raceGroup).getByRole('button', { name: '编辑释义' }));
    await user.type(await within(raceGroup).findByLabelText('中文释义'), '行内编辑中');
    await user.click(within(raceGroup).getByRole('button', { name: '保存释义' }));

    expect(
      (within(raceGroup).getByRole('button', { name: '删除' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole('button', { name: '继续导入' }) as HTMLButtonElement).disabled,
    ).toBe(true);

    importInterceptor.onSaveCustomWord = null;
    await act(async () => {
      const actualSaved = await saveCustomWord({
        word: 'crosstabword',
        translation: '行内编辑完成',
      });
      resolveSave(actualSaved);
    });
    expect(await within(raceGroup).findByText('已补充释义')).toBeTruthy();

    // Simulate another tab saving a brand-new translation right before user confirms deletion on ImportPage
    await user.click(within(raceGroup).getByRole('button', { name: '删除' }));
    const dialog = await screen.findByRole('dialog', { name: '删除未匹配词「crosstabword」？' });
    await saveCustomWord({
      word: 'crosstabword',
      translation: '跨标签页并发写入的重要释义',
    });
    await user.click(within(dialog).getByRole('button', { name: '删除' }));

    await vi.waitFor(() => {
      expect(screen.queryByRole('group', { name: '未匹配词条 crosstabword' })).toBeNull();
    });

    // Member removed from targetBook, counts updated, cross-tab custom translation & otherBook member 100% preserved
    const remainingTarget = await listWordbookWords(targetBook.id);
    expect(remainingTarget.items.map((i) => i.detail.wordId)).not.toContain('word:v1:crosstabword');
    expect((await db.customWords.get('word:v1:crosstabword'))?.translation).toBe(
      '跨标签页并发写入的重要释义',
    );
    expect((await listWordbookWords(otherBook.id)).total).toBe(1);
  });

  it('导入进行中防重复提交：连续点击只触发一次业务导入', async () => {
    const user = userEvent.setup();
    const book = await createWordbook('防抖测试本');

    let resolveImport!: (value: unknown) => void;
    const spy = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveImport = resolve;
        }),
    );
    importInterceptor.onImportInput = spy;

    renderApp(bookImportPath(book.id));

    await user.type(await screen.findByLabelText('单词'), 'hello');
    const submitBtn = screen.getByRole('button', { name: '开始导入' });

    await user.click(submitBtn);
    await user.click(submitBtn);
    expect(spy).toHaveBeenCalledTimes(1);

    resolveImport({
      counts: { total: 1, added: 1, matched: 0, unmatched: 1, duplicate: 0, ambiguous: 0 },
      items: [{ input: 'hello', wordId: 'word:v1:hello', status: 'unmatched' }],
    });
    expect(await screen.findByText('导入结果')).toBeTruthy();
  });

  it('并发编辑保留其他页面已保存的释义和当前行内草稿', async () => {
    const user = userEvent.setup();
    const book = await createWordbook('并发编辑本');
    renderApp(bookImportPath(book.id));
    await user.type(await screen.findByLabelText('单词'), 'sharedword');
    await user.click(screen.getByRole('button', { name: '开始导入' }));
    const group = await screen.findByRole('group', { name: '未匹配词条 sharedword' });
    await user.click(within(group).getByRole('button', { name: '编辑释义' }));
    const definition = (await within(group).findByLabelText('英文释义（选填）')) as HTMLTextAreaElement;
    await user.type(definition, 'A local draft');

    const current = await saveCustomWord({ word: 'sharedword', translation: '另一个页面保存的释义' });
    await user.click(within(group).getByRole('button', { name: '保存释义' }));
    expect(await within(group).findByText(/释义已在其他页面变更/)).toBeTruthy();
    expect(definition.value).toBe('A local draft');
    expect(await db.customWords.get(current.id)).toEqual(current);
  });

  it('占位清理事务失败后保留结果和成员，可从确认窗重试', async () => {
    const user = userEvent.setup();
    const book = await createWordbook('重试移出本');
    renderApp(bookImportPath(book.id));
    await user.type(await screen.findByLabelText('单词'), 'retryremove');
    await user.click(screen.getByRole('button', { name: '开始导入' }));
    const row = await screen.findByRole('group', { name: '未匹配词条 retryremove' });
    await user.click(within(row).getByRole('button', { name: '删除' }));
    const dialog = await screen.findByRole('dialog', { name: '删除未匹配词「retryremove」？' });
    const confirm = within(dialog).getByRole('button', { name: '删除' });
    const deletePlaceholder = vi.spyOn(db.customWords, 'delete')
      .mockRejectedValueOnce(new Error('占位清理失败'));

    try {
      await user.click(confirm);
      expect(await screen.findByText('操作失败，请稍后重试')).toBeTruthy();
      expect(screen.getByRole('group', { name: '未匹配词条 retryremove' })).toBeTruthy();
      expect((await listWordbookWords(book.id)).total).toBe(1);
    } finally {
      deletePlaceholder.mockRestore();
    }

    await user.click(confirm);
    await vi.waitFor(() => {
      expect(screen.queryByRole('group', { name: '未匹配词条 retryremove' })).toBeNull();
    });
    expect((await listWordbookWords(book.id)).total).toBe(0);
  });

  it('词典更新移除歧义候选后可按原拼写导入，并保留重复项的真实计数', async () => {
    const user = userEvent.setup();
    const version = await seedDictionary([{ word: 'CONSTRUCTOR' }, { word: 'Constructor' }]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });
    const book = await createWordbook('候选更新本');
    renderApp(bookImportPath(book.id));

    await user.click(await screen.findByRole('radio', { name: '批量粘贴' }));
    await user.type(screen.getByLabelText('粘贴单词列表'), 'constructor\nconstructor');
    await user.click(screen.getByRole('button', { name: '开始导入' }));
    const group = await screen.findByRole('radiogroup', { name: '选择 constructor 的词条' });
    expect((screen.getByRole('button', { name: '加入所选（0）' }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(within(group).getByRole('radio', { name: /CONSTRUCTOR/ }));

    await seedDictionary([{ word: 'apple' }]);
    await user.click(screen.getByRole('button', { name: '加入所选（1）' }));
    expect(await screen.findByText('候选已变化，请重新选择')).toBeTruthy();
    await user.click(within(group).getByRole('radio', { name: '按输入拼写导入' }));
    await user.click(screen.getByRole('button', { name: '加入所选（1）' }));

    expect(await screen.findByRole('group', { name: '未匹配词条 constructor' })).toBeTruthy();
    expect(screen.queryByText(/待选择的大小写歧义/)).toBeNull();
    const duplicateCount = screen.getByText('重复跳过').parentElement!;
    expect(within(duplicateCount).getByText('1')).toBeTruthy();
    expect((await listWordbookWords(book.id)).total).toBe(1);
  });
});
