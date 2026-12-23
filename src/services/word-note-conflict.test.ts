import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WordFlowDatabase } from '../db/database';
import { createWordId } from '../lib/word-identity';
import type { WordId, WordNote } from '../types';
import { createBackupService } from './backup';
import { DataGenerationError, readDataGeneration } from './data-generation';
import { createDictionaryService, DictionaryError } from './dictionary';

async function snapshotDatabase(database: WordFlowDatabase) {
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
    readDataGeneration(database),
    database.customWords.toArray(),
    database.wordNotes.toArray(),
    database.wordbooks.toArray(),
    database.wordbookMembers.toArray(),
    database.recallCards.toArray(),
    database.recallReviews.toArray(),
    database.spellingCards.toArray(),
    database.spellingReviews.toArray(),
    database.dailyPlans.toArray(),
    database.learningSessions.toArray(),
    database.settings.toArray(),
    database.consolidationSessions.toArray(),
    database.consolidationRatings.toArray(),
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

function expectOnlyWordNotesChanged(
  before: Awaited<ReturnType<typeof snapshotDatabase>>,
  after: Awaited<ReturnType<typeof snapshotDatabase>>,
) {
  expect(after.generation).toBe(before.generation);
  for (const key of Object.keys(before.tables) as Array<keyof typeof before.tables>) {
    if (key === 'wordNotes') continue;
    expect(after.tables[key], `table ${key} should remain unchanged`).toEqual(before.tables[key]);
  }
}

describe('saveWordNote / deleteWordNote 事务内并发保护（NOTE-P1-1 / CE-1 至 CE-10）', () => {
  let dbName: string;
  let connA: WordFlowDatabase;
  let connB: WordFlowDatabase;
  let serviceA: ReturnType<typeof createDictionaryService>;
  let serviceB: ReturnType<typeof createDictionaryService>;
  const wordId: WordId = createWordId('concurrent');
  const otherWordId: WordId = createWordId('independent');

  beforeEach(async () => {
    dbName = `word-note-conflict-${crypto.randomUUID()}`;
    connA = new WordFlowDatabase(dbName);
    connB = new WordFlowDatabase(dbName);
    await connA.open();
    await connB.open();
    serviceA = createDictionaryService(connA);
    serviceB = createDictionaryService(connB);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-23T08:00:00.000Z'));
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    connA.close();
    connB.close();
    await WordFlowDatabase.delete(dbName);
  });

  it('CE-1：并发新建（expected=null）仅允许一个事务成功，另一个返回 NOTE_CHANGED 且不泄露隐私内容', async () => {
    const gen = await readDataGeneration(connA);
    const before = await snapshotDatabase(connA);

    const secretA = '私密草稿ALPHA';
    const secretB = '私密草稿BETA';

    const results = await Promise.allSettled([
      serviceA.saveWordNote(wordId, { text: secretA, examples: ['例句ALPHA'] }, gen, null),
      serviceB.saveWordNote(wordId, { text: secretB, examples: ['例句BETA'] }, gen, null),
    ]);

    const fulfilled = results.filter(
      (item): item is PromiseFulfilledResult<WordNote> => item.status === 'fulfilled',
    );
    const rejected = results.filter(
      (item): item is PromiseRejectedResult => item.status === 'rejected',
    );

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(DictionaryError);
    expect((rejected[0].reason as DictionaryError).code).toBe('NOTE_CHANGED');
    expect((rejected[0].reason as Error).message).not.toContain(secretA);
    expect((rejected[0].reason as Error).message).not.toContain(secretB);
    expect((rejected[0].reason as Error).message).not.toContain('例句ALPHA');
    expect((rejected[0].reason as Error).message).not.toContain('例句BETA');

    const persisted = await connA.wordNotes.get(wordId);
    expect(persisted).toEqual(fulfilled[0].value);
    expect([secretA, secretB]).toContain(persisted?.text);

    const after = await snapshotDatabase(connA);
    expectOnlyWordNotesChanged(before, after);
    expect(after.tables.wordNotes).toEqual([fulfilled[0].value]);
  });

  it('CE-2：并发修改同一旧快照 N0，仅首个成功事务更新，另一方返回 NOTE_CHANGED 且不发生静默覆盖', async () => {
    const gen = await readDataGeneration(connA);
    const n0 = await serviceA.saveWordNote(wordId, { text: '初始 N0', examples: ['Ex0'] }, gen, null);
    vi.setSystemTime(new Date('2026-12-23T08:00:05.000Z'));

    const before = await snapshotDatabase(connA);
    const results = await Promise.allSettled([
      serviceA.saveWordNote(wordId, { text: '修改 N1', examples: ['Ex1'] }, gen, n0),
      serviceB.saveWordNote(wordId, { text: '修改 N2', examples: ['Ex2'] }, gen, n0),
    ]);

    const fulfilled = results.filter(
      (item): item is PromiseFulfilledResult<WordNote> => item.status === 'fulfilled',
    );
    const rejected = results.filter(
      (item): item is PromiseRejectedResult => item.status === 'rejected',
    );

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(DictionaryError);
    expect((rejected[0].reason as DictionaryError).code).toBe('NOTE_CHANGED');

    const persisted = await connB.wordNotes.get(wordId);
    expect(persisted).toEqual(fulfilled[0].value);
    expect(['修改 N1', '修改 N2']).toContain(persisted?.text);

    const after = await snapshotDatabase(connA);
    expectOnlyWordNotesChanged(before, after);
  });

  it('CE-3：复现 NOTE-P1-1 / CE-6，写前只读检查通过后与写事务启动之间被他页修改，事务内必须拒绝旧写', async () => {
    const gen = await readDataGeneration(connA);
    const n0 = await serviceA.saveWordNote(wordId, { text: '旧笔记 N0', examples: ['Ex0'] }, gen, null);

    // A performs pre-write read & generation check -> sees N0 and gen
    const preRead = await serviceA.getWordDetails(wordId);
    const preGen = await readDataGeneration(connA);
    expect(preRead?.note).toEqual(n0);
    expect(preGen).toBe(gen);

    // Race window: B commits N1 before A starts saveWordNote write transaction
    vi.setSystemTime(new Date('2026-12-23T08:01:00.000Z'));
    const n1 = await serviceB.saveWordNote(wordId, { text: '他页先提交 N1', examples: ['ExB'] }, gen, n0);
    const afterPeer = await snapshotDatabase(connB);

    // A enters write transaction with expected = N0 -> MUST reject with NOTE_CHANGED
    await expect(
      serviceA.saveWordNote(wordId, { text: '迟到覆盖 A', examples: ['ExA'] }, preGen, preRead!.note),
    ).rejects.toMatchObject({ name: 'DictionaryError', code: 'NOTE_CHANGED' });

    expect(await connA.wordNotes.get(wordId)).toEqual(n1);
    expect(await snapshotDatabase(connA)).toEqual(afterPeer);
  });

  it('CE-4：编辑期间他页删除，A 提交旧编辑必须返回 NOTE_CHANGED 且不得自动复活已删除笔记', async () => {
    const gen = await readDataGeneration(connA);
    const n0 = await serviceA.saveWordNote(wordId, { text: '待删笔记 N0', examples: ['Ex0'] }, gen, null);

    await expect(serviceB.deleteWordNote(wordId, n0, gen)).resolves.toBe(true);
    const afterDelete = await snapshotDatabase(connB);
    expect(afterDelete.tables.wordNotes).toEqual([]);

    await expect(
      serviceA.saveWordNote(wordId, { text: '旧编辑复活尝试', examples: [] }, gen, n0),
    ).rejects.toMatchObject({ name: 'DictionaryError', code: 'NOTE_CHANGED' });

    expect(await connA.wordNotes.get(wordId)).toBeUndefined();
    expect(await snapshotDatabase(connA)).toEqual(afterDelete);
  });

  it('CE-5：编辑期间他页新建，A 基于 expected=null 提交必须返回 NOTE_CHANGED 且不得覆盖他页笔记', async () => {
    const gen = await readDataGeneration(connA);
    expect(await serviceA.getWordDetails(wordId)).toBeNull();

    const nB = await serviceB.saveWordNote(wordId, { text: 'B 新建笔记', examples: ['ExB'] }, gen, null);
    const afterPeerCreate = await snapshotDatabase(connB);

    await expect(
      serviceA.saveWordNote(wordId, { text: 'A 后建覆盖', examples: ['ExA'] }, gen, null),
    ).rejects.toMatchObject({ name: 'DictionaryError', code: 'NOTE_CHANGED' });

    expect(await connA.wordNotes.get(wordId)).toEqual(nB);
    expect(await snapshotDatabase(connA)).toEqual(afterPeerCreate);
  });

  it('CE-6：同毫秒冻结时钟（updatedAt 完全相同）下，正文/例句内容/顺序/数量任意变化均触发 NOTE_CHANGED，且克隆保护可变快照', async () => {
    const gen = await readDataGeneration(connA);
    const fixedMs = new Date('2026-12-23T09:00:00.000Z').getTime();
    vi.setSystemTime(fixedMs);

    const base = await serviceA.saveWordNote(
      wordId,
      { text: '同毫秒正文', examples: ['第一句', '第二句'] },
      gen,
      null,
    );
    expect(base.updatedAt).toBe(fixedMs);

    // 1. 正文改变（同一毫秒）
    const textChanged = await serviceB.saveWordNote(
      wordId,
      { text: '同毫秒正文-改', examples: ['第一句', '第二句'] },
      gen,
      base,
    );
    expect(textChanged.updatedAt).toBe(fixedMs);
    await expect(
      serviceA.saveWordNote(wordId, { text: '旧请求1', examples: [] }, gen, base),
    ).rejects.toMatchObject({ code: 'NOTE_CHANGED' });

    // 2. 例句内容改变（同一毫秒，正文不变）
    const exampleContentChanged = await serviceB.saveWordNote(
      wordId,
      { text: '同毫秒正文-改', examples: ['第一句', '第二句-改'] },
      gen,
      textChanged,
    );
    expect(exampleContentChanged.updatedAt).toBe(fixedMs);
    await expect(
      serviceA.saveWordNote(wordId, { text: '旧请求2', examples: [] }, gen, textChanged),
    ).rejects.toMatchObject({ code: 'NOTE_CHANGED' });

    // 3. 例句顺序改变（同一毫秒）
    const exampleOrderChanged = await serviceB.saveWordNote(
      wordId,
      { text: '同毫秒正文-改', examples: ['第二句-改', '第一句'] },
      gen,
      exampleContentChanged,
    );
    expect(exampleOrderChanged.updatedAt).toBe(fixedMs);
    await expect(
      serviceA.saveWordNote(wordId, { text: '旧请求3', examples: [] }, gen, exampleContentChanged),
    ).rejects.toMatchObject({ code: 'NOTE_CHANGED' });

    // 4. 例句数量改变（同一毫秒）
    const exampleLengthChanged = await serviceB.saveWordNote(
      wordId,
      { text: '同毫秒正文-改', examples: ['第二句-改', '第一句', '第三句'] },
      gen,
      exampleOrderChanged,
    );
    expect(exampleLengthChanged.updatedAt).toBe(fixedMs);
    await expect(
      serviceA.saveWordNote(wordId, { text: '旧请求4', examples: [] }, gen, exampleOrderChanged),
    ).rejects.toMatchObject({ code: 'NOTE_CHANGED' });

    // 5. 正文相同但例句不同（同一毫秒）
    const sameTextDiffExample = await serviceB.saveWordNote(
      wordId,
      { text: '同毫秒正文-改', examples: ['完全不同的例句'] },
      gen,
      exampleLengthChanged,
    );
    expect(sameTextDiffExample.updatedAt).toBe(fixedMs);
    await expect(
      serviceA.saveWordNote(wordId, { text: '同毫秒正文-改', examples: ['另一例句'] }, gen, exampleLengthChanged),
    ).rejects.toMatchObject({ code: 'NOTE_CHANGED' });

    // 6. 防御调用方在 await 期间修改传入的 expected 可变数组/对象
    const mutableExpected: WordNote = {
      ...sameTextDiffExample,
      examples: [...sameTextDiffExample.examples],
    };
    const savePromise = serviceA.saveWordNote(
      wordId,
      { text: '克隆快照保护成功', examples: ['Saved'] },
      gen,
      mutableExpected,
    );
    // Synchronously mutate expected while IndexedDB transaction is pending
    mutableExpected.text = '被调用方中途篡改';
    mutableExpected.examples.push('篡改例句');
    const committed = await savePromise;
    expect(committed.text).toBe('克隆快照保护成功');

    // 7. 校验 expected.wordId 与目标 wordId 不一致时拒绝且零写入
    const beforeMismatch = await snapshotDatabase(connA);
    await expect(
      serviceA.saveWordNote(otherWordId, { text: '跨词错误', examples: [] }, gen, committed),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(await snapshotDatabase(connA)).toEqual(beforeMismatch);
  });

  it('CE-7：保存与删除交错（先存后删、先删后存、重复删除幂等、删除确认期并发修改）', async () => {
    const gen = await readDataGeneration(connA);
    const n0 = await serviceA.saveWordNote(wordId, { text: '初始 N0', examples: ['E0'] }, gen, null);

    // 1. 保存先提交、旧删除后执行 -> deleteWordNote 返回 false，保留新笔记
    const n1 = await serviceB.saveWordNote(wordId, { text: '先保存 N1', examples: ['E1'] }, gen, n0);
    const afterN1 = await snapshotDatabase(connB);
    await expect(serviceA.deleteWordNote(wordId, n0, gen)).resolves.toBe(false);
    expect(await snapshotDatabase(connA)).toEqual(afterN1);

    // 2. 删除先提交、旧保存后执行 -> saveWordNote 返回 NOTE_CHANGED，不得复活
    await expect(serviceB.deleteWordNote(wordId, n1, gen)).resolves.toBe(true);
    const afterDelete = await snapshotDatabase(connB);
    await expect(
      serviceA.saveWordNote(wordId, { text: '旧保存尝试', examples: [] }, gen, n1),
    ).rejects.toMatchObject({ code: 'NOTE_CHANGED' });
    expect(await snapshotDatabase(connA)).toEqual(afterDelete);

    // 3. 另一页面已删除后再次删除 -> 返回 true 且零写入
    await expect(serviceA.deleteWordNote(wordId, n1, gen)).resolves.toBe(true);
    expect(await snapshotDatabase(connA)).toEqual(afterDelete);

    // 4. 删除确认期间与保存并发交错 -> 严格二选一，不得出现误删新内容或复活
    const n2 = await serviceA.saveWordNote(wordId, { text: '交错基线 N2', examples: ['E2'] }, gen, null);
    const [saveRes, delRes] = await Promise.allSettled([
      serviceA.saveWordNote(wordId, { text: '交错新写 N3', examples: ['E3'] }, gen, n2),
      serviceB.deleteWordNote(wordId, n2, gen),
    ]);

    expect(delRes.status).toBe('fulfilled');
    if (saveRes.status === 'fulfilled') {
      // Save won -> delete MUST have returned false and N3 must be preserved
      expect((delRes as PromiseFulfilledResult<boolean>).value).toBe(false);
      expect(await connA.wordNotes.get(wordId)).toEqual(saveRes.value);
    } else {
      // Delete won -> save MUST have rejected with NOTE_CHANGED and note must stay deleted
      expect(saveRes.reason).toBeInstanceOf(DictionaryError);
      expect((saveRes.reason as DictionaryError).code).toBe('NOTE_CHANGED');
      expect((delRes as PromiseFulfilledResult<boolean>).value).toBe(true);
      expect(await connA.wordNotes.get(wordId)).toBeUndefined();
    }
  });

  it('CE-8：完整恢复后（同内容、不同内容、不存在），旧代次操作全部优先返回 generation-changed 且零写入', async () => {
    const g0 = await readDataGeneration(connA);
    const backupService = createBackupService(connB);

    // 准备三份备份：空笔记、同内容 N0、不同内容 N_diff
    const emptyBackup = await backupService.exportBackup();
    const n0 = await serviceA.saveWordNote(wordId, { text: '原笔记 N0', examples: ['E0'] }, g0, null);
    const sameBackup = await backupService.exportBackup();
    await serviceB.saveWordNote(wordId, { text: '不同笔记 N_diff', examples: ['Ediff'] }, g0, n0);
    const diffBackup = await backupService.exportBackup();
    // 恢复至 N0 作为旧页面 A 的起点（保留旧代次 g0 测试）
    await serviceB.saveWordNote(wordId, { text: '原笔记 N0', examples: ['E0'] }, g0);

    async function runFullRestore(backupText: string) {
      const validated = await backupService.validateBackup(backupText);
      const prep = await backupService.prepareRestore(validated);
      const result = await backupService.restoreBackup(prep, true);
      expect(result.status).toBe('restored');
    }

    // 场景 1：恢复后内容与时间戳与 N0 完全相同 -> 仍必须因旧代次 g0 拒绝
    await runFullRestore(sameBackup.text);
    const snapSame = await snapshotDatabase(connB);
    expect(snapSame.generation).toBeGreaterThan(g0);
    await expect(
      serviceA.saveWordNote(wordId, { text: '越代次同内容写入', examples: [] }, g0, n0),
    ).rejects.toMatchObject({ name: 'DataGenerationError', code: 'generation-changed' });
    expect(await snapshotDatabase(connA)).toEqual(snapSame);

    // 场景 2：恢复后内容与 N0 不同 -> 代次失效优先于 NOTE_CHANGED
    await runFullRestore(diffBackup.text);
    const snapDiff = await snapshotDatabase(connB);
    await expect(
      serviceA.saveWordNote(wordId, { text: '越代次异内容写入', examples: [] }, g0, n0),
    ).rejects.toMatchObject({ name: 'DataGenerationError', code: 'generation-changed' });
    expect(await snapshotDatabase(connA)).toEqual(snapDiff);

    // 场景 3：恢复后笔记不存在 -> 无论 expected=n0 还是 expected=null 均优先因旧代次拒绝
    await runFullRestore(emptyBackup.text);
    const snapEmpty = await snapshotDatabase(connB);
    await expect(
      serviceA.saveWordNote(wordId, { text: '越代次空库写入1', examples: [] }, g0, n0),
    ).rejects.toMatchObject({ name: 'DataGenerationError', code: 'generation-changed' });
    await expect(
      serviceA.saveWordNote(wordId, { text: '越代次空库写入2', examples: [] }, g0, null),
    ).rejects.toMatchObject({ name: 'DataGenerationError', code: 'generation-changed' });
    expect(await snapshotDatabase(connA)).toEqual(snapEmpty);
  });

  it('CE-9：不同 WordId 并发新建与修改互不干扰，不得错误发生跨单词冲突', async () => {
    const gen = await readDataGeneration(connA);
    const before = await snapshotDatabase(connA);

    const [noteA, noteB] = await Promise.all([
      serviceA.saveWordNote(wordId, { text: '单词 A 笔记', examples: ['ExA'] }, gen, null),
      serviceB.saveWordNote(otherWordId, { text: '单词 B 笔记', examples: ['ExB'] }, gen, null),
    ]);
    expect(noteA.wordId).toBe(wordId);
    expect(noteB.wordId).toBe(otherWordId);

    vi.setSystemTime(new Date('2026-12-23T08:05:00.000Z'));
    const [updatedA, updatedB] = await Promise.all([
      serviceA.saveWordNote(wordId, { text: '单词 A 更新', examples: ['ExA2'] }, gen, noteA),
      serviceB.saveWordNote(otherWordId, { text: '单词 B 更新', examples: ['ExB2'] }, gen, noteB),
    ]);

    expect(await connA.wordNotes.get(wordId)).toEqual(updatedA);
    expect(await connB.wordNotes.get(otherWordId)).toEqual(updatedB);

    const after = await snapshotDatabase(connA);
    expectOnlyWordNotesChanged(before, after);
    expect(after.tables.wordNotes).toHaveLength(2);
  });

  it('CE-10：写事务内读取失败、写入失败与事务中止均回滚，不得产生部分成功或空笔记覆盖', async () => {
    const gen = await readDataGeneration(connA);
    const original = await serviceA.saveWordNote(
      wordId,
      { text: '稳定原笔记', examples: ['Stable example'] },
      gen,
      null,
    );
    const baseline = await snapshotDatabase(connA);

    // 1. 事务内 wordNotes.get 失败
    const getSpy = vi.spyOn(connA.wordNotes, 'get').mockRejectedValueOnce(new Error('IDB get failed'));
    await expect(
      serviceA.saveWordNote(wordId, { text: '读取失败不应写入', examples: [] }, gen, original),
    ).rejects.toThrow('IDB get failed');
    getSpy.mockRestore();
    expect(await snapshotDatabase(connA)).toEqual(baseline);

    // 2. 事务内 wordNotes.put 失败
    const putSpy = vi.spyOn(connA.wordNotes, 'put').mockRejectedValueOnce(new Error('IDB put failed'));
    await expect(
      serviceA.saveWordNote(wordId, { text: '写入失败不应落地', examples: [] }, gen, original),
    ).rejects.toThrow('IDB put failed');
    putSpy.mockRestore();
    expect(await snapshotDatabase(connA)).toEqual(baseline);

    // 3. 事务在 put 后中止（模拟 QuotaExceededError / AbortError 回滚）
    const origPut = connA.wordNotes.put.bind(connA.wordNotes);
    const abortSpy = vi.spyOn(connA.wordNotes, 'put').mockImplementationOnce((item, key) =>
      origPut(item, key).then(() => {
        throw new DOMException('Transaction aborted', 'AbortError');
      }),
    );
    await expect(
      serviceA.saveWordNote(wordId, { text: '事务中止应完整回滚', examples: [] }, gen, original),
    ).rejects.toThrow('Transaction aborted');
    abortSpy.mockRestore();

    expect(await connA.wordNotes.get(wordId)).toEqual(original);
    expect(await snapshotDatabase(connA)).toEqual(baseline);
  });

  it('兼容契约验证：省略 expected 沿用既有写入语义，输入 trim/空例句过滤与空笔记校验保持不变', async () => {
    const gen = await readDataGeneration(connA);
    // 空白输入仍拒绝 INVALID_INPUT
    await expect(
      serviceA.saveWordNote(wordId, { text: '  ', examples: [' ', '\n'] }, gen, null),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    const created = await serviceA.saveWordNote(
      wordId,
      { text: '  带空格正文  ', examples: ['  ', ' 第一句 ', '', ' 第二句 '] },
      gen,
      null,
    );
    expect(created.text).toBe('带空格正文');
    expect(created.examples).toEqual(['第一句', '第二句']);

    // 省略第 4 参数 expected 时兼容既有覆盖写入
    const compatUpdated = await serviceB.saveWordNote(
      wordId,
      { text: '兼容覆写', examples: [] },
      gen,
    );
    expect(compatUpdated.text).toBe('兼容覆写');
    expect(await connA.wordNotes.get(wordId)).toEqual(compatUpdated);
  });
});
