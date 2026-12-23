// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QuickNoteSheet } from '../../components/QuickNoteSheet';
import { ToastProvider } from '../../components/Toast';
import { studyPath, wordPath } from '../../components/format';
import { db } from '../../db/instance';
import { DataGenerationProvider } from '../../hooks/useDataGeneration';
import { DictionaryProvider } from '../../hooks/useDictionaryStatus';
import { SettingsProvider } from '../../hooks/useSettings';
import { WordbooksProvider } from '../../hooks/useWordbooks';
import { hasAppWrites } from '../../lib/app-writes';
import { createWordId } from '../../lib/word-identity';
import { createBackupService } from '../../services/backup';
import * as dataGenerationService from '../../services/data-generation';
import { DataGenerationError, getDataGeneration } from '../../services/data-generation';
import * as dictionaryService from '../../services/dictionary';
import { deleteWordNote, saveWordNote } from '../../services/dictionary';
import { startRecallSession } from '../../services/recall-sessions';
import { addWordbookWords, createWordbook } from '../../services/wordbooks';
import type { WordId, WordNote } from '../../types';
import { WordDetail } from '../WordDetailPage';
import { renderApp, resetDb, seedDictionary } from './helpers';
import { dictionaryInitController } from './mock-dictionary-init';

vi.mock('../../services/dictionary-init', async () => {
  const mod = await import('./mock-dictionary-init');
  return mod.dictionaryInitMock;
});

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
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

async function runNoBroadcastRestore(
  expectedGen: number,
  afterRestore?: (newGen: number) => Promise<void>,
) {
  const backupService = createBackupService(db);
  const backup = await backupService.exportBackup();
  const validated = await backupService.validateBackup(backup.text);
  const prep = await backupService.prepareRestore(validated, expectedGen);
  const result = await backupService.restoreBackup(prep, true);
  expect(result.status).toBe('restored');
  const nextGen = await getDataGeneration();
  expect(nextGen).toBeGreaterThan(expectedGen);
  if (afterRestore) {
    await afterRestore(nextGen);
  }
  return nextGen;
}

