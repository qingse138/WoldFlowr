import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { userTableNames, WordFlowDatabase, type UserTableName } from '../db/database';
import { activateDictionaryVersion, commitDictionaryShard, stageDictionaryVersion } from '../db/dictionary-import';
import { createWordId, normalizeWordForMatch } from '../lib/word-identity';
import type { DictionaryEntry, SpellingReview, WordId } from '../types';
import type { SpellingSession } from '../types/spelling';
import { createConsolidationService } from './consolidation-sessions';
import { DataGenerationError, readDataGeneration } from './data-generation';
import { createLocalDictionaryStatsService } from './dictionary-local-stats';
import { createDictionaryService } from './dictionary';
import { createRecallSessionService } from './recall-sessions';
import { createSpellingSessionService } from './spelling-sessions';
import { createWordbookService } from './wordbooks';

const openDatabases: WordFlowDatabase[] = [];

function createTestDb(label: string) {
  const database = new WordFlowDatabase(`wf-readonly-${label}-${crypto.randomUUID()}`);
  openDatabases.push(database);
  return database;
}

function makeDictEntry(word: string, translation: string, phonetic = 'test'): DictionaryEntry {
  return {
    id: createWordId(word),
    word,
    normalizedWord: normalizeWordForMatch(word),
    phonetic,
    translation,
    definition: `def of ${word}`,
    partOfSpeech: 'n.',
    inflections: [],
    tags: [],
    collins: 0,
    oxford: false,
  };
}

async function seedDictionary(database: WordFlowDatabase, version: string, entries: DictionaryEntry[], activate = true) {
  await database.dictionary.bulkPut(entries.map((entry) => ({ ...entry, version })));
  if (activate) {
    await database.dictionaryImports.put({ id: 'builtin', activeVersion: version, pending: null });
  }
}

async function snapshotTables(database: WordFlowDatabase) {
  const tables = {} as Record<UserTableName, unknown[]>;
  for (const name of userTableNames) {
    tables[name] = await database[name].toArray();
  }
  return tables;
}

async function snapshotUserStorage(database: WordFlowDatabase) {
  const tables = await snapshotTables(database);
  const generation = await readDataGeneration(database);
  return { tables, generation };
}

async function snapshotDictionaryStorage(database: WordFlowDatabase) {
  const [imports, count] = await Promise.all([
    database.dictionaryImports.toArray(),
    database.dictionary.count(),
  ]);
  return { imports, count };
}

afterEach(async () => {
  while (openDatabases.length) {
    const database = openDatabases.pop()!;
    database.close();
    await database.delete();
  }
});

