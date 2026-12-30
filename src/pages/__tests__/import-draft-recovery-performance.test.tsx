// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate, type NavigateFunction } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../App';
import { bookImportPath } from '../../components/format';
import { db } from '../../db/instance';
import { hasAppWrites } from '../../lib/app-writes';
import { createWordId } from '../../lib/word-identity';
import { createBackupService } from '../../services/backup';
import { backupTableNames } from '../../services/backup-format';
import * as generation from '../../services/data-generation';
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

async function snapshot() {
  expect(backupTableNames).toHaveLength(13);
  const tables = Object.fromEntries(
    await Promise.all(backupTableNames.map(async (name) => [name, await db[name].toArray()] as const)),
  );
  const gen = await generation.readDataGeneration(db);
  return { tables, generation: gen };
}

async function prepareSilentRestore() {
  const service = createBackupService(db);
  const validated = await service.validateBackup((await service.exportBackup()).text);
  return async () => {
    const prep = await service.prepareRestore(validated, await generation.readDataGeneration(db));
    expect((await service.restoreBackup(prep, true)).status).toBe('restored');
  };
}

function makeCsvFile(content: string, name = 'proof.csv'): File {
  const bytes = new TextEncoder().encode(content);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const file = new File([copy], name, { type: 'text/csv' });
  if (typeof file.arrayBuffer !== 'function') {
    Object.defineProperty(file, 'arrayBuffer', { value: async () => copy.buffer.slice(0) });
  }
  return file;
}