describe('个人笔记事务内并发保护界面层回归测试（WordDetail + QuickNoteSheet）', () => {
  beforeEach(async () => {
    await resetDb();
    dictionaryInitController.reset();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('1. WordDetail：写前核验通过后进入 saveWordNote 事务前他页修改/新建/删除，均由事务内 NOTE_CHANGED 阻断，不自动重试覆写，保留草稿且传真实 expected', async () => {
    const user = userEvent.setup();
    const version = await seedDictionary([
      { word: 'transact', translation: 'v. 办理，交易' },
      { word: 'freshnote', translation: 'n. 空笔记词' },
    ]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    const wordId = createWordId('transact');
    const gen = await getDataGeneration();
    const n0 = await saveWordNote(wordId, { text: '初始笔记 N0', examples: ['Ex0'] }, gen, null);

    // 场景 A：修改已有笔记，前置核验通过后他页抢先保存 N1 -> 真实事务内抛 NOTE_CHANGED
    const viewA = renderApp(wordPath(wordId));
    expect(await screen.findByText('初始笔记 N0')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '编辑' }));
    const noteInput = screen.getByLabelText('笔记') as HTMLTextAreaElement;
    await user.clear(noteInput);
    await user.type(noteInput, '我的本地修改草稿');

    const realSave = dictionaryService.saveWordNote;
    const expectedCalls: Array<WordNote | null | undefined> = [];
    let peerNote!: WordNote;
    const saveSpy = vi
      .spyOn(dictionaryService, 'saveWordNote')
      .mockImplementation(async (id, input, g, expected) => {
        expectedCalls.push(expected);
        // Simulate CE-3: right before A's write transaction starts, peer commits N1
        if (expectedCalls.length === 1) {
          peerNote = await realSave(id, { text: '竞争窗口他页笔记 N1', examples: ['PeerEx'] }, g, n0);
        }
        return realSave(id, input, g, expected);
      });

    await user.click(screen.getByRole('button', { name: '保存笔记' }));

    expect(await screen.findByRole('button', { name: '加载最新笔记' })).toBeTruthy();
    // 明确传入原快照 N0，且只调用了一次 saveWordNote（绝无自动拿新 expected 重试覆写）
    expect(expectedCalls).toEqual([n0]);
    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(noteInput.value).toBe('我的本地修改草稿');
    expect(await db.wordNotes.get(wordId)).toEqual(peerNote);

    // 场景 B：用户主动加载最新笔记后，前置核验通过但进入事务前他页删除笔记 -> 事务内拒绝且不复活
    await user.click(screen.getByRole('button', { name: '加载最新笔记' }));
    expect(noteInput.value).toBe('竞争窗口他页笔记 N1');
    await user.type(noteInput, ' 再编辑');

    saveSpy.mockImplementationOnce(async (id, input, g, expected) => {
      expect(expected).toEqual(peerNote);
      await deleteWordNote(id, peerNote, g);
      return realSave(id, input, g, expected);
    });

    await user.click(screen.getByRole('button', { name: '保存笔记' }));
    expect(await screen.findByText(/笔记已在其他页面被删除/)).toBeTruthy();
    expect(await screen.findByRole('button', { name: '加载最新笔记' })).toBeTruthy();
    expect(noteInput.value).toBe('竞争窗口他页笔记 N1 再编辑');
    expect(await db.wordNotes.get(wordId)).toBeUndefined();
    expect(saveSpy).toHaveBeenCalledTimes(2);
    viewA.unmount();

    // 场景 C：原本无笔记，必须显式传 expected = null（绝非 undefined），竞争窗口他页新建时阻断
    const emptyId = createWordId('freshnote');
    renderApp(wordPath(emptyId));
    expect(await screen.findByRole('button', { name: '添加笔记' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '添加笔记' }));
    const emptyInput = screen.getByLabelText('笔记') as HTMLTextAreaElement;
    await user.type(emptyInput, 'A 的新建草稿');

    let peerCreated!: WordNote;
    saveSpy.mockImplementationOnce(async (id, input, g, expected) => {
      expect(expected).toBeNull();
      peerCreated = await realSave(id, { text: '他页抢先新建', examples: [] }, g, null);
      return realSave(id, input, g, expected);
    });

    await user.click(screen.getByRole('button', { name: '保存笔记' }));
    expect(await screen.findByText(/已在其他页面新建笔记/)).toBeTruthy();
    expect(await screen.findByRole('button', { name: '加载最新笔记' })).toBeTruthy();
    expect(emptyInput.value).toBe('A 的新建草稿');
    expect(await db.wordNotes.get(emptyId)).toEqual(peerCreated);
  });

  it('2. QuickNoteSheet：事务内 NOTE_CHANGED（前置核验后他页新建/修改/删除）、冲突重读失败与只读重试恢复', async () => {
    const user = userEvent.setup();
    const version = await seedDictionary([{ word: 'apple', translation: 'n. 苹果' }]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    const gen = await getDataGeneration();
    const book = await createWordbook('背诵笔记并发本', gen);
    const apple = createWordId('apple');
    await addWordbookWords(book.id, [apple], gen);

    const started = await startRecallSession(book.id, undefined, gen);
    expect(started?.state).toBe('ready');
    if (started?.state !== 'ready') return;

    renderApp(studyPath(started.session.id));
    await screen.findByRole('heading', { name: 'apple' });
    await user.click(screen.getByRole('button', { name: '显示释义' }));

    // 1. 原本无笔记 -> 打开 QuickNoteSheet，确认传入 expected = null，在竞争窗口中他页新建
    await user.click(screen.getByRole('button', { name: '添加笔记' }));
    const dialog = await screen.findByRole('dialog', { name: /我的笔记/ });
    const noteInput = within(dialog).getByLabelText('笔记') as HTMLTextAreaElement;
    await user.type(noteInput, '快捷新建草稿');

    const realSave = dictionaryService.saveWordNote;
    const realGetDetails = dictionaryService.getWordDetails;
    let peerNote!: WordNote;
    const saveSpy = vi
      .spyOn(dictionaryService, 'saveWordNote')
      .mockImplementationOnce(async (id, input, g, expected) => {
        expect(expected).toBeNull();
        peerNote = await realSave(id, { text: '他页先建笔记 B', examples: ['ExB'] }, g, null);
        return realSave(id, input, g, expected);
      });

    // 同时让事务冲突后的重读 getWordDetails 先失败一次，验证保留草稿与只读重试
    let failNextRead = false;
    const detailsSpy = vi
      .spyOn(dictionaryService, 'getWordDetails')
      .mockImplementation(async (id) => {
        if (failNextRead) {
          failNextRead = false;
          throw new Error('临时存储读取中断');
        }
        return realGetDetails(id);
      });
    // 第一次 getWordDetails 是写前核验（成功返回 null），第二次是 NOTE_CHANGED 后的重读（失败）
    let detailsCall = 0;
    detailsSpy.mockImplementation(async (id) => {
      detailsCall += 1;
      if (detailsCall === 2) {
        throw new Error('临时存储读取中断');
      }
      return realGetDetails(id);
    });

    await user.click(within(dialog).getByRole('button', { name: '保存笔记' }));

    // 进入只读重试状态：不伪造空笔记、保留草稿、无「加载最新笔记」、不自动重试 saveWordNote
    const retryReadBtn = await within(dialog).findByRole('button', { name: '重新读取最新笔记' });
    expect(within(dialog).getByText(/本次保存未生效，且重新读取最新笔记失败/)).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: '加载最新笔记' })).toBeNull();
    expect(noteInput.value).toBe('快捷新建草稿');
    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(await db.wordNotes.get(apple)).toEqual(peerNote);

    const beforeRetry = await snapshot13TablesAndGeneration();
    await user.click(retryReadBtn);

    const loadLatestBtn = await within(dialog).findByRole('button', { name: '加载最新笔记' });
    expect(within(dialog).getByText(/已在其他页面新建笔记/)).toBeTruthy();
    expect(saveSpy).toHaveBeenCalledTimes(1); // 只读重试绝不再次写库
    expect(await snapshot13TablesAndGeneration()).toEqual(beforeRetry);

    // 用户主动加载最新笔记并提交新内容 -> 携带 peerNote 快照成功保存
    await user.click(loadLatestBtn);
    expect(noteInput.value).toBe('他页先建笔记 B');
    await user.clear(noteInput);
    await user.type(noteInput, '合并后的最终笔记');

    const passedExpected: Array<WordNote | null | undefined> = [];
    saveSpy.mockImplementation(async (id, input, g, expected) => {
      passedExpected.push(expected);
      return realSave(id, input, g, expected);
    });
    await user.click(within(dialog).getByRole('button', { name: '保存笔记' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: /我的笔记/ })).toBeNull());
    expect(passedExpected).toEqual([peerNote]);
    expect((await db.wordNotes.get(apple))?.text).toBe('合并后的最终笔记');
    expect(await screen.findByText('合并后的最终笔记')).toBeTruthy();
  });

  it('3. 冲突后重读代次失败区分「无法核实数据代次」，以及重读期间完整恢复优先进入代次失效锁定态', async () => {
    const user = userEvent.setup();
    const version = await seedDictionary([{ word: 'priority', translation: 'n. 优先级' }]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    const wordId = createWordId('priority');
    const g0 = await getDataGeneration();
    const n0 = await saveWordNote(wordId, { text: '原笔记 N0', examples: [] }, g0, null);

    renderApp(wordPath(wordId));
    expect(await screen.findByText('原笔记 N0')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '编辑' }));
    const input = screen.getByLabelText('笔记') as HTMLTextAreaElement;
    await user.type(input, ' 草稿');

    const realSave = dictionaryService.saveWordNote;
    const realGetGen = dataGenerationService.getDataGeneration;
    let genCall = 0;

    // 写前核验通过 -> 事务内 NOTE_CHANGED -> 重读时 getDataGeneration 抛 generation-unavailable
    vi.spyOn(dictionaryService, 'saveWordNote').mockImplementationOnce(async (id, data, g, exp) => {
      await realSave(id, { text: '他页修改 N1', examples: [] }, g, n0);
      return realSave(id, data, g, exp);
    });
    vi.spyOn(dataGenerationService, 'getDataGeneration').mockImplementation(async () => {
      genCall += 1;
      if (genCall === 2) {
        throw new DataGenerationError('generation-unavailable');
      }
      return realGetGen();
    });

    await user.click(screen.getByRole('button', { name: '保存笔记' }));

    // 明确提示「无法核实当前数据代次」，绝不断言已恢复，不泄露未核实的 N1
    expect(await screen.findByText(/无法核实当前数据代次/)).toBeTruthy();
    expect(screen.queryByText('他页修改 N1')).toBeNull();
    expect(screen.queryByRole('button', { name: '加载最新笔记' })).toBeNull();
    const retryBtn = screen.getByRole('button', { name: '重新读取最新笔记' });
    expect(input.value).toBe('原笔记 N0 草稿');

    // 在用户点击只读重试前，他页完成无广播全量恢复
    await runNoBroadcastRestore(g0, async (newGen) => {
      await realSave(wordId, { text: '新代次笔记 N_newgen', examples: [] }, newGen);
    });
    const afterRestore = await snapshot13TablesAndGeneration();

    await user.click(retryBtn);
    expect(await screen.findByText(/数据已恢复，旧操作未执行/)).toBeTruthy();
    expect(input.disabled).toBe(true);
    expect(screen.queryByText('新代次笔记 N_newgen')).toBeNull();
    expect(screen.queryByRole('button', { name: '加载最新笔记' })).toBeNull();
    expect(await snapshot13TablesAndGeneration()).toEqual(afterRestore);
  });

  it('4. 普通存储错误与无修改/取消零写入及重复点击保护（QuickNoteSheet & WordDetail）', async () => {
    const user = userEvent.setup();
    const version = await seedDictionary([{ word: 'storageerr', translation: 'n. 存储测试' }]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    const wordId = createWordId('storageerr');
    const gen = await getDataGeneration();
    await saveWordNote(wordId, { text: '已有笔记', examples: ['Ex1'] }, gen, null);

    const beforeNoOp = await snapshot13TablesAndGeneration();
    renderApp(wordPath(wordId));
    expect(await screen.findByText('已有笔记')).toBeTruthy();

    // 无修改提交与取消均零写入
    await user.click(screen.getByRole('button', { name: '编辑' }));
    await user.click(screen.getByRole('button', { name: '保存笔记' }));
    expect(await screen.findByRole('button', { name: '编辑' })).toBeTruthy();
    expect(await snapshot13TablesAndGeneration()).toEqual(beforeNoOp);

    await user.click(screen.getByRole('button', { name: '编辑' }));
    const input = screen.getByLabelText('笔记') as HTMLTextAreaElement;
    await user.type(input, ' 临时未保存');
    await user.click(screen.getByRole('button', { name: '取消' }));
    expect(await screen.findByText('已有笔记')).toBeTruthy();
    expect(await snapshot13TablesAndGeneration()).toEqual(beforeNoOp);

    // 重复点击与普通存储错误：仅发起一次写调用、保留草稿、显示存储错误而非冲突/恢复
    await user.click(screen.getByRole('button', { name: '编辑' }));
    const input2 = screen.getByLabelText('笔记') as HTMLTextAreaElement;
    await user.type(input2, ' 待重试草稿');

    const deferredSave = createDeferred<WordNote>();
    const saveSpy = vi
      .spyOn(dictionaryService, 'saveWordNote')
      .mockImplementationOnce(() => deferredSave.promise);

    const saveBtn = screen.getByRole('button', { name: '保存笔记' });
    await user.click(saveBtn);
    await user.click(saveBtn);

    await waitFor(() => expect(saveSpy).toHaveBeenCalledTimes(1));
    await act(async () => {
      deferredSave.reject(new Error('QuotaExceededError: disk full'));
      await Promise.resolve();
    });

    expect(await screen.findByText(/笔记保存失败：操作失败，请稍后重试.*草稿已保留/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '加载最新笔记' })).toBeNull();
    expect(input2.disabled).toBe(false);
    expect(input2.value).toBe('已有笔记 待重试草稿');
    expect(await snapshot13TablesAndGeneration()).toEqual(beforeNoOp);
  });

  it('5. 离页保护与切词迟到隔离：已确认合法保存卸载后仍安全完成（无过期 Toast），切词迟到不污染新词条也不释放新锁', async () => {
    const user = userEvent.setup();
    const version = await seedDictionary([
      { word: 'wordalpha', translation: 'n. 甲词' },
      { word: 'wordbeta', translation: 'n. 乙词' },
    ]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    const idA = createWordId('wordalpha');
    const idB = createWordId('wordbeta');
    const gen = await getDataGeneration();
    const noteB0 = await saveWordNote(idB, { text: 'B 初始笔记', examples: [] }, gen, null);

    // Part A: QuickNoteSheet 已确认合法保存，在写前核验/写事务期间卸载 -> 合法写事务在 trackAppWrite 下继续完成且不触发 onSaved/Toast
    const onSaved = vi.fn();
    const onClose = vi.fn();
    const realGetDetails = dictionaryService.getWordDetails;
    const deferredPreRead = createDeferred<Awaited<ReturnType<typeof realGetDetails>>>();
    const getDetailsSpy = vi
      .spyOn(dictionaryService, 'getWordDetails')
      .mockImplementationOnce(() => deferredPreRead.promise);

    const quickView = render(
      <QuickNoteSheet
        open
        wordId={idA}
        wordText="wordalpha"
        generation={gen}
        initialNote={null}
        onClose={onClose}
        onSaved={onSaved}
      />,
    );

    await user.type(screen.getByLabelText('笔记'), '离页后也应落盘的合法笔记');
    await user.click(screen.getByRole('button', { name: '保存笔记' }));

    // 确认 trackAppWrite 已登记在途写入
    await waitFor(() => expect(hasAppWrites()).toBe(true));

    // 卸载 QuickNoteSheet（模拟离页）
    quickView.unmount();
    expect(hasAppWrites()).toBe(true);

    // 放行写前只读核验 -> 仍安全完成 saveWordNote 事务，但绝不调用 onSaved / onClose
    const actualDetailsA = await realGetDetails(idA);
    await act(async () => {
      deferredPreRead.resolve(actualDetailsA);
      await Promise.resolve();
    });

    await waitFor(() => expect(hasAppWrites()).toBe(false));
    expect((await db.wordNotes.get(idA))?.text).toBe('离页后也应落盘的合法笔记');
    expect(onSaved).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    getDetailsSpy.mockRestore();

    // Part B: WordDetail 宽屏切词 A -> B 时，A 的迟到写事务不污染 B 的草稿、不释放 B 的操作锁、不把 A 写入 B
    const noteA0 = (await db.wordNotes.get(idA))!;
    const deferredSaveA = createDeferred<WordNote>();
    const deferredSaveB = createDeferred<WordNote>();
    const realSave = dictionaryService.saveWordNote;
    vi.spyOn(dictionaryService, 'saveWordNote').mockImplementation((id, input, g, expected) => {
      if (id === idA) {
        return deferredSaveA.promise.then(() => realSave(id, input, g, expected));
      }
      if (id === idB) {
        return deferredSaveB.promise.then(() => realSave(id, input, g, expected));
      }
      return realSave(id, input, g, expected);
    });

    function SwitchHarness() {
      const [currentId, setCurrentId] = useState<WordId>(idA);
      return (
        <MemoryRouter>
          <DataGenerationProvider restored={false}>
            <SettingsProvider>
              <DictionaryProvider>
                <WordbooksProvider>
                  <ToastProvider>
                    <button type="button" onClick={() => setCurrentId(idB)}>
                      切换到B
                    </button>
                    <WordDetail validWordId={currentId} />
                  </ToastProvider>
                </WordbooksProvider>
              </DictionaryProvider>
            </SettingsProvider>
          </DataGenerationProvider>
        </MemoryRouter>
      );
    }

    render(<SwitchHarness />);
    expect(await screen.findByText('离页后也应落盘的合法笔记')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '编辑' }));
    const areaA = screen.getByLabelText('笔记') as HTMLTextAreaElement;
    await user.clear(areaA);
    await user.type(areaA, 'A 切词前提交');
    await user.click(screen.getByRole('button', { name: '保存笔记' }));

    // 切到词条 B 并开始保存 B
    await user.click(screen.getByRole('button', { name: '切换到B' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'wordbeta' })).toBeTruthy();
    expect(await screen.findByText('B 初始笔记')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '编辑' }));
    const areaB = screen.getByLabelText('笔记') as HTMLTextAreaElement;
    await user.clear(areaB);
    await user.type(areaB, 'B 新草稿');
    await user.click(screen.getByRole('button', { name: '保存笔记' }));

    // 此时 A 的保存先完成（迟到结算）：不得弹出 A 的成功提示，不得解除 B 的保存锁定，不得把 A 的内容写进 B
    await act(async () => {
      deferredSaveA.resolve(noteA0);
      await Promise.resolve();
    });

    await waitFor(async () => {
      expect((await db.wordNotes.get(idA))?.text).toBe('A 切词前提交');
    });
    expect(screen.queryByText('笔记已保存')).toBeNull();
    expect((screen.getByLabelText('笔记') as HTMLTextAreaElement).value).toBe('B 新草稿');
    expect((screen.getByLabelText('笔记') as HTMLTextAreaElement).disabled).toBe(true);

    // 放行 B 的保存 -> B 正常落盘且仅更新 B
    await act(async () => {
      deferredSaveB.resolve(noteB0);
      await Promise.resolve();
    });

    expect(await screen.findByText('B 新草稿')).toBeTruthy();
    expect((await db.wordNotes.get(idB))?.text).toBe('B 新草稿');
    expect((await db.wordNotes.get(idA))?.text).toBe('A 切词前提交');
  });
});