describe('阶段五第八批 B：五项核心只读服务契约、代次安全与性能验证', () => {
  it('CE-1 / CE-2 / CE-3 / CE-4：拼写轮次只读回顾严格基于 spellingReviews，跳过项不误计，错词不受后续轮次篡改且不暴露错误输入', async () => {
    let currentTime = new Date(2026, 11, 23, 10, 0, 0);
    const clock = () => currentTime;
    const database = createTestDb('spelling-review');
    const wordbooks = createWordbookService(database);
    const spelling = createSpellingSessionService(database, clock);

    await seedDictionary(database, 'v1', [
      makeDictEntry('apple', 'n. 苹果', 'ˈæpl'),
      makeDictEntry('banana', 'n. 香蕉', 'bəˈnɑːnə'),
      makeDictEntry('cherry', 'n. 樱桃', 'ˈtʃeri'),
      makeDictEntry('date', 'n. 枣', 'deɪt'),
      makeDictEntry('elderberry', 'n. 接骨木莓', 'ˈeldəberi'),
    ]);

    const wApple = createWordId('apple');
    const wBanana = createWordId('banana');
    const wCherry = createWordId('cherry');
    const wDate = createWordId('date');
    const wElder = createWordId('elderberry');

    const book = await wordbooks.createWordbook('核心词本', 0);
    await wordbooks.addWordbookWords(book.id, [wApple, wBanana, wCherry, wDate, wElder], 0);

    const reqId1 = crypto.randomUUID();
    const view1 = await spelling.startSpellingSession(
      {
        prompt: 'translation',
        selection: 'manual',
        wordIds: [wApple, wBanana, wCherry, wDate, wElder],
        requestId: reqId1,
        wordbookId: book.id,
        studyDate: '2026-12-23',
      },
      0,
    );
    expect(view1?.state).toBe('ready');
    const sessionId1 = view1!.session.id;

    // 1. apple: 显式提交空答案 -> Again（纳入错词）
    await spelling.submitSpellingAnswer(
      { sessionId: sessionId1, operationId: view1!.current!.operationId, answer: '   ', activeDurationMs: 1200 },
      0,
    );

    // 2. 在答题前将 banana 从词本移出 -> 队列将跳过 banana（CE-1：跳过项绝不计入已答）
    await wordbooks.removeWordbookWords(book.id, [wBanana], 0);
    const afterRemove = await spelling.getSpellingSession(sessionId1);
    expect(afterRemove.state).toBe('ready');
    expect(afterRemove.current?.wordId).toBe(wCherry);

    // 3. cherry: 使用提示后拼对 -> Hard（不纳入错词）
    await spelling.getSpellingHint({ sessionId: sessionId1, operationId: afterRemove.current!.operationId }, 'first-letter', 0);
    await spelling.submitSpellingAnswer(
      { sessionId: sessionId1, operationId: afterRemove.current!.operationId, answer: 'cherry', activeDurationMs: 2000 },
      0,
    );

    // 4. date: 拼错 -> Again（纳入错词）
    const viewDate = await spelling.getSpellingSession(sessionId1);
    await spelling.submitSpellingAnswer(
      { sessionId: sessionId1, operationId: viewDate.current!.operationId, answer: 'datt', activeDurationMs: 1500 },
      0,
    );

    // 5. elderberry: 无提示拼对 -> Good（不纳入错词）
    const viewElder = await spelling.getSpellingSession(sessionId1);
    await spelling.submitSpellingAnswer(
      { sessionId: sessionId1, operationId: viewElder.current!.operationId, answer: 'elderberry', activeDurationMs: 1000 },
      0,
    );

    // CE-2：开启第二轮把 apple 和 date 全部无提示拼对，使 spellingCards 最新状态变为 correct
    currentTime = new Date(2026, 11, 23, 11, 0, 0);
    const view2 = await spelling.startSpellingSession(
      {
        prompt: 'translation',
        selection: 'manual',
        wordIds: [wApple, wDate],
        requestId: crypto.randomUUID(),
        wordbookId: book.id,
        studyDate: '2026-12-23',
      },
      0,
    );
    await spelling.submitSpellingAnswer(
      { sessionId: view2!.session.id, operationId: view2!.current!.operationId, answer: 'apple', activeDurationMs: 900 },
      0,
    );
    const view2Next = await spelling.getSpellingSession(view2!.session.id);
    await spelling.submitSpellingAnswer(
      { sessionId: view2!.session.id, operationId: view2Next.current!.operationId, answer: 'date', activeDurationMs: 900 },
      0,
    );

    // 核实当前 spellingCards 均已变为 correct
    expect((await database.spellingCards.get(wApple))?.status).toBe('correct');
    expect((await database.spellingCards.get(wDate))?.status).toBe('correct');

    // 再把 date 移出词本，验证可重练状态与历史保留
    await wordbooks.removeWordbookWords(book.id, [wDate], 0);

    const beforeRead = await snapshotUserStorage(database);
    const review = await spelling.getSpellingRoundReview(sessionId1, 0);
    const afterRead = await snapshotUserStorage(database);
    expect(afterRead).toEqual(beforeRead);

    // CE-1：队列 5 项，跳过 banana，仅 4 条真实评分
    expect(review.totalReviewCount).toBe(4);
    expect(review.uniqueAnsweredCount).toBe(4);
    expect(review.answered.map((item) => item.wordId)).toEqual([wApple, wCherry, wDate, wElder]);
    expect(review.answered.map(item => item.rating)).toEqual(['Again', 'Hard', 'Again', 'Good']);
    expect(review.answered.some((item) => item.wordId === wBanana)).toBe(false);
    // 确认返回对象中不暴露用户错误拼写答案字段
    for (const item of review.answered) {
      expect('answer' in item).toBe(false);
    }

    // CE-2 & CE-3：仅 Again（apple 空答案、date 拼错）进入 mistakes，Hard(cherry) 和 Good(elderberry) 不纳入
    expect(review.totalMistakeReviewCount).toBe(2);
    expect(review.uniqueMistakeWordCount).toBe(2);
    expect(review.mistakes.map((m) => m.wordId)).toEqual([wApple, wDate]);
    expect(review.mistakes[0]).toMatchObject({
      wordId: wApple,
      word: 'apple',
      phonetic: 'ˈæpl',
      translation: 'n. 苹果',
      resolved: true,
      againCount: 1,
      inWordbook: true,
      canPracticeWithTranslation: true,
      canPracticeWithDictation: true,
    });
    expect(review.mistakes[1]).toMatchObject({
      wordId: wDate,
      word: 'date',
      inWordbook: false,
      canPracticeWithTranslation: false,
      canPracticeWithDictation: false,
    });

    // 同轮次同一词多次 Again + 后续答对，以及词典缺失不猜测拼写
    const extraReviews: SpellingReview[] = [
      {
        id: 'extra-again-2',
        wordId: wApple,
        sessionId: sessionId1,
        studyDate: '2026-12-23',
        reviewedAt: +currentTime + 10,
        rating: 'Again',
      },
      {
        id: 'extra-good-3',
        wordId: wApple,
        sessionId: sessionId1,
        studyDate: '2026-12-23',
        reviewedAt: +currentTime + 20,
        rating: 'Good',
      },
    ];
    await database.spellingReviews.bulkAdd(extraReviews);
    // 清空词典模拟无法解析词条
    await database.dictionaryImports.put({ id: 'builtin', activeVersion: null, pending: null });

    const review2 = await spelling.getSpellingRoundReview(sessionId1, 0);
    expect(review2.totalReviewCount).toBe(6);
    expect(review2.uniqueAnsweredCount).toBe(4);
    expect(review2.totalMistakeReviewCount).toBe(3); // apple x2 + date x1
    expect(review2.uniqueMistakeWordCount).toBe(2);
    const appleMistake = review2.mistakes.find((m) => m.wordId === wApple)!;
    expect(appleMistake.againCount).toBe(2);
    expect(appleMistake.latestRating).toBe('Good');
    expect(appleMistake.resolved).toBe(false);
    expect(appleMistake.word).toBeNull(); // 绝不从 WordId 猜测拼写
    expect(appleMistake.canPracticeWithTranslation).toBe(false);
    expect(appleMistake.canPracticeWithDictation).toBe(false);
  });

  it('CE-6：今日巩固只读回顾准确保留同一词多次合法评分，不修改任何背诵/拼写/巩固表', async () => {
    const clock = () => new Date(2026, 11, 23, 10, 30, 0);
    const database = createTestDb('consolidation-review');
    const wordbooks = createWordbookService(database);
    const recall = createRecallSessionService(database, clock);
    const consolidation = createConsolidationService(database, clock);

    await seedDictionary(database, 'v1', [
      makeDictEntry('alpha', 'n. 阿尔法'),
      makeDictEntry('beta', 'n. 贝塔'),
    ]);
    const wAlpha = createWordId('alpha');
    const wBeta = createWordId('beta');

    const book = await wordbooks.createWordbook('巩固本', 0);
    await wordbooks.addWordbookWords(book.id, [wAlpha, wBeta], 0);

    // 先完成背诵评分使两词成为今日巩固候选
    const recallView1 = await recall.startRecallSession(book.id, undefined, 0);
    await recall.rateRecall({ sessionId: recallView1!.session.id, operationId: recallView1!.current!.operationId, rating: 'Good' }, 0);
    const recallView2 = await recall.getRecallSession(recallView1!.session.id, 0);
    await recall.rateRecall({ sessionId: recallView2.session.id, operationId: recallView2.current!.operationId, rating: 'Good' }, 0);

    const cStart = await consolidation.startConsolidationSession(
      { wordbookId: book.id, studyDate: '2026-12-23', selection: 'all', order: 'wordbook' },
      0,
      crypto.randomUUID(),
    );
    expect(cStart?.state).toBe('ready');
    const cId = cStart!.session.id;

    // alpha: Again -> 进重复队列
    await consolidation.rateConsolidation(
      { sessionId: cId, operationId: cStart!.current!.operationId, rating: 'Again', activeDurationMs: 1000 },
      0,
    );
    // beta: Good -> 退出待办
    const c2 = await consolidation.getConsolidationSession(cId);
    await consolidation.rateConsolidation(
      { sessionId: cId, operationId: c2.current!.operationId, rating: 'Good', activeDurationMs: 1000 },
      0,
    );
    // 独剩 alpha，继续并评 Hard（重复中 Hard 继续排队）
    const c3 = await consolidation.getConsolidationSession(cId);
    expect(c3.state).toBe('ready');
    await consolidation.rateConsolidation(
      { sessionId: cId, operationId: c3.current!.operationId, rating: 'Hard', activeDurationMs: 1000 },
      0,
    );
    // 再次 awaiting-continuation -> 显式继续 -> 评 Good 完成
    const c4 = await consolidation.getConsolidationSession(cId);
    expect(c4.state).toBe('awaiting-continuation');

    const beforeMid = await snapshotUserStorage(database);
    const midReview = await consolidation.getConsolidationRoundReview(cId, 0);
    expect(await snapshotUserStorage(database)).toEqual(beforeMid);

    // alpha 已评 2 次（Again, Hard）且仍在待办/重复中；beta 已评 1 次（Good）已退出待办
    expect(midReview.scoredCount).toBe(3);
    expect(midReview.uniqueWordCount).toBe(2);
    const alphaMid = midReview.words.find((w) => w.wordId === wAlpha)!;
    expect(alphaMid.ratingCount).toBe(2);
    expect(alphaMid.latestRating).toBe('Hard');
    expect(alphaMid.inPending).toBe(true);
    expect(alphaMid.isRepeating).toBe(true);

    // 继续并评 Good 完成整轮，此时 alpha 累计 3 次评分
    if (c4.state !== 'awaiting-continuation') throw new Error('expected awaiting-continuation');
    const c5 = await consolidation.resumeConsolidationSession(cId, 0, c4.continuationOperationId);
    await consolidation.rateConsolidation(
      { sessionId: cId, operationId: c5.current!.operationId, rating: 'Good', activeDurationMs: 1000 },
      0,
    );

    const beforeEnd = await snapshotUserStorage(database);
    const endReview = await consolidation.getConsolidationRoundReview(cId, 0);
    expect(await snapshotUserStorage(database)).toEqual(beforeEnd);

    expect(endReview.scoredCount).toBe(4);
    expect(endReview.uniqueWordCount).toBe(2);
    const alphaEnd = endReview.words.find((w) => w.wordId === wAlpha)!;
    expect(alphaEnd.ratingCount).toBe(3);
    expect(alphaEnd.ratings).toEqual(['Again', 'Hard', 'Good']);
    expect(alphaEnd.latestRating).toBe('Good');
    expect(alphaEnd.inPending).toBe(false);
    expect(alphaEnd.isRepeating).toBe(false);
  });

  it('CE-8 / CE-9 / CE-15：按 WordId 查询所属词本支持多词本、无学习卡、自定义词、大小写严格不串词与代次校验', async () => {
    const database = createTestDb('wordbook-memberships');
    const wordbooks = createWordbookService(database);
    const dictionary = createDictionaryService(database);

    await seedDictionary(database, 'v1', [
      makeDictEntry('apple', 'n. 苹果'),
      makeDictEntry('Apple', 'n. 苹果公司'),
    ]);
    await dictionary.saveCustomWord({ word: 'CustomTerm', translation: '自定义词' }, null, 0);

    const wLower = createWordId('apple');
    const wUpper = createWordId('Apple');
    const wCustom = createWordId('CustomTerm');
    const wNone = createWordId('orphan');

    const bookA = await wordbooks.createWordbook('词本 A', 0);
    const bookB = await wordbooks.createWordbook('词本 B', 0);
    const bookC = await wordbooks.createWordbook('词本 C', 0);
    await wordbooks.setActiveWordbook(bookB.id, 0);

    // 均无任何背诵卡或拼写卡
    await wordbooks.addWordbookWords(bookA.id, [wLower, wCustom], 0);
    await wordbooks.addWordbookWords(bookB.id, [wLower], 0);
    await wordbooks.addWordbookWords(bookC.id, [wUpper], 0);

    const before = await snapshotUserStorage(database);
    const lowerRes = await wordbooks.listWordbooksForWord(wLower, 0);
    const upperRes = await wordbooks.listWordbooksForWord(wUpper, 0);
    const customRes = await wordbooks.listWordbooksForWord(wCustom, 0);
    const noneRes = await wordbooks.listWordbooksForWord(wNone, 0);
    expect(await snapshotUserStorage(database)).toEqual(before);

    // 当前学习本 bookB 排在前面，其次 bookA；不包含仅含大写 Apple 的 bookC
    expect(lowerRes.wordbooks.map((b) => ({ id: b.wordbookId, isActive: b.isActive }))).toEqual([
      { id: bookB.id, isActive: true },
      { id: bookA.id, isActive: false },
    ]);
    // 大写 Apple 只在 bookC，绝不与小写 apple 串词
    expect(upperRes.wordbooks.map((b) => b.wordbookId)).toEqual([bookC.id]);
    expect(customRes.wordbooks.map((b) => b.wordbookId)).toEqual([bookA.id]);
    expect(noneRes.wordbooks).toEqual([]);

    // CE-15：代次不匹配抛出 generation-changed
    await expect(wordbooks.listWordbooksForWord(wLower, 1)).rejects.toThrow(DataGenerationError);
    // 代次不可读抛出 generation-unavailable
    await database.runtimeState.delete('generation');
    await expect(wordbooks.listWordbooksForWord(wLower, 0)).rejects.toMatchObject({
      code: 'generation-unavailable',
    });
  });

  it('CE-13 / CE-14：离线词典本地真实词条数多版本隔离、导入中、失败残留、真实零条、未激活与零写入', async () => {
    const database = createTestDb('dict-local-stats');
    const statsService = createLocalDictionaryStatsService(database);

    // 1. 未激活 -> unavailable
    expect(await statsService.getLocalDictionaryStats()).toEqual({
      status: 'unavailable',
      activeVersion: null,
      entryCount: null,
    });

    // 2. 已激活 v1 但真实 0 条 -> available, entryCount: 0
    await database.dictionaryImports.put({ id: 'builtin', activeVersion: 'v1', pending: null });
    expect(await statsService.getLocalDictionaryStats()).toEqual({
      status: 'available',
      activeVersion: 'v1',
      entryCount: 0,
    });

    // A committed first shard survives a rejected second shard and failed activation.
    await stageDictionaryVersion(database, await database.dictionaryImports.get('builtin'), 'failed', [
      { id: 'first', entryCount: 1 }, { id: 'second', entryCount: 1 },
    ]);
    await commitDictionaryShard(database, 'failed', 'first', [makeDictEntry('partial', '残留')]);
    await expect(commitDictionaryShard(database, 'failed', 'second', [])).rejects.toThrow(/entry count/);
    await expect(activateDictionaryVersion(database, 'failed')).rejects.toThrow(/incomplete/);
    expect(await database.dictionary.count()).toBe(1);
    expect(await statsService.getLocalDictionaryStats()).toEqual({
      status: 'available', activeVersion: 'v1', entryCount: 0,
    });

    // 3. v1 有 3 条，同时 v2（正在导入中 pending）有 2 条，旧版 v0 残留 4 条 -> 仅计 v1 的 3 条
    await seedDictionary(database, 'v0', [
      makeDictEntry('old1', '旧1'),
      makeDictEntry('old2', '旧2'),
      makeDictEntry('old3', '旧3'),
      makeDictEntry('old4', '旧4'),
    ], false);
    await seedDictionary(database, 'v1', [
      makeDictEntry('a1', '甲1'),
      makeDictEntry('a2', '甲2'),
      makeDictEntry('a3', '甲3'),
    ], false);
    await seedDictionary(database, 'v2', [
      makeDictEntry('b1', '乙1'),
      makeDictEntry('b2', '乙2'),
    ], false);
    await database.dictionaryImports.put({
      id: 'builtin',
      activeVersion: 'v1',
      pending: { version: 'v2', shards: [{ id: 's1', entryCount: 2 }, { id: 's2', entryCount: 5 }], completedShardIds: ['s1'] },
    });

    const beforeDict = await snapshotDictionaryStorage(database);
    const beforeUser = await snapshotUserStorage(database);
    const statsV1 = await statsService.getLocalDictionaryStats();
    expect(statsV1).toEqual({ status: 'available', activeVersion: 'v1', entryCount: 3 });
    expect(await snapshotDictionaryStorage(database)).toEqual(beforeDict);
    expect(await snapshotUserStorage(database)).toEqual(beforeUser);

    // 4. 新版本 v2 激活后自动返回 v2 的真实条数
    await database.dictionaryImports.put({ id: 'builtin', activeVersion: 'v2', pending: null });
    expect(await statsService.getLocalDictionaryStats()).toEqual({
      status: 'available',
      activeVersion: 'v2',
      entryCount: 2,
    });
  });

  it('性能与只读安全验证：38,243 条词典多版本并存计数、2,000 条无关历史评分隔离及多词本共享成员查询', async () => {
    const database = createTestDb('perf');
    const wordbooks = createWordbookService(database);
    const spelling = createSpellingSessionService(database);
    const consolidation = createConsolidationService(database);
    const statsService = createLocalDictionaryStatsService(database);

    // 1. 写入 38,243 条激活版本 v-active + 2,000 条旧版本 v-stale
    const activeTotal = 38_243;
    const batchSize = 2_500;
    for (let start = 0; start < activeTotal; start += batchSize) {
      const end = Math.min(activeTotal, start + batchSize);
      const rows = [];
      for (let i = start; i < end; i++) {
        const w = `word${i}`;
        rows.push({ ...makeDictEntry(w, `释义 ${i}`), version: 'v-active' });
      }
      await database.dictionary.bulkPut(rows);
    }
    const staleRows = [];
    for (let i = 0; i < 2_000; i++) {
      staleRows.push({ ...makeDictEntry(`stale${i}`, `旧 ${i}`), version: 'v-stale' });
    }
    await database.dictionary.bulkPut(staleRows);
    await database.dictionaryImports.put({ id: 'builtin', activeVersion: 'v-active', pending: null });

    // 2. 创建 5 个词本，每个 200 词，共享 word0
    const books = [];
    const sharedWord = createWordId('word0');
    for (let b = 0; b < 5; b++) {
      const book = await wordbooks.createWordbook(`词本 ${b + 1}`, 0);
      books.push(book);
      const ids: WordId[] = [sharedWord];
      for (let i = 1; i < 200; i++) {
        ids.push(createWordId(`word${b * 200 + i}`));
      }
      await wordbooks.addWordbookWords(book.id, ids, 0);
    }

    // 3. 写入 2,000 条无关轮次拼写评分 + 目标轮次 10 条评分
    const unrelatedSpelling: SpellingReview[] = [];
    for (let i = 0; i < 2_000; i++) {
      unrelatedSpelling.push({
        id: `other-sp-${i}`,
        wordId: createWordId(`word${i % 100}`),
        sessionId: `spelling:other-${i % 20}`,
        studyDate: '2026-12-20',
        reviewedAt: 1_700_000_000_000 + i,
        rating: 'Again',
      });
    }
    await database.spellingReviews.bulkAdd(unrelatedSpelling);
    const targetSpId = 'spelling:target-session';
    const targetSpSession: SpellingSession = {
      id: targetSpId,
      studyDate: '2026-12-23',
      wordbookId: books[0].id,
      scope: 'wordbook',
      mode: 'spelling',
      spellingMode: 'translation',
      queue: [sharedWord, createWordId('word1')],
      position: 2,
      status: 'completed',
      startedAt: 1_700_000_100_000,
      updatedAt: 1_700_000_105_000,
      completedAt: 1_700_000_105_000,
      activeDurationMs: 5000,
      spelling: { request: { prompt: 'translation', selection: 'manual', limit: null, wordIds: [sharedWord, createWordId('word1')] }, hintsUsed: [] },
    };
    await database.learningSessions.add(targetSpSession);
    await database.spellingReviews.bulkAdd([
      {
        id: `${targetSpId}:0`,
        wordId: sharedWord,
        sessionId: targetSpId,
        studyDate: '2026-12-23',
        reviewedAt: 1_700_000_101_000,
        rating: 'Again',
        submission: { position: 0, answer: 'w0', hintsUsed: [], source: 'selected', activeDurationMs: 2500 },
      },
      {
        id: `${targetSpId}:1`,
        wordId: createWordId('word1'),
        sessionId: targetSpId,
        studyDate: '2026-12-23',
        reviewedAt: 1_700_000_104_000,
        rating: 'Good',
        submission: { position: 1, answer: 'word1', hintsUsed: [], source: 'selected', activeDurationMs: 2500 },
      },
    ]);

    // 4. 写入 2,000 条无关巩固评分 + 目标巩固轮次 3 条评分
    const unrelatedCons = [];
    for (let i = 0; i < 2_000; i++) {
      unrelatedCons.push({
        id: `other-con-${i}`,
        wordId: createWordId(`word${i % 100}`),
        sessionId: `consolidation:other-${i % 20}`,
        position: i % 100,
        rating: 'Good' as const,
        studyDate: '2026-12-20',
        ratedAt: 1_700_000_000_000 + i,
        activeDurationMs: 1000,
      });
    }
    await database.consolidationRatings.bulkAdd(unrelatedCons);
    const targetConId = 'consolidation:target-session';
    await database.consolidationSessions.add({
      id: targetConId,
      wordbookId: books[0].id,
      studyDate: '2026-12-23',
      selection: 'all',
      order: 'wordbook',
      snapshot: [{ wordId: sharedWord, firstLearnedAt: 1_700_000_000_000, tasks: ['new'] }],
      pending: [],
      repeating: [],
      position: 2,
      lastWordId: sharedWord,
      continuedWordId: null,
      startedAt: 1_700_000_200_000,
      updatedAt: 1_700_000_205_000,
      completedAt: 1_700_000_205_000,
      activeDurationMs: 2000,
    });
    await database.consolidationRatings.bulkAdd([
      {
        id: `${targetConId}:0`,
        wordId: sharedWord,
        sessionId: targetConId,
        position: 0,
        rating: 'Again',
        studyDate: '2026-12-23',
        ratedAt: 1_700_000_201_000,
        activeDurationMs: 1000,
      },
      {
        id: `${targetConId}:1`,
        wordId: sharedWord,
        sessionId: targetConId,
        position: 1,
        rating: 'Good',
        studyDate: '2026-12-23',
        ratedAt: 1_700_000_204_000,
        activeDurationMs: 1000,
      },
    ]);

    const beforeUser = await snapshotUserStorage(database);
    const beforeDict = await snapshotDictionaryStorage(database);

    const t0 = performance.now();
    const dictStats = await statsService.getLocalDictionaryStats();
    const tDict = performance.now() - t0;

    const t1 = performance.now();
    const memberships = await wordbooks.listWordbooksForWord(sharedWord, 0);
    const tBooks = performance.now() - t1;

    const t2 = performance.now();
    const spReview = await spelling.getSpellingRoundReview(targetSpId, 0);
    const tSp = performance.now() - t2;

    const t3 = performance.now();
    const conReview = await consolidation.getConsolidationRoundReview(targetConId, 0);
    const tCon = performance.now() - t3;

    expect(dictStats).toEqual({ status: 'available', activeVersion: 'v-active', entryCount: 38_243 });
    expect(memberships.wordbooks).toHaveLength(5);
    expect(spReview.totalReviewCount).toBe(2);
    expect(spReview.uniqueMistakeWordCount).toBe(1);
    expect(conReview.scoredCount).toBe(2);
    expect(conReview.uniqueWordCount).toBe(1);

    // 13 表、持久代次、dictionary 与 dictionaryImports 严格零变化
    expect(await snapshotUserStorage(database)).toEqual(beforeUser);
    expect(await snapshotDictionaryStorage(database)).toEqual(beforeDict);

    // CE-15: keep the same real session IDs while the generation changes or disappears.
    for (const code of ['generation-changed', 'generation-unavailable']) {
      if (code === 'generation-changed') await database.runtimeState.put({ id: 'generation', value: 1 });
      else await database.runtimeState.delete('generation');
      const state = await database.runtimeState.toArray();
      await expect(spelling.getSpellingRoundReview(targetSpId, 0)).rejects.toMatchObject({ code });
      await expect(consolidation.getConsolidationRoundReview(targetConId, 0)).rejects.toMatchObject({ code });
      await expect(wordbooks.listWordbooksForWord(sharedWord, 0)).rejects.toMatchObject({ code });
      expect(await snapshotTables(database)).toEqual(beforeUser.tables);
      expect(await database.runtimeState.toArray()).toEqual(state);
    }

    console.info(
      `[8B ReadOnly Perf] dict-38243+2000: ${tDict.toFixed(1)}ms | wordbooks-5x200: ${tBooks.toFixed(1)}ms | spelling-review(+2k noise): ${tSp.toFixed(1)}ms | consolidation-review(+2k noise): ${tCon.toFixed(1)}ms`,
    );
  }, 30_000);
});