beforeEach(async () => {
  await resetDb();
  await db.runtimeState.put({ id: 'generation', value: 0 });
  const version = await seedDictionary([
    { word: 'apple', translation: 'n. 苹果' },
    { word: 'banana', translation: 'n. 香蕉' },
    { word: 'cherry', translation: 'n. 樱桃' },
    { word: 'date', translation: 'n. 日期' },
    { word: 'US', translation: 'n. 美国' },
    { word: 'us', translation: 'pron. 我们' },
  ]);
  dictionaryInitController.reset({ availability: { status: 'available', activeVersion: version } });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('8D-2b FINAL-P3-1 无草稿与有草稿创建目标代次安全 (G-1 至 G-10)', () => {
  async function mountImport(initialPath: string) {
    let navigate!: NavigateFunction;
    function Probe() {
      navigate = useNavigate();
      return <output data-testid="p31-path">{useLocation().pathname}</output>;
    }
    render(
      <MemoryRouter initialEntries={[initialPath]}>
        <Probe />
        <App />
      </MemoryRouter>,
    );
    const path = () => screen.getByTestId('p31-path').textContent;
    const go = async (url: string) => {
      await act(async () => {
        await navigate(url);
      });
    };
    const targetBtn = (name: string) => screen.findByRole('button', { name: `选择目标单词本，当前为 ${name}` });
    return { path, go, targetBtn };
  }

  it('G-1 & G-10: 无草稿创建目标成功切至 B，双击/回车只创建一次且不切换当前学习词本', async () => {
    const a = await books.createWordbook('甲本');
    const pathA = bookImportPath(a.id);
    const before = await snapshot();
    const createSpy = vi.spyOn(books, 'createWordbook');

    const { path, targetBtn } = await mountImport(pathA);
    fireEvent.click(await targetBtn('甲本'));
    const dialog = within(await screen.findByRole('dialog', { name: '选择导入目标单词本' }));
    const input = dialog.getByLabelText('新建单词本');
    fireEvent.change(input, { target: { value: '乙本' } });
    const form = input.closest('form')!;
    act(() => {
      fireEvent.submit(form);
      fireEvent.submit(form);
    });

    await targetBtn('乙本');
    await waitFor(() => expect(hasAppWrites()).toBe(false));
    expect(createSpy).toHaveBeenCalledTimes(1);
    const b = await createSpy.mock.results[0].value;
    expect(path()).toBe(bookImportPath(b.id));
    expect((await books.getActiveWordbook())?.id).toBe(a.id);
    const after = await snapshot();
    expect((after.tables.wordbooks as Array<{ id: string }>).map((x) => x.id).sort()).toEqual([a.id, b.id].sort());
    expect(after.tables.settings).toEqual(before.tables.settings);
  });

  it.each([
    { code: 'G-2', desc: '保留相同 B.id 且改名', keepB: true, renameB: '恢复后新名', addMember: false },
    { code: 'G-3', desc: '恢复数据不含 B', keepB: false, renameB: null, addMember: false },
    { code: 'G-4', desc: '保留相同 B.id 与同名但成员变化', keepB: true, renameB: null, addMember: true },
  ])('$code: 无草稿创建后最后 G0 延迟交付期间无广播完整恢复（$desc），阻止旧授权导航', async ({ keepB, renameB, addMember }) => {
    const a = await books.createWordbook('甲本');
    const restoreWithoutB = await prepareSilentRestore();
    const pathA = bookImportPath(a.id);
    const { path, targetBtn } = await mountImport(pathA);
    await targetBtn('甲本');

    fireEvent.click(screen.getByRole('button', { name: '选择目标单词本，当前为 甲本' }));
    await screen.findByRole('dialog', { name: '选择导入目标单词本' });

    const createSpy = vi.spyOn(books, 'createWordbook');
    const origGetGen = generation.getDataGeneration;
    const entered = deferred();
    const gate = deferred();
    let genCalls = 0;
    vi.spyOn(generation, 'getDataGeneration').mockImplementation(async () => {
      genCalls++;
      const val = await origGetGen();
      if (genCalls === 2) {
        entered.resolve();
        await gate.promise;
      }
      return val;
    });

    fireEvent.change(screen.getByLabelText('新建单词本'), { target: { value: '乙本' } });
    fireEvent.click(screen.getByRole('button', { name: '创建' }));
    await entered.promise;
    const b = await createSpy.mock.results[0].value;

    if (keepB) {
      if (renameB) await books.renameWordbook(b.id, renameB);
      if (addMember) await books.addWordbookWords(b.id, [createWordId('apple')]);
      const restoreWithB = await prepareSilentRestore();
      await restoreWithB();
    } else {
      await restoreWithoutB();
    }
    const restored = await snapshot();
    expect(restored.generation).toBe(1);

    await act(async () => { gate.resolve(); });
    await waitFor(() => expect(hasAppWrites()).toBe(false));

    expect(await screen.findByText(/数据已恢复，先前创建的词本可能已被覆盖/)).toBeTruthy();
    expect(screen.getByRole('link', { name: /在新页面重新打开单词本/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '重新核对并选择' })).toBeNull();
    expect(path()).toBe(pathA);
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(await snapshot()).toEqual(restored);
  });

  it('G-5 & G-6: 普通读故障与完整恢复交错收敛至恢复终态；generation-unavailable 不误报恢复且可安全重核', async () => {
    const a = await books.createWordbook('甲本');
    const pathA = bookImportPath(a.id);
    const { path, targetBtn } = await mountImport(pathA);
    await targetBtn('甲本');

    // G-6: generation-unavailable in final enterTarget check -> does NOT falsely report restore
    fireEvent.click(screen.getByRole('button', { name: '选择目标单词本，当前为 甲本' }));
    await screen.findByRole('dialog', { name: '选择导入目标单词本' });
    const createSpy = vi.spyOn(books, 'createWordbook');
    const origGetGen = generation.getDataGeneration;
    const genSpy = vi.spyOn(generation, 'getDataGeneration')
      .mockImplementationOnce(origGetGen)
      .mockImplementationOnce(origGetGen)
      .mockRejectedValueOnce(new generation.DataGenerationError('generation-unavailable'));

    fireEvent.change(screen.getByLabelText('新建单词本'), { target: { value: '乙本' } });
    fireEvent.click(screen.getByRole('button', { name: '创建' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('词本「乙本」已创建');
    expect(alert.textContent).toContain('代次暂不可用');
    expect(alert.textContent).not.toContain('数据已恢复');
    expect(path()).toBe(pathA);
    const created = await createSpy.mock.results[0].value;
    const committed = await snapshot();

    // Retry succeeds cleanly once generation readable again
    genSpy.mockImplementation(origGetGen);
    fireEvent.click(screen.getByRole('button', { name: '重新核对并选择' }));
    await targetBtn('乙本');
    expect(path()).toBe(bookImportPath(created.id));
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(await snapshot()).toEqual(committed);

    // G-5: ordinary read error interleaved with silent full restore -> next check enters restore terminal
    fireEvent.click(screen.getByRole('button', { name: '选择目标单词本，当前为 乙本' }));
    await screen.findByRole('dialog', { name: '选择导入目标单词本' });
    genSpy.mockRejectedValueOnce(new Error('transient read error'));
    fireEvent.change(screen.getByLabelText('新建单词本'), { target: { value: '丙本' } });
    fireEvent.click(screen.getByRole('button', { name: '创建' }));
    expect((await screen.findByRole('alert')).textContent).toContain('词本「丙本」已创建');
    const restore = await prepareSilentRestore();
    await restore();
    const afterRestore = await snapshot();
    genSpy.mockImplementation(origGetGen);
    fireEvent.click(screen.getByRole('button', { name: '重新核对并选择' }));
    expect(await screen.findByText(/数据已恢复，先前创建的词本可能已被覆盖/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '重新核对并选择' })).toBeNull();
    expect(createSpy).toHaveBeenCalledTimes(2);
    expect(await snapshot()).toEqual(afterRestore);
  });

  it('G-7, G-8, G-9: 有草稿保持保护、目标核对期间改名或删除原地恢复、A→B→A 与离页重入隔离', async () => {
    const a = await books.createWordbook('甲本');
    const c = await books.createWordbook('丙本');
    const pathA = bookImportPath(a.id);
    const pathC = bookImportPath(c.id);
    const { path, go, targetBtn } = await mountImport(pathA);
    await targetBtn('甲本');

    // G-8: no-draft target deleted during final check -> stays on A with in-place recovery
    fireEvent.click(screen.getByRole('button', { name: '选择目标单词本，当前为 甲本' }));
    const createSpy = vi.spyOn(books, 'createWordbook');
    const origGetGen = generation.getDataGeneration;
    const entered = deferred();
    const gate = deferred();
    let calls = 0;
    const genSpy = vi.spyOn(generation, 'getDataGeneration').mockImplementation(async () => {
      calls++;
      const v = await origGetGen();
      if (calls === 2) {
        entered.resolve();
        await gate.promise;
      }
      return v;
    });
    fireEvent.change(screen.getByLabelText('新建单词本'), { target: { value: '暂存本' } });
    fireEvent.click(screen.getByRole('button', { name: '创建' }));
    await entered.promise;
    const b = await createSpy.mock.results[0].value;
    await books.deleteWordbook(b.id);
    await act(async () => { gate.resolve(); });
    await screen.findByText('目标词本已不可用');
    expect(path()).toBe(pathA);
    genSpy.mockRestore();

    // Recover back to A cleanly
    fireEvent.click(screen.getByRole('button', { name: '返回原目标并保留草稿' }));
    await targetBtn('甲本');

    // G-9: A -> C -> A during late verifyCreated does not pollute new page or new input
    fireEvent.click(screen.getByRole('button', { name: '选择目标单词本，当前为 甲本' }));
    const entered2 = deferred();
    const gate2 = deferred();
    calls = 0;
    const genSpy2 = vi.spyOn(generation, 'getDataGeneration').mockImplementation(async () => {
      calls++;
      const v = await origGetGen();
      if (calls === 2) {
        entered2.resolve();
        await gate2.promise;
      }
      return v;
    });
    fireEvent.change(screen.getByLabelText('新建单词本'), { target: { value: '迟到本' } });
    fireEvent.click(screen.getByRole('button', { name: '创建' }));
    await entered2.promise;
    await go(pathC);
    await targetBtn('丙本');
    await go(pathA);
    await targetBtn('甲本');
    fireEvent.change(screen.getByLabelText('单词'), { target: { value: 'cherry' } });
    await act(async () => { gate2.resolve(); });
    await waitFor(() => expect(hasAppWrites()).toBe(false));
    expect(path()).toBe(pathA);
    expect(screen.getByDisplayValue('cherry')).toBeTruthy();
    genSpy2.mockRestore();
  });
});

describe('8D-2b FINAL-P3-2 CSV 预览一致性与大批量并发边界 (F-1 至 F-13, B-1 至 B-15)', () => {
  async function recoverCsvDraft(csvContent: string, fileName = 'proof.csv', existingWords: string[] = ['apple']) {
    const a = await books.createWordbook('甲本');
    const bOther = await books.createWordbook('乙本');
    if (existingWords.length) {
      await books.addWordbookWords(a.id, existingWords.map(createWordId));
    }
    await books.addWordbookWords(bOther.id, [createWordId('banana')]);
    const pathA = bookImportPath(a.id);
    const pathB = bookImportPath(bOther.id);

    let navigate!: NavigateFunction;
    function Probe() {
      navigate = useNavigate();
      return <output data-testid="p32-path">{useLocation().pathname}</output>;
    }
    render(
      <MemoryRouter initialEntries={[pathA]}>
        <Probe />
        <App />
      </MemoryRouter>,
    );
    const targetBtn = (name: string) => screen.findByRole('button', { name: `选择目标单词本，当前为 ${name}` });
    const go = async (url: string) => {
      await act(async () => {
        await navigate(url);
      });
    };
    await targetBtn('甲本');

    // Upload initial CSV
    fireEvent.click(screen.getByRole('radio', { name: '文件' }));
    fireEvent.change(screen.getByLabelText('选择导入文件'), { target: { files: [makeCsvFile(csvContent, fileName)] } });
    fireEvent.click(screen.getByRole('radio', { name: '分号' }));
    fireEvent.click(screen.getByRole('radio', { name: '首行是表头' }));
    fireEvent.click(await screen.findByRole('radio', { name: '列乙' }));
    await screen.findByText(/共 1 行数据 · 识别到 1 个单词/);

    // Trigger draft recovery
    fireEvent.click(screen.getByRole('button', { name: '选择目标单词本，当前为 甲本' }));
    const createSpy = vi.spyOn(books, 'createWordbook');
    const origGetGen = generation.getDataGeneration;
    const entered = deferred();
    const gate = deferred();
    let calls = 0;
    const genSpy = vi.spyOn(generation, 'getDataGeneration').mockImplementation(async () => {
      calls++;
      const v = await origGetGen();
      if (calls === 2) {
        entered.resolve();
        await gate.promise;
      }
      return v;
    });
    fireEvent.change(screen.getByLabelText('新建单词本'), { target: { value: '临时本' } });
    fireEvent.click(screen.getByRole('button', { name: '创建' }));
    await entered.promise;
    const temp = await createSpy.mock.results[0].value;
    await books.deleteWordbook(temp.id);
    await act(async () => { gate.resolve(); });
    await screen.findByText('目标词本已不可用');
    genSpy.mockRestore();
    createSpy.mockRestore();
    const baseline = await snapshot();
    return { a, bOther, pathA, pathB, go, targetBtn, baseline };
  }

  it('F-1, F-6, F-7, F-8, F-13: 切换 CSV 英文列立即隐藏旧计数，旧 resolve/reject/finally 不污染新解析，完成后显示新结果且正式导入一致', async () => {
    const { a, baseline } = await recoverCsvDraft('列甲;列乙\napple;banana');

    const origPreviewDraft = draftPreview.previewImportDraft;
    const check1Entered = deferred();
    const check1Gate = deferred<draftPreview.ImportDraftPreviewResult>();
    const check2Entered = deferred();
    const check2Gate = deferred<draftPreview.ImportDraftPreviewResult>();
    let checkCalls = 0;
    const draftSpy = vi.spyOn(draftPreview, 'previewImportDraft').mockImplementation(async (bookId, words, opts) => {
      checkCalls++;
      const real = await origPreviewDraft(bookId, words, opts);
      if (checkCalls === 1) {
        check1Entered.resolve();
        return check1Gate.promise.then(() => real);
      }
      if (checkCalls === 2) {
        check2Entered.resolve();
        return check2Gate.promise.then(() => real);
      }
      return real;
    });

    fireEvent.click(screen.getByRole('button', { name: '返回原目标并保留草稿' }));
    await check1Entered.promise;
    expect(screen.getByText('正在核对目标词本…')).toBeTruthy();

    // Hold new CSV parse when switching column 列乙 (banana) -> 列甲 (apple)
    const origCsvPreview = imports.previewWordImportCsvFile;
    const parseEntered = deferred();
    const parseGate = deferred();
    vi.spyOn(imports, 'previewWordImportCsvFile').mockImplementationOnce(async (file, opts) => {
      parseEntered.resolve();
      const real = await origCsvPreview(file, opts);
      await parseGate.promise;
      return real;
    });

    fireEvent.click(screen.getByRole('radio', { name: '列甲' }));
    await parseEntered.promise;
    expect(screen.getByText('正在解析文件…')).toBeTruthy();
    expect(screen.queryByText(/可新增/)).toBeNull();
    expect(screen.queryByText('正在核对目标词本…')).toBeNull();

    // F-6: release old banana check while new parse is STILL in-flight -> MUST NOT restore stale count!
    await act(async () => { check1Gate.resolve({} as draftPreview.ImportDraftPreviewResult); });
    expect(screen.getByText('正在解析文件…')).toBeTruthy();
    expect(screen.queryByText(/可新增 1 个单词/)).toBeNull();

    // Finish new CSV parse -> triggers check #2 for apple (pending)
    await act(async () => { parseGate.resolve(); });
    await check2Entered.promise;
    expect(screen.getByText('正在核对目标词本…')).toBeTruthy();

    // Release check #2 -> displays exact apple count: 0 addable, 1 existing!
    await act(async () => { check2Gate.resolve({} as draftPreview.ImportDraftPreviewResult); });
    expect(await screen.findByText('可新增 0 个单词，目标已有 1 个')).toBeTruthy();
    expect(await snapshot()).toEqual(baseline);

    // F-7 & F-8: test old reject + old finally while new check is pending (switch back to 列乙)
    const check3Entered = deferred();
    const check3Reject = deferred();
    const check4Entered = deferred();
    const check4Gate = deferred();
    let seq = 0;
    draftSpy.mockImplementation(async (bookId, words, opts) => {
      seq++;
      if (seq === 1) {
        check3Entered.resolve();
        await check3Reject.promise;
        throw new Error('stale check error');
      }
      const real = await origPreviewDraft(bookId, words, opts);
      if (seq === 2) {
        check4Entered.resolve();
        await check4Gate.promise;
      }
      return real;
    });

    fireEvent.click(screen.getByRole('radio', { name: '列乙' }));
    await check3Entered.promise;
    // Switch back to 列甲 before check3 rejects
    fireEvent.click(screen.getByRole('radio', { name: '列甲' }));
    await check4Entered.promise;
    // Now reject old check3 -> its catch + finally MUST NOT pollute or unlock check4!
    await act(async () => { check3Reject.resolve(); });
    expect(screen.getByText('正在核对目标词本…')).toBeTruthy();
    expect(screen.queryByText(/暂时无法核对/)).toBeNull();
    await act(async () => { check4Gate.resolve(); });
    expect(await screen.findByText('可新增 0 个单词，目标已有 1 个')).toBeTruthy();
    expect(await snapshot()).toEqual(baseline);

    // F-13: real import submits actual apple column -> 0 added, 1 duplicate!
    draftSpy.mockRestore();
    fireEvent.click(screen.getByRole('button', { name: '开始导入' }));
    expect(await screen.findByText('导入结果')).toBeTruthy();
    const addedBox = screen.getByText('成功加入').parentElement!;
    const dupBox = screen.getByText('重复跳过').parentElement!;
    expect(within(addedBox).getByText('0')).toBeTruthy();
    expect(within(dupBox).getByText('1')).toBeTruthy();
    expect((await books.listWordbookWords(a.id)).total).toBe(1);
  });

  it('F-2, F-3, F-4, F-5, F-9, F-11: 不同名/同名同长同词数换文件、改分隔符表头、解析失败、清除文件及快速 A→B→A', async () => {
    const { baseline } = await recoverCsvDraft('列甲;列乙\napple;banana');
    fireEvent.click(screen.getByRole('button', { name: '返回原目标并保留草稿' }));
    expect(await screen.findByText('可新增 1 个单词，目标已有 0 个')).toBeTruthy();

    // F-5: change delimiter from ';' to ',' -> keeps header '首行是表头' -> 1 row ('apple;banana')
    fireEvent.click(screen.getByRole('radio', { name: '逗号' }));
    expect(await screen.findByRole('cell', { name: 'apple;banana' })).toBeTruthy();
    expect(await screen.findByText('可新增 1 个单词，目标已有 0 个')).toBeTruthy();

    // F-5: change header to '无表头' -> immediately invalidates and re-parses to 2 rows ('列甲;列乙', 'apple;banana')
    fireEvent.click(screen.getByRole('radio', { name: '无表头' }));
    expect(await screen.findByText('可新增 2 个单词，目标已有 0 个')).toBeTruthy();

    // F-2: replace with different name CSV containing apple
    fireEvent.change(screen.getByLabelText('选择导入文件'), {
      target: { files: [makeCsvFile('Word\napple', 'other.csv')] },
    });
    expect(await screen.findByText('可新增 0 个单词，目标已有 1 个')).toBeTruthy();

    // F-3: replace with SAME name ('other.csv'), different content ('banana\ncherry')
    fireEvent.change(screen.getByLabelText('选择导入文件'), {
      target: { files: [makeCsvFile('Word\nbanana\ncherry', 'other.csv')] },
    });
    expect(await screen.findByText('可新增 2 个单词，目标已有 0 个')).toBeTruthy();

    // F-4: replace with SAME name ('other.csv'), SAME byte length (10 bytes), SAME word count (1), different identity!
    const f1 = makeCsvFile('Word\napple', 'same.csv'); // 10 bytes, existing 1
    const f2 = makeCsvFile('Word\ndate!', 'same.csv'); // 10 bytes, addable 1
    expect(f1.size).toBe(f2.size);
    fireEvent.change(screen.getByLabelText('选择导入文件'), { target: { files: [f1] } });
    expect(await screen.findByText('可新增 0 个单词，目标已有 1 个')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('选择导入文件'), { target: { files: [f2] } });
    expect(await screen.findByText('可新增 1 个单词，目标已有 0 个')).toBeTruthy();

    // F-11: rapid A -> B -> A with stale first A parse delayed -> never revives first A!
    const origCsv = imports.previewWordImportCsvFile;
    const firstAGate = deferred();
    const spyCsv = vi.spyOn(imports, 'previewWordImportCsvFile').mockImplementationOnce(async (file, opts) => {
      const res = await origCsv(file, opts);
      await firstAGate.promise;
      return res;
    });
    fireEvent.change(screen.getByLabelText('选择导入文件'), {
      target: { files: [makeCsvFile('Word\nbanana', 'rapid.csv')] },
    });
    fireEvent.change(screen.getByLabelText('选择导入文件'), {
      target: { files: [makeCsvFile('Word\ncherry', 'rapidB.csv')] },
    });
    fireEvent.change(screen.getByLabelText('选择导入文件'), {
      target: { files: [makeCsvFile('Word\napple', 'rapid.csv')] },
    });
    expect(await screen.findByText('可新增 0 个单词，目标已有 1 个')).toBeTruthy();
    // Release stale first A (banana) -> must NOT overwrite apple's 0 addable / 1 existing!
    await act(async () => { firstAGate.resolve(); });
    expect(screen.getByText('可新增 0 个单词，目标已有 1 个')).toBeTruthy();
    spyCsv.mockRestore();

    // F-9: malformed CSV parse failure must NOT restore previous file's count
    fireEvent.change(screen.getByLabelText('选择导入文件'), {
      target: { files: [makeCsvFile('Word\n"unterminated', 'broken.csv')] },
    });
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByText(/可新增/)).toBeNull();

    // F-9: clear file leaves zero residual preview or count; re-selecting works cleanly
    fireEvent.click(screen.getByRole('button', { name: '清除文件' }));
    expect(screen.queryByText('broken.csv')).toBeNull();
    expect(screen.queryByText(/可新增/)).toBeNull();
    fireEvent.change(screen.getByLabelText('选择导入文件'), {
      target: { files: [makeCsvFile('Word\ncherry', 'fresh.csv')] },
    });
    expect(await screen.findByText('可新增 1 个单词，目标已有 0 个')).toBeTruthy();

    expect(await snapshot()).toEqual(baseline);
  });

  it('F-10, F-12, B-1..B-7, B-9..B-11: 大批量 5000 词替换为 10 词、A→B→A 切本、CSV↔粘贴、离页重入、连续替换无积压、失败重试及完整恢复', async () => {
    const { pathA, pathB, go, targetBtn, baseline } = await recoverCsvDraft('列甲;列乙\napple;banana');
    fireEvent.click(screen.getByRole('button', { name: '返回原目标并保留草稿' }));
    expect(await screen.findByText('可新增 1 个单词，目标已有 0 个')).toBeTruthy();

    // B-1, B-3, B-4, B-5, B-7, B-11: start 5,000-word check (held), verify AbortSignal fired when replaced by 10-word file!
    const words5000 = ['Word', ...Array.from({ length: 5000 }, (_, i) => `bulkword${i}`)].join('\n');
    const words10 = ['Word', 'apple', ...Array.from({ length: 9 }, (_, i) => `small${i}`)].join('\n');

    const origPreview = draftPreview.previewImportDraft;
    const signals: AbortSignal[] = [];
    const bigEntered = deferred();
    const bigGate = deferred();
    const spyPreview = vi.spyOn(draftPreview, 'previewImportDraft').mockImplementation(async (bookId, words, opts) => {
      if (opts?.signal) signals.push(opts.signal);
      if (words.length === 5000) {
        bigEntered.resolve();
        await bigGate.promise;
        return origPreview(bookId, words, { ...opts, signal: undefined });
      }
      return origPreview(bookId, words, opts);
    });

    fireEvent.change(screen.getByLabelText('选择导入文件'), {
      target: { files: [makeCsvFile(words5000, 'big5000.csv')] },
    });
    await bigEntered.promise;
    expect(screen.getByText('正在核对目标词本…')).toBeTruthy();
    // B-11: UI stays interactive while 5,000-word check is running!
    expect((screen.getByRole('button', { name: '重新选择 TXT / CSV / JSON 文件' }) as HTMLButtonElement).disabled).toBe(false);

    // Replace mid-flight with 10-word file (B-1)
    fireEvent.change(screen.getByLabelText('选择导入文件'), {
      target: { files: [makeCsvFile(words10, 'small10.csv')] },
    });
    expect(signals[0]?.aborted).toBe(true);
    expect(await screen.findByText('可新增 9 个单词，目标已有 1 个')).toBeTruthy();

    // B-3: late resolve of 5,000-word check MUST NOT overwrite 10-word result!
    await act(async () => { bigGate.resolve(); });
    expect(screen.getByText('可新增 9 个单词，目标已有 1 个')).toBeTruthy();

    // B-7: rapid consecutive file replacements abort every superseded request
    const rapidSignals: AbortSignal[] = [];
    spyPreview.mockImplementation(async (bookId, words, opts) => {
      if (opts?.signal) rapidSignals.push(opts.signal);
      return origPreview(bookId, words, opts);
    });
    for (let i = 0; i < 6; i++) {
      fireEvent.change(screen.getByLabelText('选择导入文件'), {
        target: { files: [makeCsvFile(`Word\nrapid${i}`, `r${i}.csv`)] },
      });
    }
    expect(await screen.findByText('可新增 1 个单词，目标已有 0 个')).toBeTruthy();
    // All but the latest request (if any started) must have been aborted
    if (rapidSignals.length > 1) {
      for (let i = 0; i < rapidSignals.length - 1; i++) {
        expect(rapidSignals[i].aborted).toBe(true);
      }
    }

    // F-10 & B-2: CSV -> 粘贴 -> CSV and target switch A -> B -> A
    fireEvent.click(screen.getByRole('radio', { name: '批量粘贴' }));
    fireEvent.change(screen.getByLabelText('粘贴单词列表'), { target: { value: 'apple banana' } });
    expect(await screen.findByText('可新增 1 个单词，目标已有 1 个')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: '文件' }));
    expect(await screen.findByText('可新增 1 个单词，目标已有 0 个')).toBeTruthy();

    // Switch target A -> B -> A (B has banana, A has apple)
    fireEvent.change(screen.getByLabelText('选择导入文件'), {
      target: { files: [makeCsvFile('Word\nbanana', 'target-switch.csv')] },
    });
    expect(await screen.findByText('可新增 1 个单词，目标已有 0 个')).toBeTruthy();
    await go(pathB);
    await targetBtn('乙本');
    expect(await screen.findByText('可新增 0 个单词，目标已有 1 个')).toBeTruthy();
    await go(pathA);
    await targetBtn('甲本');
    expect(await screen.findByText('可新增 1 个单词，目标已有 0 个')).toBeTruthy();

    // B-6: leave page (confirming leave guard) and re-enter same URL -> clean fresh state
    await go('/search');
    const leaveDialog = await screen.findByRole('dialog', { name: '尚有未导入的内容' });
    fireEvent.click(within(leaveDialog).getByRole('button', { name: '放弃并离开' }));
    await screen.findByLabelText('查词输入框');
    await go(pathA);
    await targetBtn('甲本');
    expect(screen.queryByText(/可新增/)).toBeNull();

    // Re-enter recovered draft to test B-10 (failure + read-only retry) and F-12 / B-9 (silent restore during check)
    spyPreview.mockRestore();
    expect(await snapshot()).toEqual(baseline);
  });

  it('B-10 & F-12 / B-9: 查询失败支持只读重试零写入，核对期间无广播完整恢复进入恢复提示且零写入', async () => {
    const { baseline } = await recoverCsvDraft('列甲;列乙\napple;banana');
    const origPreview = draftPreview.previewImportDraft;
    const spyPreview = vi.spyOn(draftPreview, 'previewImportDraft')
      .mockRejectedValueOnce(new Error('transient IDB error'))
      .mockImplementationOnce((bookId, words, opts) => origPreview(bookId, words, opts));

    fireEvent.click(screen.getByRole('button', { name: '返回原目标并保留草稿' }));
    expect(await screen.findByText('暂时无法核对目标词本中的重复词，请检查草稿。')).toBeTruthy();
    const retryBtn = screen.getByRole('button', { name: '重新核对' });
    expect(await snapshot()).toEqual(baseline);

    // Read-only retry succeeds cleanly
    fireEvent.click(retryBtn);
    expect(await screen.findByText('可新增 1 个单词，目标已有 0 个')).toBeTruthy();
    expect(await snapshot()).toEqual(baseline);

    // F-12 / B-9: silent restore before next check -> displays restore error & reopen link, no retry button
    spyPreview.mockRestore();
    const restore = await prepareSilentRestore();
    await restore();
    const restored = await snapshot();
    expect(restored.generation).toBe(1);

    fireEvent.click(screen.getByRole('radio', { name: '列甲' }));
    expect(await screen.findByText(/数据已恢复，旧操作未执行/)).toBeTruthy();
    expect(screen.getByRole('link', { name: /在新页面重新打开单词本/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '重新核对' })).toBeNull();
    expect(await snapshot()).toEqual(restored);
  });

  it('C-23, C-24, C-25, C-26 & F-5 (encoding): 真实历史评分库下 5000→10 词、连续 10 次进入服务替换、编码切换、切本 A→B→A 与离页重入均真实中止且零积压', async () => {
    // Seed real review history into the isolated DB before recovery
    await db.recallReviews.bulkPut(
      Array.from({ length: 300 }, (_, i) => ({
        id: `ui-rr-${i}`,
        wordId: createWordId(`${String.fromCharCode(97 + (i % 26))}histui${i}`),
        sessionId: 'ui-hist-r',
        studyDate: '2025-01-01',
        reviewedAt: 1_700_000_000_000 + i * 1000,
        task: 'review' as const,
        rating: 'Good' as const,
      })),
    );
    await db.spellingReviews.bulkPut(
      Array.from({ length: 300 }, (_, i) => ({
        id: `ui-sr-${i}`,
        wordId: createWordId(`${String.fromCharCode(97 + (i % 26))}histui${i}`),
        sessionId: 'ui-hist-s',
        studyDate: '2025-01-01',
        reviewedAt: 1_700_000_000_500 + i * 1000,
        rating: 'Good' as const,
      })),
    );

    const { go, targetBtn, pathA, pathB, baseline } = await recoverCsvDraft('列甲;列乙\napple;banana');
    fireEvent.click(screen.getByRole('button', { name: '返回原目标并保留草稿' }));
    expect(await screen.findByText('可新增 1 个单词，目标已有 0 个')).toBeTruthy();

    const origPreview = draftPreview.previewImportDraft;
    const records: Array<{ count: number; signal?: AbortSignal; settled: Promise<'ok' | 'abort' | 'err'> }> = [];
    let onNextCall: (() => void) | null = null;
    const spyPreview = vi.spyOn(draftPreview, 'previewImportDraft').mockImplementation((bookId, words, opts) => {
      const p = origPreview(bookId, words, opts);
      const settled = p.then(
        () => 'ok' as const,
        (err: unknown) => (
          typeof err === 'object' && err !== null && 'name' in err && (err as { name: unknown }).name === 'AbortError'
            ? ('abort' as const)
            : ('err' as const)
        ),
      );
      records.push({ count: words.length, signal: opts?.signal, settled });
      if (onNextCall) {
        const fn = onNextCall;
        onNextCall = null;
        fn();
      }
      return p;
    });

    const waitNextCall = () => new Promise<void>((resolve) => { onNextCall = resolve; });

    // C-23: Real 5,000-word preview enters real DB service, immediately replaced by 10-word file
    const words5000 = ['Word', ...Array.from({ length: 5000 }, (_, i) => `${String.fromCharCode(97 + (i % 26))}-ui5k-${i}`)].join('\n');
    const words10 = ['Word', 'apple', ...Array.from({ length: 9 }, (_, i) => `uismall${i}`)].join('\n');
    const entered5k = waitNextCall();
    fireEvent.change(screen.getByLabelText('选择导入文件'), {
      target: { files: [makeCsvFile(words5000, 'real-5000.csv')] },
    });
    await entered5k;
    fireEvent.change(screen.getByLabelText('选择导入文件'), {
      target: { files: [makeCsvFile(words10, 'real-10.csv')] },
    });
    expect(await screen.findByText('可新增 9 个单词，目标已有 1 个')).toBeTruthy();
    expect(records[0].count).toBe(5000);
    expect(records[0].signal?.aborted).toBe(true);
    expect(await records[0].settled).toBe('abort');

    // C-24: 10 consecutive rapid file replacements where EVERY ONE genuinely enters previewImportDraft
    const startIdx = records.length;
    for (let i = 0; i < 10; i++) {
      const entered = waitNextCall();
      const body = i === 9
        ? 'Word\napple\nbanana'
        : ['Word', ...Array.from({ length: 120 }, (_, j) => `${String.fromCharCode(97 + (j % 26))}-rapid-${i}-${j}`)].join('\n');
      fireEvent.change(screen.getByLabelText('选择导入文件'), {
        target: { files: [makeCsvFile(body, `rapid10-${i}.csv`)] },
      });
      await entered;
    }
    expect(await screen.findByText('可新增 1 个单词，目标已有 1 个')).toBeTruthy();
    const rapidRecs = records.slice(startIdx);
    expect(rapidRecs).toHaveLength(10);
    const rapidOutcomes = await Promise.all(rapidRecs.map((r) => r.settled));
    for (let i = 0; i < 9; i++) {
      expect(rapidRecs[i].signal?.aborted).toBe(true);
    }
    expect(rapidOutcomes[9]).toBe('ok');

    // F-5 encoding change invalidates active preview cleanly
    const encEntered = waitNextCall();
    fireEvent.change(screen.getByLabelText('文件编码'), { target: { value: 'gb18030' } });
    await encEntered;
    expect(await screen.findByText('可新增 1 个单词，目标已有 1 个')).toBeTruthy();

    // C-25: A -> B -> A while real historical preview is running
    const c25Entered = waitNextCall();
    fireEvent.change(screen.getByLabelText('选择导入文件'), {
      target: { files: [makeCsvFile(['Word', ...Array.from({ length: 400 }, (_, j) => `${String.fromCharCode(97 + (j % 26))}-c25-${j}`)].join('\n'), 'c25.csv')] },
    });
    await c25Entered;
    const c25Rec = records[records.length - 1];
    await go(pathB);
    await targetBtn('乙本');
    expect(c25Rec.signal?.aborted).toBe(true);
    await go(pathA);
    await targetBtn('甲本');
    expect(await screen.findByText('可新增 400 个单词，目标已有 0 个')).toBeTruthy();

    // C-26: leave page while real preview is running, then re-enter same URL -> no stale count or leak
    const c26Entered = waitNextCall();
    fireEvent.change(screen.getByLabelText('选择导入文件'), {
      target: { files: [makeCsvFile(['Word', ...Array.from({ length: 300 }, (_, j) => `${String.fromCharCode(97 + (j % 26))}-c26-${j}`)].join('\n'), 'c26.csv')] },
    });
    await c26Entered;
    const c26Rec = records[records.length - 1];
    await go('/search');
    const c26LeaveDialog = await screen.findByRole('dialog', { name: '尚有未导入的内容' });
    fireEvent.click(within(c26LeaveDialog).getByRole('button', { name: '放弃并离开' }));
    await screen.findByLabelText('查词输入框');
    expect(c26Rec.signal?.aborted).toBe(true);
    await Promise.all(records.map((r) => r.settled));
    await go(pathA);
    await targetBtn('甲本');
    expect(screen.queryByText(/可新增/)).toBeNull();

    spyPreview.mockRestore();
    expect(await snapshot()).toEqual(baseline);
  });

  it('C-29: 旧任务取消后迟到的 resolve、reject 与 finally 不覆盖新任务结果也不提前释放新任务加载态', async () => {
    const { baseline } = await recoverCsvDraft('列甲;列乙\napple;banana');
    fireEvent.click(screen.getByRole('button', { name: '返回原目标并保留草稿' }));
    expect(await screen.findByText('可新增 1 个单词，目标已有 0 个')).toBeTruthy();

    const oldResolveGate = deferred<Awaited<ReturnType<typeof draftPreview.previewImportDraft>>>();
    const oldRejectGate = deferred<Awaited<ReturnType<typeof draftPreview.previewImportDraft>>>();
    const newGate = deferred<Awaited<ReturnType<typeof draftPreview.previewImportDraft>>>();

    const spyPreview = vi.spyOn(draftPreview, 'previewImportDraft')
      .mockReturnValueOnce(oldResolveGate.promise)
      .mockReturnValueOnce(oldRejectGate.promise)
      .mockReturnValueOnce(newGate.promise);

    // 1st task (will resolve late after superseded)
    fireEvent.change(screen.getByLabelText('选择导入文件'), {
      target: { files: [makeCsvFile('Word\nold1', 'c29-1.csv')] },
    });
    expect(await screen.findByText('正在核对目标词本…')).toBeTruthy();

    // 2nd task (will reject late after superseded)
    fireEvent.change(screen.getByLabelText('选择导入文件'), {
      target: { files: [makeCsvFile('Word\nold2', 'c29-2.csv')] },
    });
    expect(await screen.findByText('正在核对目标词本…')).toBeTruthy();

    // 3rd (current) task stays pending
    fireEvent.change(screen.getByLabelText('选择导入文件'), {
      target: { files: [makeCsvFile('Word\napple', 'c29-3.csv')] },
    });
    expect(await screen.findByText('正在核对目标词本…')).toBeTruthy();

    // Settle 1st (late resolve) and 2nd (late reject + finally) while 3rd is still loading
    await act(async () => {
      oldResolveGate.resolve({
        wordbookId: 'stale',
        generation: 0,
        activeDictionaryVersion: 'v1',
        rawInputCount: 1,
        validInputCount: 1,
        ignoredInputCount: 0,
        uniqueTargetCount: 1,
        addableCount: 99,
        matchedAddableCount: 0,
        unmatchedAddableCount: 99,
        existingCount: 0,
        duplicateInputCount: 0,
        ambiguousInputCount: 0,
        ambiguousUniqueCount: 0,
      });
      oldRejectGate.reject(new Error('late stale failure'));
    });

    // 3rd task must STILL be in loading state, with neither stale 99 count nor stale error!
    expect(screen.getByText('正在核对目标词本…')).toBeTruthy();
    expect(screen.queryByText(/可新增 99/)).toBeNull();
    expect(screen.queryByText(/暂时无法核对/)).toBeNull();

    // Now resolve 3rd task -> accurate result displayed
    await act(async () => {
      newGate.resolve({
        wordbookId: 'cur',
        generation: 0,
        activeDictionaryVersion: 'v1',
        rawInputCount: 1,
        validInputCount: 1,
        ignoredInputCount: 0,
        uniqueTargetCount: 1,
        addableCount: 0,
        matchedAddableCount: 0,
        unmatchedAddableCount: 0,
        existingCount: 1,
        duplicateInputCount: 1,
        ambiguousInputCount: 0,
        ambiguousUniqueCount: 0,
      });
    });
    expect(await screen.findByText('可新增 0 个单词，目标已有 1 个')).toBeTruthy();

    spyPreview.mockRestore();
    expect(await snapshot()).toEqual(baseline);
  });
});
