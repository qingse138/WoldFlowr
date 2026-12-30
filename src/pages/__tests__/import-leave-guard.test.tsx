// @vitest-environment jsdom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation, useNavigate, type NavigateFunction } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../App';
import { bookImportPath, bookPath } from '../../components/format';
import { userTableNames } from '../../db/database';
import { db } from '../../db/instance';
import { hasAppWrites } from '../../lib/app-writes';
import { createBackupService } from '../../services/backup';
import { readDataGeneration } from '../../services/data-generation';
import * as draftPreview from '../../services/import-draft-preview';
import * as imports from '../../services/word-import';
import * as books from '../../services/wordbooks';
import { resetDb, seedDictionary } from './helpers';
import { dictionaryInitController } from './mock-dictionary-init';

vi.mock('../../services/dictionary-init', async () => (await import('./mock-dictionary-init')).dictionaryInitMock);

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function snapshotAll16() {
  expect(userTableNames).toHaveLength(13);
  const userTables = Object.fromEntries(
    await Promise.all(userTableNames.map(async (name) => [name, await db[name].toArray()] as const)),
  );
  const runtimeState = await db.runtimeState.toArray();
  const dictionary = await db.dictionary.toArray();
  const dictionaryImports = await db.dictionaryImports.toArray();
  return { userTables, runtimeState, dictionary, dictionaryImports };
}

async function prepareSilentRestore() {
  const service = createBackupService(db);
  const validated = await service.validateBackup((await service.exportBackup()).text);
  return async () => {
    const prep = await service.prepareRestore(validated, await readDataGeneration(db));
    expect((await service.restoreBackup(prep, true)).status).toBe('restored');
  };
}

function makeFile(content: string, name: string, type: string): File {
  const bytes = new TextEncoder().encode(content);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const file = new File([copy], name, { type });
  if (typeof file.arrayBuffer !== 'function') {
    Object.defineProperty(file, 'arrayBuffer', { value: async () => copy.buffer.slice(0) });
  }
  return file;
}

async function mountImport(initialEntries: string[], strict = false) {
  let navigate!: NavigateFunction;
  function Probe() {
    navigate = useNavigate();
    return <output data-testid="ig-path">{useLocation().pathname}</output>;
  }
  const tree = (
    <MemoryRouter initialEntries={initialEntries} initialIndex={initialEntries.length - 1}>
      <Probe />
      <App />
    </MemoryRouter>
  );
  render(strict ? <StrictMode>{tree}</StrictMode> : tree);
  const path = () => screen.getByTestId('ig-path').textContent;
  const go = async (to: string | number) => {
    await act(async () => {
      if (typeof to === 'number') {
        await navigate(to);
      } else {
        await navigate(to);
      }
    });
  };
  return { path, go };
}

