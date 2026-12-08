// @vitest-environment jsdom
import { cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bookImportPath } from '../../components/format';
import { db } from '../../db/instance';
import { saveCustomWord } from '../../services/dictionary';
import { createWordbook, listWordbookWords } from '../../services/wordbooks';
import { renderApp, resetDb, seedDictionary } from './helpers';
import { dictionaryInitController } from './mock-dictionary-init';

const importInterceptor = vi.hoisted(() => ({
  onImportInput: null as null | ((...args: unknown[]) => Promise<unknown>),
}));

vi.mock('../../services/dictionary-init', async () => {
  const mod = await import('./mock-dictionary-init');
  return mod.dictionaryInitMock;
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
  });

  afterEach(() => {
    cleanup();
    importInterceptor.onImportInput = null;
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
    const keepHeading = screen.getByText('keepword').closest('[class*="itemBox"]') as HTMLElement;
    await user.click(within(keepHeading).getByRole('button', { name: '编辑释义' }));
    await user.type(within(keepHeading).getByLabelText('中文释义'), '保留词释义');
    await user.click(within(keepHeading).getByRole('button', { name: '保存释义' }));

    await vi.waitFor(async () => {
      const saved = await db.customWords.get('word:v1:keepword');
      expect(saved?.translation).toBe('保留词释义');
    });

    // 3. Delete empty unmatched placeholder "delword" -> removed from book AND customWords cleaned
    const delHeading = screen.getByText('delword').closest('[class*="itemBox"]') as HTMLElement;
    await user.click(within(delHeading).getByRole('button', { name: '删除' }));
    const confirm = await screen.findByRole('dialog', { name: '删除未匹配词「delword」？' });
    await user.click(within(confirm).getByRole('button', { name: '删除' }));

    await vi.waitFor(async () => {
      expect(await db.customWords.get('word:v1:delword')).toBeUndefined();
      const words = await listWordbookWords(book.id);
      const ids = words.items.map((item) => item.detail.wordId);
      expect(ids).toContain('word:v1:Abc');
      expect(ids).toContain('word:v1:keepword');
      expect(ids).not.toContain('word:v1:delword');
    });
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
});