beforeEach(async () => {
  await resetDb();
  await db.runtimeState.put({ id: 'generation', value: 0 });
  const version = await seedDictionary([
    { word: 'apple', translation: 'n. 苹果' },
    { word: 'banana', translation: 'n. 香蕉' },
    { word: 'cherry', translation: 'n. 樱桃' },
    { word: 'US', translation: 'n. 美国' },
    { word: 'us', translation: 'pron. 我们' },
  ]);
  dictionaryInitController.reset({ availability: { status: 'available', activeVersion: version } });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('8D-3a-Fix-1 导入草稿离页确认回归 (IG-1..IG-30)', () => {
  it('IG-1, IG-2, IG-3, IG-10, IG-11, IG-12, IG-15, IG-16, IG-17, IG-18: 空页/空白文本不拦截；非空文本触发安全默认焦点、Escape/继续编辑保留、放弃并离开零写入、连点与重复确认隔离', async () => {
    const user = userEvent.setup();
    const book = await books.createWordbook('甲本');
    const pathA = bookImportPath(book.id);
    const before = await snapshotAll16();

    // IG-1: Empty import page leaves immediately without dialog
    const m1 = await mountImport(['/books', pathA]);
    await screen.findByRole('button', { name: '选择目标单词本，当前为 甲本' });
    await user.click(screen.getByRole('button', { name: '返回' }));
    expect(m1.path()).toBe('/books');
    expect(screen.queryByRole('dialog', { name: '尚有未导入的内容' })).toBeNull();
    cleanup();

    // IG-3: Whitespace-only manual & paste text does NOT prompt
    const m3 = await mountImport(['/books', pathA]);
    await screen.findByRole('button', { name: '选择目标单词本，当前为 甲本' });
    fireEvent.change(screen.getByLabelText('单词'), { target: { value: '   \t  ' } });
    await user.click(screen.getByRole('radio', { name: '批量粘贴' }));
    fireEvent.change(screen.getByLabelText('粘贴单词列表'), { target: { value: '  \n\t  ' } });
    await user.click(screen.getByRole('button', { name: '返回' }));
    expect(m3.path()).toBe('/books');
    expect(screen.queryByRole('dialog', { name: '尚有未导入的内容' })).toBeNull();
    cleanup();

    // IG-2, IG-10, IG-12, IG-15, IG-16, IG-17, IG-18, IG-11
    const m2 = await mountImport(['/books', pathA]);
    await screen.findByRole('button', { name: '选择目标单词本，当前为 甲本' });
    await user.click(screen.getByRole('radio', { name: '批量粘贴' }));
    const textarea = screen.getByLabelText('粘贴单词列表') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'apple banana' } });

    // IG-15: Bottom/sidebar nav click opens danger confirm with default focus on "继续编辑"
    const statsLink = screen.getByRole('link', { name: '统计' });
    await user.click(statsLink);
    const dialog = await screen.findByRole('dialog', { name: '尚有未导入的内容' });
    expect(within(dialog).getByText('离开后，当前输入、文件解析设置及歧义选择将丢失。')).toBeTruthy();
    const keepBtn = within(dialog).getByRole('button', { name: '继续编辑' });
    const leaveBtn = within(dialog).getByRole('button', { name: '放弃并离开' });
    expect(document.activeElement).toBe(keepBtn);

    // IG-12: Default Enter on focused "继续编辑" keeps editing (never triggers danger!)
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '尚有未导入的内容' })).toBeNull());
    expect(m2.path()).toBe(pathA);
    expect(textarea.value).toBe('apple banana');

    // IG-12: Escape equals "继续编辑"
    await user.click(screen.getByRole('button', { name: '返回' }));
    await screen.findByRole('dialog', { name: '尚有未导入的内容' });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '尚有未导入的内容' })).toBeNull());
    expect(m2.path()).toBe(pathA);
    expect(textarea.value).toBe('apple banana');

    // IG-16 & IG-17: Programmatic navigation + rapid double nav -> latest legitimate intent wins, single dialog
    await m2.go('/search');
    await m2.go('/statistics');
    const dialogs = screen.getAllByRole('dialog', { name: '尚有未导入的内容' });
    expect(dialogs).toHaveLength(1);

    // IG-18 & IG-11: Same-event-loop double confirm executes navigation ONCE to /statistics with ZERO DB writes
    const importSpy = vi.spyOn(imports, 'importWordInput');
    const createSpy = vi.spyOn(books, 'createWordbook');
    const confirmLeaveBtn = within(dialogs[0]).getByRole('button', { name: '放弃并离开' });
    act(() => {
      fireEvent.click(confirmLeaveBtn);
      fireEvent.click(confirmLeaveBtn);
    });
    await waitFor(() => expect(m2.path()).toBe('/statistics'));
    expect(importSpy).not.toHaveBeenCalled();
    expect(createSpy).not.toHaveBeenCalled();
    expect(await snapshotAll16()).toEqual(before);
  });

  it('IG-4, IG-5, IG-6, IG-7, IG-29, IG-30: TXT/CSV 文件与解析参数保留、解析在途离页、换文件取消旧预览、清除文件与 beforeunload 精确注册/清理', async () => {
    const user = userEvent.setup();
    const book = await books.createWordbook('文件本');
    const pathA = bookImportPath(book.id);

    const addSpy = vi.spyOn(window, 'addEventListener');
    const removeSpy = vi.spyOn(window, 'removeEventListener');

    const { path, go } = await mountImport(['/books', pathA]);
    await screen.findByRole('button', { name: '选择目标单词本，当前为 文件本' });

    // IG-30: Empty page must NOT register beforeunload
    expect(addSpy.mock.calls.filter(([type]) => type === 'beforeunload')).toHaveLength(0);

    // IG-4: TXT file triggers guard & registers beforeunload; clearing file unregisters beforeunload
    await user.click(screen.getByRole('radio', { name: '文件' }));
    const fileInput = screen.getByLabelText('选择导入文件') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [makeFile('apple\nbanana', 'list.txt', 'text/plain')] } });
    await screen.findByText('识别到 2 个单词');
    expect(addSpy.mock.calls.filter(([type]) => type === 'beforeunload').length).toBeGreaterThanOrEqual(1);

    await user.click(screen.getByRole('button', { name: '清除文件' }));
    await waitFor(() => expect(screen.queryByText('list.txt')).toBeNull());
    expect(removeSpy.mock.calls.filter(([type]) => type === 'beforeunload').length).toBeGreaterThanOrEqual(1);

    // After clearing file, leaving should NOT prompt
    await go('/search');
    expect(path()).toBe('/search');
    await go(pathA);
    await screen.findByRole('button', { name: '选择目标单词本，当前为 文件本' });

    // IG-5 & IG-6: CSV with modified encoding, delimiter, header & column preserved after "继续编辑"
    await user.click(screen.getByRole('radio', { name: '文件' }));
    const csvInput = screen.getByLabelText('选择导入文件') as HTMLInputElement;
    fireEvent.change(csvInput, {
      target: { files: [makeFile('ColA;ColB\napple;banana', 'words.csv', 'text/csv')] },
    });
    await screen.findByText('words.csv');
    fireEvent.change(screen.getByLabelText('文件编码'), { target: { value: 'gb18030' } });
    await user.click(screen.getByRole('radio', { name: '分号' }));
    await user.click(screen.getByRole('radio', { name: '首行是表头' }));
    await user.click(await screen.findByRole('radio', { name: 'ColB' }));
    await screen.findByText(/识别到 1 个单词/);

    await user.click(screen.getByRole('button', { name: '返回' }));
    const dialog = await screen.findByRole('dialog', { name: '尚有未导入的内容' });
    await user.click(within(dialog).getByRole('button', { name: '继续编辑' }));

    // All file state & CSV options preserved intact!
    expect(screen.getByText('words.csv')).toBeTruthy();
    expect((screen.getByLabelText('文件编码') as HTMLSelectElement).value).toBe('gb18030');
    expect(screen.getByRole('radio', { name: '分号' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('radio', { name: '首行是表头' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('radio', { name: 'ColB' }).getAttribute('aria-checked')).toBe('true');

    // IG-7 & IG-29: File parsing in flight triggers leave confirm, and replacing file cancels old preview cleanly
    const parseGate = deferred<imports.WordImportCsvPreview>();
    const origCsvPreview = imports.previewWordImportCsvFile;
    vi.spyOn(imports, 'previewWordImportCsvFile')
      .mockImplementationOnce(() => parseGate.promise)
      .mockImplementation(origCsvPreview);

    fireEvent.change(screen.getByLabelText('选择导入文件'), {
      target: { files: [makeFile('colA,colB\ncherry,apple', 'slow.csv', 'text/csv')] },
    });
    await screen.findByText('正在解析文件…');

    // Attempt to leave while parsing -> blocked!
    await go('/books');
    const parseDialog = await screen.findByRole('dialog', { name: '尚有未导入的内容' });
    await user.click(within(parseDialog).getByRole('button', { name: '继续编辑' }));
    expect(path()).toBe(pathA);

    // Replace file while old parse is still pending -> new parse wins, stale parse ignored
    fireEvent.change(screen.getByLabelText('选择导入文件'), {
      target: { files: [makeFile('cherry\nbanana', 'fast.txt', 'text/plain')] },
    });
    await screen.findByText('fast.txt');
    await screen.findByText('识别到 2 个单词');
    await act(async () => {
      parseGate.resolve({
        hasHeader: true,
        columns: [{ index: 0, header: 'stale' }],
        selectedColumn: 0,
        sampleRows: [['stale']],
        rowCount: 1,
        words: ['stale'],
      });
    });
    expect(screen.getByText('fast.txt')).toBeTruthy();
    expect(screen.queryByText('stale')).toBeNull();
  });

  it('IG-8, IG-9, IG-20, IG-21: 歧义待选/已选部分候选触发拦截且保留选择；全部导入成功无多余确认；导入失败后仍保护草稿', async () => {
    const user = userEvent.setup();
    const book = await books.createWordbook('歧义本');
    const pathA = bookImportPath(book.id);

    const { path, go } = await mountImport(['/books', pathA]);
    await screen.findByRole('button', { name: '选择目标单词本，当前为 歧义本' });

    // IG-21: Failed import preserves draft & keeps leave guard active
    const failSpy = vi.spyOn(imports, 'importWordInput').mockRejectedValueOnce(new Error('disk temporary error'));
    await user.click(screen.getByRole('radio', { name: '批量粘贴' }));
    fireEvent.change(screen.getByLabelText('粘贴单词列表'), { target: { value: 'apple Us' } });
    await user.click(screen.getByRole('button', { name: '开始导入' }));
    await screen.findByRole('alert');
    await go('/search');
    const failDialog = await screen.findByRole('dialog', { name: '尚有未导入的内容' });
    await user.click(within(failDialog).getByRole('button', { name: '继续编辑' }));
    expect((screen.getByLabelText('粘贴单词列表') as HTMLTextAreaElement).value).toBe('apple Us');
    failSpy.mockRestore();

    // IG-8 & IG-9: Submit with ambiguous 'Us' (matches US / us) -> partial success leaves ambiguous pending -> protected!
    await user.click(screen.getByRole('button', { name: '开始导入' }));
    await screen.findByText(/待选择的大小写歧义（1）/);

    // Select candidate 'US' (not submitted yet) -> leave attempt blocked & selection preserved on "继续编辑"
    const usRadio = screen.getByRole('radio', { name: /US/ }) as HTMLInputElement;
    await user.click(usRadio);
    expect(usRadio.checked).toBe(true);

    await user.click(screen.getByRole('button', { name: '查看单词本' }));
    const ambDialog = await screen.findByRole('dialog', { name: '尚有未导入的内容' });
    await user.click(within(ambDialog).getByRole('button', { name: '继续编辑' }));
    expect(path()).toBe(pathA);
    expect(usRadio.checked).toBe(true);

    // IG-20: Resolve all remaining ambiguous items -> NO remaining pending items -> leaves freely with ZERO prompt!
    await user.click(screen.getByRole('button', { name: '加入所选（1）' }));
    await waitFor(() => expect(screen.queryByText(/待选择的大小写歧义/)).toBeNull());
    await user.click(screen.getByRole('button', { name: '查看单词本' }));
    expect(path()).toBe(bookPath(book.id));
    expect(screen.queryByRole('dialog', { name: '尚有未导入的内容' })).toBeNull();
  });

  it('IG-19, IG-22, IG-23, IG-24, IG-25, IG-26, IG-27, IG-28: 目标切换保草稿、导入/创建在途不取消写事务、嵌套词本选择器、删目标恢复、A→B→A 隔离与完整恢复终态不被弹层绕过', async () => {
    const user = userEvent.setup();
    const a = await books.createWordbook('甲本');
    const b = await books.createWordbook('乙本');
    const pathA = bookImportPath(a.id);
    const pathB = bookImportPath(b.id);

    const { path, go } = await mountImport(['/books', pathA]);
    await screen.findByRole('button', { name: '选择目标单词本，当前为 甲本' });
    fireEvent.change(screen.getByLabelText('单词'), { target: { value: 'apple' } });

    // IG-19 & IG-24: Opening WordbookPicker and switching target A -> B keeps draft WITHOUT leave prompt
    await user.click(screen.getByRole('button', { name: '选择目标单词本，当前为 甲本' }));
    const picker = await screen.findByRole('dialog', { name: '选择导入目标单词本' });
    await user.click(within(picker).getByRole('option', { name: '乙本' }));
    await screen.findByRole('button', { name: '选择目标单词本，当前为 乙本' });
    expect(path()).toBe(pathB);
    expect((screen.getByLabelText('单词') as HTMLInputElement).value).toBe('apple');
    expect(screen.queryByRole('dialog', { name: '尚有未导入的内容' })).toBeNull();

    // After switching to B, leaving to /books DOES prompt!
    await go('/books');
    const dlg = await screen.findByRole('dialog', { name: '尚有未导入的内容' });
    await user.click(within(dlg).getByRole('button', { name: '继续编辑' }));
    expect(path()).toBe(pathB);

    // IG-25: Deleted target triggers in-place recovery while preserving draft & still guarding leave
    await user.click(screen.getByRole('button', { name: '选择目标单词本，当前为 乙本' }));
    const picker2 = await screen.findByRole('dialog', { name: '选择导入目标单词本' });
    const createGate = deferred<Awaited<ReturnType<typeof books.createWordbook>>>();
    const realCreate = books.createWordbook;
    const createSpy = vi.spyOn(books, 'createWordbook').mockImplementationOnce(async (name, gen) => {
      const created = await realCreate(name, gen);
      createGate.resolve(created);
      return created;
    });
    const origGetBook = books.getWordbook;
    vi.spyOn(books, 'getWordbook').mockResolvedValueOnce(null);
    fireEvent.change(within(picker2).getByLabelText('新建单词本'), { target: { value: '暂存本' } });
    await user.click(within(picker2).getByRole('button', { name: '创建' }));
    await createGate.promise;
    await screen.findByText(/该目标词本已不存在/);
    createSpy.mockRestore();
    vi.spyOn(books, 'getWordbook').mockImplementation(origGetBook);

    // Close recovery sheet and test IG-22: in-flight import write is NOT cancelled when leaving!
    await user.click(screen.getByRole('button', { name: '返回选择已有词本' }));
    await user.keyboard('{Escape}');
    const importEntered = deferred();
    const importGate = deferred();
    const realImport = imports.importWordInput;
    const importSpy = vi.spyOn(imports, 'importWordInput').mockImplementationOnce(async (...args) => {
      importEntered.resolve();
      await importGate.promise;
      return realImport(...args);
    });
    await user.click(screen.getByRole('button', { name: '开始导入' }));
    await importEntered.promise;
    expect(hasAppWrites()).toBe(true);

    // Leave while import is in flight -> confirm dialog appears, confirming leaves cleanly while write finishes
    await go('/search');
    const leaveInFlight = await screen.findByRole('dialog', { name: '尚有未导入的内容' });
    await user.click(within(leaveInFlight).getByRole('button', { name: '放弃并离开' }));
    await waitFor(() => expect(path()).toBe('/search'));

    importGate.resolve();
    await waitFor(() => expect(hasAppWrites()).toBe(false));
    expect(importSpy).toHaveBeenCalledTimes(1);
    expect(path()).toBe('/search'); // late callback does NOT pull user back!
    const membersAfter = await books.listWordbookWords(b.id);
    expect(membersAfter.total).toBe(1);
    importSpy.mockRestore();

    // IG-23 & IG-26: Target creation in flight with draft -> leaving does NOT cancel create & A->B->A stays isolated
    await go(pathA);
    await screen.findByRole('button', { name: '选择目标单词本，当前为 甲本' });
    fireEvent.change(screen.getByLabelText('单词'), { target: { value: 'cherry' } });
    await user.click(screen.getByRole('button', { name: '选择目标单词本，当前为 甲本' }));
    const picker3 = await screen.findByRole('dialog', { name: '选择导入目标单词本' });
    const createEntered = deferred();
    const createHold = deferred();
    const createSpy2 = vi.spyOn(books, 'createWordbook').mockImplementationOnce(async (...args) => {
      createEntered.resolve();
      await createHold.promise;
      return realCreate(...args);
    });
    fireEvent.change(within(picker3).getByLabelText('新建单词本'), { target: { value: '在途目标本' } });
    await user.click(within(picker3).getByRole('button', { name: '创建' }));
    await createEntered.promise;
    expect(hasAppWrites()).toBe(true);

    await go('/books');
    const leaveDuringCreate = await screen.findByRole('dialog', { name: '尚有未导入的内容' });
    await user.click(within(leaveDuringCreate).getByRole('button', { name: '放弃并离开' }));
    await waitFor(() => expect(path()).toBe('/books'));

    createHold.resolve();
    await waitFor(() => expect(hasAppWrites()).toBe(false));
    expect(createSpy2).toHaveBeenCalledTimes(1);
    expect(path()).toBe('/books');
    expect((await books.listWordbooks()).some((x) => x.name === '在途目标本')).toBe(true);
    createSpy2.mockRestore();

    // IG-27 & IG-28: Silent full restore terminal state MUST NOT be blocked by leave confirm dialog!
    await go(pathA);
    await screen.findByRole('button', { name: '选择目标单词本，当前为 甲本' });
    const restore = await prepareSilentRestore();
    fireEvent.change(screen.getByLabelText('单词'), { target: { value: 'banana' } });
    await user.click(screen.getByRole('button', { name: '选择目标单词本，当前为 甲本' }));
    const picker4 = await screen.findByRole('dialog', { name: '选择导入目标单词本' });
    const previewSpy = vi.spyOn(draftPreview, 'previewImportDraft');
    await restore();
    const snapAfterRestore = await snapshotAll16();

    // Attempting to create under stale generation -> rejected with DataGenerationError, zero writes
    fireEvent.change(within(picker4).getByLabelText('新建单词本'), { target: { value: '旧代次本' } });
    await user.click(within(picker4).getByRole('button', { name: '创建' }));
    await within(picker4).findByRole('alert');
    expect(await snapshotAll16()).toEqual(snapAfterRestore);
    expect(previewSpy).not.toHaveBeenCalled();
  });

  it('DG-1..DG-15 (AUDIT33-P2-2): 目标加载中/读取失败/不存在/原目标被删全链路保护、原地恢复、A→B→A 迟到隔离、CSV参数保留、无草稿无效深链与无广播恢复终态', async () => {
    const user = userEvent.setup();
    const bookA = await books.createWordbook('甲本');
    const bookB = await books.createWordbook('乙本');
    const bookC = await books.createWordbook('丙本');
    const pathA = bookImportPath(bookA.id);
    const pathB = bookImportPath(bookB.id);
    const pathC = bookImportPath(bookC.id);

    // DG-12: Invalid deep link with NO draft leaves freely without prompt
    const m12 = await mountImport(['/books', '/books/no-such-book/import']);
    await screen.findByText('找不到目标单词本');
    await user.click(screen.getByRole('button', { name: '返回单词本列表' }));
    expect(m12.path()).toBe('/books');
    expect(screen.queryByRole('dialog', { name: '尚有未导入的内容' })).toBeNull();
    cleanup();

    // DG-1, DG-2, DG-8, DG-9, DG-11, DG-14: Draft held across loading/nonexistent target & beforeunload active
    const addSpy = vi.spyOn(window, 'addEventListener');
    const removeSpy = vi.spyOn(window, 'removeEventListener');
    const m1 = await mountImport(['/books', pathA]);
    await screen.findByRole('button', { name: '选择目标单词本，当前为 甲本' });
    fireEvent.change(screen.getByLabelText('单词'), { target: { value: 'apple' } });
    const beforeUnloadAddsBefore = addSpy.mock.calls.filter(([t]) => t === 'beforeunload').length;
    expect(beforeUnloadAddsBefore).toBeGreaterThanOrEqual(1);

    // DG-11: Valid switch A -> B preserves draft WITHOUT leave confirm
    await m1.go(pathB);
    await screen.findByRole('button', { name: '选择目标单词本，当前为 乙本' });
    expect((screen.getByLabelText('单词') as HTMLInputElement).value).toBe('apple');
    expect(screen.queryByRole('dialog', { name: '尚有未导入的内容' })).toBeNull();

    // DG-2 & DG-8 & DG-14: Hanging load on nonexistent B -> bottom nav blocked, cancel keeps loading & finishes cleanly
    const loadGate = deferred<Awaited<ReturnType<typeof books.getWordbook>>>();
    const realGetBook = books.getWordbook;
    const getSpy = vi.spyOn(books, 'getWordbook').mockImplementationOnce(() => loadGate.promise);
    const removesBeforeLoad = removeSpy.mock.calls.filter(([t]) => t === 'beforeunload').length;
    await m1.go('/books/nonexistent-id/import');
    await screen.findByText('正在加载…');
    // beforeunload must NOT have been removed during loading!
    expect(removeSpy.mock.calls.filter(([t]) => t === 'beforeunload').length).toBe(removesBeforeLoad);

    await user.click(screen.getByRole('link', { name: '统计' }));
    const loadingDlg = await screen.findByRole('dialog', { name: '尚有未导入的内容' });
    await user.click(within(loadingDlg).getByRole('button', { name: '继续编辑' }));
    expect(m1.path()).toBe('/books/nonexistent-id/import');

    // DG-1: Resolve nonexistent -> still protected when attempting to leave to /search!
    loadGate.resolve(null);
    await screen.findByText('找不到目标单词本');
    await m1.go('/search');
    const missingDlg = await screen.findByRole('dialog', { name: '尚有未导入的内容' });
    await user.click(within(missingDlg).getByRole('button', { name: '继续编辑' }));
    expect(m1.path()).toBe('/books/nonexistent-id/import');
    // Recovery action returns to last valid book (乙本) preserving 'apple'!
    getSpy.mockRestore();
    await user.click(screen.getByRole('button', { name: '返回原目标并保留草稿' }));
    await screen.findByRole('button', { name: '选择目标单词本，当前为 乙本' });
    expect((screen.getByLabelText('单词') as HTMLInputElement).value).toBe('apple');

    // DG-9: Confirm "放弃并离开" during target loading leaves cleanly with zero writes
    const snapBeforeLeave = await snapshotAll16();
    const hangGate9 = deferred<Awaited<ReturnType<typeof books.getWordbook>>>();
    const getSpy9 = vi.spyOn(books, 'getWordbook').mockImplementationOnce(() => hangGate9.promise);
    await m1.go('/books/hang-leave/import');
    await screen.findByText('正在加载…');
    await m1.go('/search');
    const dlg9 = await screen.findByRole('dialog', { name: '尚有未导入的内容' });
    await user.click(within(dlg9).getByRole('button', { name: '放弃并离开' }));
    await waitFor(() => expect(m1.path()).toBe('/search'));
    hangGate9.resolve(null);
    getSpy9.mockRestore();
    expect(await snapshotAll16()).toEqual(snapBeforeLeave);
    cleanup();

    // DG-3, DG-7, DG-15: Load failure -> guarded, read-only retry succeeds, A->B->A stale load ignored!
    const m3 = await mountImport(['/books', pathA]);
    await screen.findByRole('button', { name: '选择目标单词本，当前为 甲本' });
    fireEvent.change(screen.getByLabelText('单词'), { target: { value: 'banana' } });

    const failGetSpy = vi.spyOn(books, 'getWordbook').mockRejectedValueOnce(new Error('transient book read error'));
    await m3.go(pathB);
    await screen.findByText('目标词本读取失败，当前草稿仍保留在此页。');
    await m3.go('/books');
    const errDlg = await screen.findByRole('dialog', { name: '尚有未导入的内容' });
    await user.click(within(errDlg).getByRole('button', { name: '继续编辑' }));
    expect(m3.path()).toBe(pathB);

    // DG-15: Read-only retry succeeds -> restores full editor with 'banana' intact and zero writes!
    const snapBeforeRetry = await snapshotAll16();
    failGetSpy.mockRestore();
    await user.click(screen.getByRole('button', { name: '重新读取' }));
    await screen.findByRole('button', { name: '选择目标单词本，当前为 乙本' });
    expect((screen.getByLabelText('单词') as HTMLInputElement).value).toBe('banana');
    expect(await snapshotAll16()).toEqual(snapBeforeRetry);

    // DG-7: A -> slow B -> A -> late B resolution ignored!
    const slowB = deferred<Awaited<ReturnType<typeof books.getWordbook>>>();
    const getSpy7 = vi.spyOn(books, 'getWordbook').mockImplementationOnce(() => slowB.promise);
    await m3.go(pathA);
    await screen.findByText('正在加载…');
    getSpy7.mockRestore();
    await m3.go(pathB);
    await screen.findByRole('button', { name: '选择目标单词本，当前为 乙本' });
    await act(async () => {
      slowB.resolve(bookA);
    });
    expect(m3.path()).toBe(pathB);
    expect(screen.getByRole('button', { name: '选择目标单词本，当前为 乙本' })).toBeTruthy();
    cleanup();

    // DG-4, DG-5, DG-6, DG-10: CSV file + options preserved when both A & B are deleted -> pick C cleanly!
    const m6 = await mountImport(['/books', pathA]);
    await screen.findByRole('button', { name: '选择目标单词本，当前为 甲本' });
    await user.click(screen.getByRole('radio', { name: '文件' }));
    fireEvent.change(screen.getByLabelText('选择导入文件'), {
      target: { files: [makeFile('ColA;ColB\napple;cherry', 'recover.csv', 'text/csv')] },
    });
    await screen.findByText('recover.csv');
    fireEvent.change(screen.getByLabelText('文件编码'), { target: { value: 'gb18030' } });
    await user.click(screen.getByRole('radio', { name: '分号' }));
    await user.click(screen.getByRole('radio', { name: '首行是表头' }));
    await user.click(await screen.findByRole('radio', { name: 'ColB' }));
    await screen.findByText(/识别到 1 个单词/);

    // Delete both A and B (DG-4, DG-5, DG-6) then navigate to B
    await books.deleteWordbook(bookA.id, 0);
    await books.deleteWordbook(bookB.id, 0);
    await m6.go(pathB);
    await screen.findByText('找不到目标单词本');

    // Trying to return to deleted A informs user cleanly without losing draft
    await user.click(screen.getByRole('button', { name: '返回原目标并保留草稿' }));
    await screen.findByText('原目标也已不可用，请重新选择。');

    // Pick C via in-place WordbookPicker -> CSV file + all parsing options preserved intact (DG-10)!
    await user.click(screen.getByRole('button', { name: '重新选择目标词本' }));
    const pickC = await screen.findByRole('dialog', { name: '重新选择目标词本' });
    await user.click(within(pickC).getByRole('option', { name: /丙本/ }));
    await screen.findByRole('button', { name: '选择目标单词本，当前为 丙本' });
    expect(m6.path()).toBe(pathC);
    expect(screen.getByText('recover.csv')).toBeTruthy();
    expect((screen.getByLabelText('文件编码') as HTMLSelectElement).value).toBe('gb18030');
    expect(screen.getByRole('radio', { name: '分号' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('radio', { name: '首行是表头' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('radio', { name: 'ColB' }).getAttribute('aria-checked')).toBe('true');
    cleanup();

    // DG-13: Silent full restore while in failed/invalid target -> enters restore terminal state & does NOT trap leave!
    const m13 = await mountImport(['/books', pathC]);
    await screen.findByRole('button', { name: '选择目标单词本，当前为 丙本' });
    fireEvent.change(screen.getByLabelText('单词'), { target: { value: 'apple' } });
    const restore = await prepareSilentRestore();
    await m13.go('/books/missing-after-restore/import');
    await screen.findByText('找不到目标单词本');
    await restore();
    const afterRestoreSnap = await snapshotAll16();
    await user.click(screen.getByRole('button', { name: '返回原目标并保留草稿' }));
    await screen.findByText('数据已恢复');
    expect(screen.getByRole('link', { name: '在新页面重新打开单词本' })).toBeTruthy();
    // Restore terminal releases leave confirm dialog so user is never trapped
    await m13.go('/books');
    expect(m13.path()).toBe('/books');
    expect(screen.queryByRole('dialog', { name: '尚有未导入的内容' })).toBeNull();
    expect(await snapshotAll16()).toEqual(afterRestoreSnap);
    void realGetBook;
  });

  it('MT-1..MT-12 (AUDIT33-P3-1): 多导入页签草稿独立保护、已提交页签清理零重复导入、剩余页签可继续编辑导入、目标切换保留与放弃不持久化', async () => {
    const user = userEvent.setup();
    const bookA = await books.createWordbook('多页签甲本');
    const bookB = await books.createWordbook('多页签乙本');
    const pathA = bookImportPath(bookA.id);
    const pathB = bookImportPath(bookB.id);

    // MT-1, MT-7, MT-11, MT-12: Manual 'apple' + Paste 'banana' -> target switch keeps both ->
    // Paste succeeds (0 ambiguous) -> STILL guarded because manual 'apple' remains ->
    // "继续编辑" + "继续导入" switches straight to manual 'apple' (paste is cleared -> zero duplicate re-import!) ->
    // import 'apple' -> ALL done -> leaves freely!
    const m1 = await mountImport(['/books', pathA]);
    await screen.findByRole('button', { name: '选择目标单词本，当前为 多页签甲本' });
    fireEvent.change(screen.getByLabelText('单词'), { target: { value: 'apple' } });
    await user.click(screen.getByRole('radio', { name: '批量粘贴' }));
    fireEvent.change(screen.getByLabelText('粘贴单词列表'), { target: { value: 'banana' } });

    // MT-11: Target switch preserves uncommitted drafts in BOTH tabs
    await m1.go(pathB);
    await screen.findByRole('button', { name: '选择目标单词本，当前为 多页签乙本' });
    expect((screen.getByLabelText('粘贴单词列表') as HTMLTextAreaElement).value).toBe('banana');

    // Submit paste ('banana') -> succeeds with 0 ambiguous
    const importSpy = vi.spyOn(imports, 'importWordInput');
    await user.click(screen.getByRole('button', { name: '开始导入' }));
    await screen.findByRole('button', { name: '继续导入' });
    expect(screen.getByText(/其他导入方式中仍有未提交的内容/)).toBeTruthy();

    // MT-1: Leave attempt MUST be guarded because manual 'apple' is still uncommitted!
    await m1.go('/search');
    const dlgMt1 = await screen.findByRole('dialog', { name: '尚有未导入的内容' });
    await user.click(within(dlgMt1).getByRole('button', { name: '继续编辑' }));
    expect(m1.path()).toBe(pathB);

    // Click "继续导入" -> lands directly on manual tab with 'apple' intact, while paste tab was cleared (MT-12)!
    await user.click(screen.getByRole('button', { name: '继续导入' }));
    expect((screen.getByLabelText('单词') as HTMLInputElement).value).toBe('apple');
    await user.click(screen.getByRole('radio', { name: '批量粘贴' }));
    expect((screen.getByLabelText('粘贴单词列表') as HTMLTextAreaElement).value).toBe('');
    await user.click(screen.getByRole('radio', { name: '单个' }));

    // Import remaining 'apple' -> MT-7: all tabs done -> leaves freely without prompt!
    await user.click(screen.getByRole('button', { name: '开始导入' }));
    await screen.findByRole('button', { name: '继续导入' });
    expect(importSpy).toHaveBeenCalledTimes(2);
    expect((await books.listWordbookWords(bookB.id)).total).toBe(2);
    await m1.go('/search');
    expect(m1.path()).toBe('/search');
    expect(screen.queryByRole('dialog', { name: '尚有未导入的内容' })).toBeNull();
    importSpy.mockRestore();
    cleanup();

    // MT-2 & MT-8: Paste draft exists while Manual succeeds -> guarded; whitespace-only in other tab -> NOT guarded!
    const m2 = await mountImport(['/books', pathA]);
    await screen.findByRole('button', { name: '选择目标单词本，当前为 多页签甲本' });
    await user.click(screen.getByRole('radio', { name: '批量粘贴' }));
    fireEvent.change(screen.getByLabelText('粘贴单词列表'), { target: { value: 'cherry' } });
    await user.click(screen.getByRole('radio', { name: '单个' }));
    fireEvent.change(screen.getByLabelText('单词'), { target: { value: 'apple' } });
    await user.click(screen.getByRole('button', { name: '开始导入' }));
    await screen.findByRole('button', { name: '继续导入' });
    await m2.go('/books');
    const dlgMt2 = await screen.findByRole('dialog', { name: '尚有未导入的内容' });
    await user.click(within(dlgMt2).getByRole('button', { name: '继续编辑' }));

    // Return via "继续导入" -> lands on paste 'cherry'; clear paste to whitespace (MT-8) -> NOT guarded!
    await user.click(screen.getByRole('button', { name: '继续导入' }));
    expect((screen.getByLabelText('粘贴单词列表') as HTMLTextAreaElement).value).toBe('cherry');
    fireEvent.change(screen.getByLabelText('粘贴单词列表'), { target: { value: '   \n\t  ' } });
    await m2.go('/books');
    expect(m2.path()).toBe('/books');
    expect(screen.queryByRole('dialog', { name: '尚有未导入的内容' })).toBeNull();
    cleanup();

    // MT-3 & MT-4 & MT-9 & MT-10: CSV + text cross-tab protection, clearing one tab keeps other guarded, abandoning does not persist!
    const m3 = await mountImport(['/books', pathA]);
    await screen.findByRole('button', { name: '选择目标单词本，当前为 多页签甲本' });
    await user.click(screen.getByRole('radio', { name: '文件' }));
    fireEvent.change(screen.getByLabelText('选择导入文件'), {
      target: { files: [makeFile('ColA;ColB\napple;banana', 'mt3.csv', 'text/csv')] },
    });
    await screen.findByText('mt3.csv');
    await user.click(screen.getByRole('radio', { name: '分号' }));
    await user.click(screen.getByRole('radio', { name: '首行是表头' }));
    await user.click(await screen.findByRole('radio', { name: 'ColB' }));
    await screen.findByText(/识别到 1 个单词/);

    // MT-3: Import manual 'cherry' while CSV draft exists -> guarded & CSV + options preserved!
    await user.click(screen.getByRole('radio', { name: '单个' }));
    fireEvent.change(screen.getByLabelText('单词'), { target: { value: 'cherry' } });
    await user.click(screen.getByRole('button', { name: '开始导入' }));
    await screen.findByRole('button', { name: '继续导入' });
    await m3.go('/search');
    const dlgMt3 = await screen.findByRole('dialog', { name: '尚有未导入的内容' });
    await user.click(within(dlgMt3).getByRole('button', { name: '继续编辑' }));

    await user.click(screen.getByRole('button', { name: '继续导入' }));
    expect(screen.getByText('mt3.csv')).toBeTruthy();
    expect(screen.getByRole('radio', { name: '分号' }).getAttribute('aria-checked')).toBe('true');

    // MT-4: Put 'apple' in manual, switch to file & import CSV -> manual 'apple' still guarded!
    await user.click(screen.getByRole('radio', { name: '单个' }));
    fireEvent.change(screen.getByLabelText('单词'), { target: { value: 'apple' } });
    await user.click(screen.getByRole('radio', { name: '文件' }));
    await user.click(screen.getByRole('button', { name: '开始导入' }));
    await screen.findByRole('button', { name: '继续导入' });
    await m3.go('/search');
    const dlgMt4 = await screen.findByRole('dialog', { name: '尚有未导入的内容' });
    await user.click(within(dlgMt4).getByRole('button', { name: '继续编辑' }));

    // MT-5 & MT-6: Ambiguous items + partial success remain guarded
    await user.click(screen.getByRole('button', { name: '继续导入' }));
    expect((screen.getByLabelText('单词') as HTMLInputElement).value).toBe('apple');
    await user.click(screen.getByRole('radio', { name: '批量粘贴' }));
    fireEvent.change(screen.getByLabelText('粘贴单词列表'), { target: { value: 'banana Us' } });
    // MT-9: Clear manual while paste has content -> still guarded
    await user.click(screen.getByRole('radio', { name: '单个' }));
    fireEvent.change(screen.getByLabelText('单词'), { target: { value: '' } });
    await m3.go('/search');
    const dlgMt9 = await screen.findByRole('dialog', { name: '尚有未导入的内容' });
    await user.click(within(dlgMt9).getByRole('button', { name: '继续编辑' }));
    await user.click(screen.getByRole('radio', { name: '批量粘贴' }));
    await user.click(screen.getByRole('button', { name: '开始导入' }));
    await screen.findByText(/待选择的大小写歧义（1）/);
    await m3.go('/search');
    const dlgMt5 = await screen.findByRole('dialog', { name: '尚有未导入的内容' });

    // MT-10: Abandon and re-enter -> abandoned drafts are NOT restored (zero localStorage/sessionStorage persistence!)
    await user.click(within(dlgMt5).getByRole('button', { name: '放弃并离开' }));
    await waitFor(() => expect(m3.path()).toBe('/search'));
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    await m3.go(pathA);
    await screen.findByRole('button', { name: '选择目标单词本，当前为 多页签甲本' });
    expect((screen.getByLabelText('单词') as HTMLInputElement).value).toBe('');
  });

  it('NG-24, NG-25, NG-27, NG-28: StrictMode 清理、history.state 自定义字段无污染、恢复终态清理旧待处理导航与清空草稿立即放行', async () => {
    const user = userEvent.setup();
    const book = await books.createWordbook('守卫生命周期本');
    const pathA = bookImportPath(book.id);

    // NG-25: Preserve existing custom history.state fields without fabricating idx
    window.history.replaceState({ bizToken: 'keep-custom-42' }, '');
    const m = await mountImport(['/books', pathA], true); // NG-24: React StrictMode!
    await screen.findByRole('button', { name: '选择目标单词本，当前为 守卫生命周期本' });
    expect((window.history.state as Record<string, unknown>)?.bizToken).toBe('keep-custom-42');
    expect((window.history.state as Record<string, unknown>)?.idx).toBeUndefined();

    // NG-28: Clear draft immediately releases guard so next navigation succeeds without dialog
    fireEvent.change(screen.getByLabelText('单词'), { target: { value: 'apple' } });
    fireEvent.change(screen.getByLabelText('单词'), { target: { value: '' } });
    await m.go('/search');
    expect(m.path()).toBe('/search');
    expect(screen.queryByRole('dialog', { name: '尚有未导入的内容' })).toBeNull();

    // NG-27: Restore terminal interleaved with pending leave dialog clears stale dialog & leaves freely
    await m.go(pathA);
    await screen.findByRole('button', { name: '选择目标单词本，当前为 守卫生命周期本' });
    fireEvent.change(screen.getByLabelText('单词'), { target: { value: 'apple' } });
    const restore = await prepareSilentRestore();
    await m.go('/search');
    const dlg = await screen.findByRole('dialog', { name: '尚有未导入的内容' });
    await user.click(within(dlg).getByRole('button', { name: '继续编辑' }));
    await restore();
    await user.click(screen.getByRole('button', { name: '开始导入' }));
    await screen.findByRole('alert');
    // After observing restore terminal state, leaving MUST NOT be trapped by leave confirm!
    await m.go('/books');
    expect(m.path()).toBe('/books');
    expect(screen.queryByRole('dialog', { name: '尚有未导入的内容' })).toBeNull();
  });

  it('B-1..B-12 (REVERIFY-P3-1): traverseTo 异步 reject / 同步 throw / key 消失 / 连续两次失败后第三次离开 / 迟到失败隔离 / 清空与恢复终态及监听器零泄漏', async () => {
    const user = userEvent.setup();
    const book = await books.createWordbook('离页失败恢复本');
    const pathA = bookImportPath(book.id);
    const before = await snapshotAll16();

    // Build a deterministic Navigation API double to exercise all B-1..B-12 edge cases precisely.
    type FakeEntry = { key: string; index: number; url: string | null };
    const entries: FakeEntry[] = [
      { key: 'k-books', index: 0, url: 'http://localhost/#/books' },
      { key: 'k-import', index: 1, url: `http://localhost/#${pathA}` },
    ];
    let currentEntry: FakeEntry = entries[1];
    type TraverseHandler = (key: string) => { committed?: Promise<unknown>; finished?: Promise<unknown> };
    let nextTraverse: TraverseHandler = (key) => {
      const target = entries.find((e) => e.key === key);
      if (target) {
        currentEntry = target;
        window.location.hash = target.url ? new URL(target.url).hash : '#/';
        window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
      }
      return { committed: Promise.resolve(), finished: Promise.resolve() };
    };
    const traverseCalls: string[] = [];

    const origNavDescriptor = Object.getOwnPropertyDescriptor(window, 'navigation');
    Object.defineProperty(window, 'navigation', {
      configurable: true,
      writable: true,
      value: {
        get currentEntry() {
          return currentEntry;
        },
        entries: () => [...entries],
        traverseTo: (key: string) => {
          traverseCalls.push(key);
          return nextTraverse(key);
        },
      },
    });

    const addSpy = vi.spyOn(window, 'addEventListener');
    const removeSpy = vi.spyOn(window, 'removeEventListener');

    const countActiveBeforeUnload = () => {
      const adds = addSpy.mock.calls.filter(([t]) => t === 'beforeunload').length;
      const removes = removeSpy.mock.calls.filter(([t]) => t === 'beforeunload').length;
      return adds - removes;
    };

    try {
      window.location.hash = `#${pathA}`;
      const m = await mountImport(['/books', pathA], true); // StrictMode (B-12)
      await screen.findByRole('button', { name: '选择目标单词本，当前为 离页失败恢复本' });
      fireEvent.change(screen.getByLabelText('单词'), { target: { value: 'apple' } });
      expect(countActiveBeforeUnload()).toBe(1);

      const triggerPopToBooks = () => {
        currentEntry = entries[0];
        window.location.hash = '#/books';
        act(() => {
          window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
        });
      };

      // B-1: Async reject on traverseTo(targetKey) -> stays on import page -> guard & beforeunload restored!
      triggerPopToBooks();
      const dlg1 = await screen.findByRole('dialog', { name: '尚有未导入的内容' });
      expect(currentEntry.key).toBe('k-import');

      const reject1 = deferred<void>();
      const origHandler = nextTraverse;
      nextTraverse = () => ({
        committed: Promise.reject(new DOMException('Superseded', 'AbortError')),
        finished: reject1.promise.then(() => {
          throw new DOMException('Superseded', 'AbortError');
        }),
      });

      // B-11: Double confirm in same event loop calls traverseTo only ONCE!
      const leaveBtn1 = within(dlg1).getByRole('button', { name: '放弃并离开' });
      const callsBeforeB1 = traverseCalls.length;
      act(() => {
        fireEvent.click(leaveBtn1);
        fireEvent.click(leaveBtn1);
      });
      expect(traverseCalls.length - callsBeforeB1).toBe(1);
      expect(countActiveBeforeUnload()).toBe(0);

      await act(async () => {
        reject1.resolve();
        await Promise.resolve();
      });
      // B-6: beforeunload re-attached cleanly (exactly 1 active, zero duplicates!)
      await waitFor(() => expect(countActiveBeforeUnload()).toBe(1));
      expect(m.path()).toBe(pathA);

      // B-5: Immediately clicking an in-app link MUST be guarded!
      await user.click(screen.getByRole('link', { name: '统计' }));
      const dlgLink = await screen.findByRole('dialog', { name: '尚有未导入的内容' });
      await user.click(within(dlgLink).getByRole('button', { name: '继续编辑' }));
      expect(m.path()).toBe(pathA);

      // B-4 & B-2 & B-7: Immediately pressing Back -> guarded; 2nd failure via sync throw -> still guarded; 3rd succeeds!
      nextTraverse = origHandler;
      triggerPopToBooks();
      const dlg2 = await screen.findByRole('dialog', { name: '尚有未导入的内容' });
      nextTraverse = () => {
        throw new DOMException('Sync boom', 'InvalidStateError');
      };
      await user.click(within(dlg2).getByRole('button', { name: '放弃并离开' }));
      await waitFor(() => expect(countActiveBeforeUnload()).toBe(1));
      expect(m.path()).toBe(pathA);

      // 3rd attempt: restore normal handler -> confirm leaves cleanly!
      nextTraverse = origHandler;
      triggerPopToBooks();
      const dlg3 = await screen.findByRole('dialog', { name: '尚有未导入的内容' });
      await user.click(within(dlg3).getByRole('button', { name: '放弃并离开' }));
      expect(currentEntry.key).toBe('k-books');
      expect(countActiveBeforeUnload()).toBe(0);
      cleanup();

      // B-3: Target key vanished from navigation.entries() -> falls back to navigating to targetHash cleanly!
      currentEntry = entries[1];
      window.location.hash = `#${pathA}`;
      const m3 = await mountImport(['/books', pathA]);
      await screen.findByRole('button', { name: '选择目标单词本，当前为 离页失败恢复本' });
      fireEvent.change(screen.getByLabelText('单词'), { target: { value: 'banana' } });
      triggerPopToBooks();
      const dlgB3 = await screen.findByRole('dialog', { name: '尚有未导入的内容' });
      // Evict 'k-books' before user clicks confirm!
      const savedBooksEntry = entries.shift()!;
      await user.click(within(dlgB3).getByRole('button', { name: '放弃并离开' }));
      await waitFor(() => expect(m3.path()).toBe('/books'));
      expect(countActiveBeforeUnload()).toBe(0);
      entries.unshift(savedBooksEntry);
      cleanup();

      // B-8 & B-9: Late reject from an old attempt settling AFTER a new navigation succeeded & A->B->A re-entry MUST NOT pollute!
      currentEntry = entries[1];
      window.location.hash = `#${pathA}`;
      const m8 = await mountImport(['/books', pathA]);
      await screen.findByRole('button', { name: '选择目标单词本，当前为 离页失败恢复本' });
      fireEvent.change(screen.getByLabelText('单词'), { target: { value: 'old-draft' } });
      triggerPopToBooks();
      const dlgB8 = await screen.findByRole('dialog', { name: '尚有未导入的内容' });
      const lateReject = deferred<void>();
      nextTraverse = () => ({
        committed: Promise.resolve(),
        finished: lateReject.promise.then(() => {
          throw new DOMException('Late superseded reject', 'AbortError');
        }),
      });
      await user.click(within(dlgB8).getByRole('button', { name: '放弃并离开' }));
      // Navigate away cleanly to /search, then re-enter import page (A->B->A) with a fresh draft
      nextTraverse = origHandler;
      await m8.go('/search');
      expect(m8.path()).toBe('/search');
      await m8.go(pathA);
      await screen.findByRole('button', { name: '选择目标单词本，当前为 离页失败恢复本' });
      fireEvent.change(screen.getByLabelText('单词'), { target: { value: 'fresh-draft' } });
      // Now settle the stale rejection from the earlier mount!
      await act(async () => {
        lateReject.resolve();
        await Promise.resolve();
      });
      expect(screen.queryByRole('dialog', { name: '尚有未导入的内容' })).toBeNull();
      expect((screen.getByLabelText('单词') as HTMLInputElement).value).toBe('fresh-draft');
      expect(countActiveBeforeUnload()).toBe(1);

      // B-10: Clearing draft while a reject is pending MUST NOT re-attach beforeunload!
      triggerPopToBooks();
      const dlgB10 = await screen.findByRole('dialog', { name: '尚有未导入的内容' });
      const rejectB10 = deferred<void>();
      nextTraverse = () => ({
        committed: Promise.resolve(),
        finished: rejectB10.promise.then(() => {
          throw new DOMException('Reject after clear', 'AbortError');
        }),
      });
      await user.click(within(dlgB10).getByRole('button', { name: '放弃并离开' }));
      fireEvent.change(screen.getByLabelText('单词'), { target: { value: '' } });
      await act(async () => {
        rejectB10.resolve();
        await Promise.resolve();
      });
      expect(countActiveBeforeUnload()).toBe(0);
      await m8.go('/search');
      expect(m8.path()).toBe('/search');
      expect(screen.queryByRole('dialog', { name: '尚有未导入的内容' })).toBeNull();

      // B-12: Unmount leaves zero leaked beforeunload listeners & zero DB writes across all 16 stores!
      cleanup();
      expect(countActiveBeforeUnload()).toBe(0);
      expect(await snapshotAll16()).toEqual(before);
    } finally {
      if (origNavDescriptor) {
        Object.defineProperty(window, 'navigation', origNavDescriptor);
      } else {
        Reflect.deleteProperty(window, 'navigation');
      }
    }
  });

  it('A-14: 无 Navigation API 时慢/丢弃的 history.go 与 deadman watchdog 交错绝不触发盲目探测且恢复一致性', async () => {
    const book = await books.createWordbook('看门狗本');
    const pathA = bookImportPath(book.id);
    const before = await snapshotAll16();

    window.location.hash = `#${pathA}`;
    const m = await mountImport(['/books', pathA]);
    await screen.findByRole('button', { name: '选择目标单词本，当前为 看门狗本' });
    fireEvent.change(screen.getByLabelText('单词'), { target: { value: 'slow-watchdog' } });

    const guardState = window.history.state as { __wfNav?: { sid: string; slot: number } } | null;
    expect(guardState?.__wfNav).toBeDefined();
    const { sid, slot } = guardState!.__wfNav!;

    // Intercept history.go so it simulates a stalled/slow browser traversal without firing popstate
    const goCalls: number[] = [];
    const goSpy = vi.spyOn(window.history, 'go').mockImplementation((delta?: number) => {
      goCalls.push(delta ?? 0);
    });

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      // Simulate browser moving back to a proven same-session previous slot (slot - 1) via native prototype
      History.prototype.replaceState.call(window.history, { __wfNav: { sid, slot: slot - 1 } }, '', '#/books');
      act(() => {
        window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
      });
      expect(screen.getByRole('dialog', { name: '尚有未导入的内容' })).toBeTruthy();
      expect(goCalls).toEqual([1]); // ONLY the single proven +1 return call!

      // Advance past deadman watchdog -> exits via conservative pushState, ZERO blind negative/positive probes!
      act(() => {
        vi.advanceTimersByTime(600);
      });
      expect(goCalls).toEqual([1]); // Still ZERO extra blind history.go calls!
      expect(window.location.hash).toBe(`#${pathA}`);
      expect((screen.getByLabelText('单词') as HTMLInputElement).value).toBe('slow-watchdog');

      // Cancel dialog -> stays consistent & next navigation still guarded!
      fireEvent.click(screen.getByRole('button', { name: '继续编辑' }));
      expect(screen.queryByRole('dialog', { name: '尚有未导入的内容' })).toBeNull();
      await m.go('/search');
      expect(screen.getByRole('dialog', { name: '尚有未导入的内容' })).toBeTruthy();
    } finally {
      vi.useRealTimers();
      goSpy.mockRestore();
    }
    expect(await snapshotAll16()).toEqual(before);
  });
});
