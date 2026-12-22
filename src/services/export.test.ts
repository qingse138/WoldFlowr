import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { userStore, userTableNames, WordFlowDatabase, type UserTableName } from '../db/database';
import { activateDictionaryVersion, commitDictionaryShard, stageDictionaryVersion } from '../db/dictionary-import';
import { parseCsv } from '../lib/csv';
import { createFsrsAdapter } from '../lib/fsrs';
import { createWordId, normalizeWordForMatch } from '../lib/word-identity';
import type { DictionaryEntry, LearningSession, WordId } from '../types';
import type { ConsolidationSession } from '../types/consolidation';
import type { LearningRecordsJsonDocument } from '../types/export';
import { BackupError, createBackupService } from './backup';
import { DataGenerationError, readDataGeneration } from './data-generation';
import { createDictionaryService } from './dictionary';
import {
  createExportService,
  DEFAULT_WORDBOOK_CSV_FIELDS,
  EXPORT_NON_BACKUP_NOTICE,
  ExportError,
  LEARNING_RECORDS_EXPORT_FORMAT,
  LEARNING_RECORDS_EXPORT_VERSION,
} from './export';
import { createSettingsService } from './settings';
import { parseWordImport } from './word-import';
import { createWordbookService } from './wordbooks';

const FIXED_TIME = new Date(2028, 1, 15, 14, 30, 0);
let currentTime = FIXED_TIME;
const clock = () => currentTime;

let db: WordFlowDatabase;
let exporter: ReturnType<typeof createExportService>;

async function snapshotUserTables(database: WordFlowDatabase) {
  const entries = await Promise.all(
    userTableNames.map(async (name: UserTableName) => [
      name,
      await database.table(userStore(name)).toArray(),
    ] as const),
  );
  return {
    generation: await readDataGeneration(database),
    tables: Object.fromEntries(entries),
  };
}

function makeDictEntry(word: string, overrides: Partial<DictionaryEntry> = {}): DictionaryEntry {
  return {
    id: createWordId(word),
    word,
    normalizedWord: normalizeWordForMatch(word),
    phonetic: 'test-phon',
    translation: `n. ${word} 的释义`,
    definition: `definition of ${word}`,
    partOfSpeech: 'n',
    inflections: [{ label: '复数', form: `${word}s` }],
    tags: ['ky'],
    collins: 3,
    oxford: true,
    ...overrides,
  };
}

async function seedDictionary(database: WordFlowDatabase, entries: DictionaryEntry[], version = 'dict-v1') {
  await stageDictionaryVersion(database, undefined, version, [{ id: 's0', entryCount: entries.length }]);
  await commitDictionaryShard(database, version, 's0', entries);
  await activateDictionaryVersion(database, version);
}

beforeEach(() => {
  currentTime = FIXED_TIME;
  db = new WordFlowDatabase(`export-test-${crypto.randomUUID()}`);
  exporter = createExportService(db, clock, '0.2.0');
});

afterEach(async () => {
  await db.delete();
});

describe('independent export service: wordbooks', () => {
  it('exports TXT in member position order preserving case, hyphens, spaces, Unicode, distinct case WordIds, and basic TXT import compatibility without changing active wordbook', async () => {
    const entries = [
      makeDictEntry('apple'),
      makeDictEntry('US'),
      makeDictEntry('us'),
      makeDictEntry('well-known'),
      makeDictEntry('ice cream'),
      makeDictEntry('café'),
    ];
    await seedDictionary(db, entries);

    const books = createWordbookService(db);
    const activeBook = await books.createWordbook('当前学习本');
    const targetBook = await books.createWordbook('非当前导出本');
    expect((await books.getActiveWordbook())?.id).toBe(activeBook.id);

    const orderedIds = entries.map((e) => e.id);
    await books.addWordbookWords(targetBook.id, orderedIds);

    const before = await snapshotUserTables(db);
    const preview = await exporter.previewWordbookExport({
      wordbookId: targetBook.id,
      format: 'txt',
      previewLimit: 4,
    });
    expect(preview.wordbookId).toBe(targetBook.id);
    expect(preview.wordbookName).toBe('非当前导出本');
    expect(preview.totalCount).toBe(6);
    expect(preview.exportableCount).toBe(6);
    expect(preview.unresolvedCount).toBe(0);
    expect(preview.previewLines).toEqual(['apple', 'US', 'us', 'well-known']);

    const exported = await exporter.exportWordbook({
      wordbookId: targetBook.id,
      format: 'txt',
    });

    expect(exported.mimeType).toBe('text/plain;charset=utf-8');
    expect(exported.filename.endsWith('.txt')).toBe(true);
    expect(exported.content.startsWith('\uFEFF')).toBe(false);
    expect(exported.content).toBe('apple\nUS\nus\nwell-known\nice cream\ncafé');
    expect(exported.exportedCount).toBe(6);
    expect(exported.partial).toBe(false);

    // Basic compatibility with existing TXT importer for standard single-token entries.
    const singleTokenBook = await books.createWordbook('纯单词兼容测试');
    await books.addWordbookWords(singleTokenBook.id, [
      createWordId('apple'),
      createWordId('well-known'),
      createWordId('café'),
    ]);
    const singleExport = await exporter.exportWordbook({ wordbookId: singleTokenBook.id, format: 'txt' });
    expect(parseWordImport({ format: 'txt', text: singleExport.content })).toEqual([
      'apple',
      'well-known',
      'café',
    ]);

    // Active wordbook remains unchanged & zero writes occurred during preview/export of targetBook.
    expect((await books.getActiveWordbook())?.id).toBe(activeBook.id);
    const afterTargetOnly = await snapshotUserTables(db);
    // Only singleTokenBook was intentionally created after `before`; check activeBook never changed.
    expect(before.tables.settings).toEqual(afterTargetOnly.tables.settings);
  });

  it('exports CSV with UTF-8 BOM, custom-over-builtin precedence, independent recall/spelling states, formula safety, and exact preview consistency', async () => {
    const appleEntry = makeDictEntry('apple', {
      phonetic: 'ˈæpl',
      translation: 'n. 苹果\nn. 苹果树',
      inflections: [
        { label: '复数', form: 'apples' },
      ],
    });
    const betaEntry = makeDictEntry('beta', {
      phonetic: 'ˈbiːtə',
      translation: 'n. 贝塔',
      inflections: [],
    });
    await seedDictionary(db, [appleEntry, betaEntry]);

    const books = createWordbookService(db);
    const dictService = createDictionaryService(db);
    const book = await books.createWordbook('CSV 导出词本');

    // Override apple's custom translation & phonetic (should take precedence over builtin).
    await dictService.saveCustomWord({
      word: 'apple',
      translation: '自定义苹果，"带引号", 含逗号',
      phonetic: 'custom-æpl',
      definition: '',
      partOfSpeech: 'n.',
    });
    // Add custom-only word starting with a spreadsheet formula trigger.
    const formulaWord = await dictService.saveCustomWord({
      word: '=SUM(A1:A2)',
      translation: '+恶意公式\n第二行\t带制表符',
      phonetic: ' -phon',
      definition: '',
      partOfSpeech: '',
    });
    await dictService.saveWordNote(appleEntry.id, {
      text: '=cmd|" /C calc"!A0\n多行笔记 🎯',
      examples: ['  @example, "quoted"  ', 'Second example'],
    });

    await books.addWordbookWords(book.id, [appleEntry.id, betaEntry.id, formulaWord.id]);

    // Seed recall card ONLY for apple, and spelling card ONLY for beta to verify strict independence.
    const adapter = await createFsrsAdapter();
    const recallDue = new Date(2028, 1, 20, 10, 0, 0);
    const spellingDue = new Date(2028, 1, 22, 18, 30, 0);
    const recallFsrs = {
      ...adapter.review(appleEntry.id, adapter.newCard(appleEntry.id, FIXED_TIME), 'Good', FIXED_TIME),
      state: 'review' as const,
      dueAt: +recallDue,
    };
    await db.recallCards.put({
      wordId: appleEntry.id,
      fsrs: recallFsrs,
      firstLearnedAt: +FIXED_TIME,
      learningCount: 1,
      reviewCount: 0,
    });
    const spellingFsrs = {
      ...adapter.review(betaEntry.id, adapter.newCard(betaEntry.id, FIXED_TIME), 'Good', FIXED_TIME),
      dueAt: +spellingDue,
    };
    await db.spellingCards.put({
      wordId: betaEntry.id,
      fsrs: spellingFsrs,
      status: 'mastered',
      consecutiveFirstTryWithoutHints: 3,
    });

    const before = await snapshotUserTables(db);

    // Default CSV fields only include word, phonetic, translation (no private notes/status).
    const defaultExport = await exporter.exportWordbook({
      wordbookId: book.id,
      format: 'csv',
    });
    expect(defaultExport.fields).toEqual([...DEFAULT_WORDBOOK_CSV_FIELDS]);
    expect(defaultExport.content.startsWith('\uFEFF')).toBe(true);
    const defaultRows = [...parseCsv(defaultExport.content)];
    expect(defaultRows[0]).toEqual(['单词', '音标', '中文释义']);
    expect(defaultRows[1]).toEqual(['apple', 'custom-æpl', '自定义苹果，"带引号", 含逗号']);
    expect(defaultRows[2]).toEqual(['beta', 'ˈbiːtə', 'n. 贝塔']);
    // Formula-starting fields are neutralized with leading single quote.
    // Note: saveCustomWord trims leading whitespace on phonetic, storing '-phon'.
    expect(defaultRows[3]).toEqual(["'=SUM(A1:A2)", "'-phon", "'+恶意公式\n第二行\t带制表符"]);

    // Full CSV with all 10 fields.
    const allFields = [
      'word',
      'phonetic',
      'translation',
      'inflections',
      'noteText',
      'noteExamples',
      'recallStatus',
      'spellingStatus',
      'recallNextReviewAt',
      'spellingNextReviewAt',
    ] as const;

    const preview = await exporter.previewWordbookExport({
      wordbookId: book.id,
      format: 'csv',
      fields: allFields,
      previewLimit: 5,
    });
    const fullExport = await exporter.exportWordbook({
      wordbookId: book.id,
      format: 'csv',
      fields: allFields,
    });
    const fullRows = [...parseCsv(fullExport.content)];

    expect(fullRows[0]).toEqual(preview.headers);
    expect(fullRows.slice(1)).toEqual(preview.previewRows.map((row) => [...row.cells]));

    // Apple: learned recall (review stage) + unpracticed spelling (independent!).
    expect(fullRows[1]).toEqual([
      'apple',
      'custom-æpl',
      '自定义苹果，"带引号", 含逗号',
      '复数: apples',
      '\'=cmd|" /C calc"!A0\n多行笔记 🎯',
      '\'@example, "quoted"\nSecond example',
      '复习阶段',
      '未拼写',
      '2028-02-20 10:00:00',
      '',
    ]);

    // Beta: unlearned recall + mastered spelling (independent!).
    expect(fullRows[2]).toEqual([
      'beta',
      'ˈbiːtə',
      'n. 贝塔',
      '',
      '',
      '',
      '未学习',
      '拼写熟练',
      '',
      '2028-02-22 18:30:00',
    ]);

    expect(await snapshotUserTables(db)).toEqual(before);
  });

  it('handles missing dictionary / unresolved historical WordIds explicitly without guessing spelling, plus empty & deleted wordbooks', async () => {
    const books = createWordbookService(db);
    const dictService = createDictionaryService(db);
    const book = await books.createWordbook('含缺失词本');
    const emptyBook = await books.createWordbook('空词本');
    const deletedBook = await books.createWordbook('待删词本');

    // Only one custom word exists; dictionary is unavailable; one historical member has no dict/custom row.
    const custom = await dictService.saveCustomWord({
      word: 'persistedCustom',
      translation: '自定义释义',
      phonetic: '',
      definition: '',
      partOfSpeech: '',
    });
    const missingId: WordId = createWordId('ghostBuiltinWord');
    await db.wordbookMembers.bulkAdd([
      { wordbookId: book.id, wordId: custom.id, position: 0 },
      { wordbookId: book.id, wordId: missingId, position: 1 },
    ]);
    await books.deleteWordbook(deletedBook.id);

    const before = await snapshotUserTables(db);

    const preview = await exporter.previewWordbookExport({
      wordbookId: book.id,
      format: 'txt',
    });
    expect(preview.dictionaryAvailable).toBe(false);
    expect(preview.totalCount).toBe(2);
    expect(preview.exportableCount).toBe(1);
    expect(preview.unresolvedCount).toBe(1);
    expect(preview.previewLines).toEqual(['persistedCustom']);

    // Default export refuses silently skipping unresolved members.
    await expect(
      exporter.exportWordbook({ wordbookId: book.id, format: 'txt' }),
    ).rejects.toMatchObject({ name: 'ExportError', code: 'unresolved-words' });

    // Explicit opt-in exports only resolvable items and marks partial=true.
    const partial = await exporter.exportWordbook({
      wordbookId: book.id,
      format: 'txt',
      includeResolvableOnly: true,
    });
    expect(partial.partial).toBe(true);
    expect(partial.totalCount).toBe(2);
    expect(partial.exportedCount).toBe(1);
    expect(partial.skippedUnresolvedCount).toBe(1);
    expect(partial.content).toBe('persistedCustom');
    expect(partial.content).not.toContain('ghostBuiltinWord');

    // Empty wordbook.
    const emptyPreview = await exporter.previewWordbookExport({
      wordbookId: emptyBook.id,
      format: 'csv',
    });
    expect(emptyPreview.totalCount).toBe(0);
    await expect(
      exporter.exportWordbook({ wordbookId: emptyBook.id, format: 'csv' }),
    ).rejects.toMatchObject({ name: 'ExportError', code: 'empty-export' });

    // Deleted wordbook.
    await expect(
      exporter.previewWordbookExport({ wordbookId: deletedBook.id, format: 'txt' }),
    ).rejects.toMatchObject({ name: 'ExportError', code: 'wordbook-not-found' });
    await expect(
      exporter.exportWordbook({ wordbookId: deletedBook.id, format: 'txt' }),
    ).rejects.toMatchObject({ name: 'ExportError', code: 'wordbook-not-found' });

    expect(await snapshotUserTables(db)).toEqual(before);
  });
});

describe('independent export service: learning records, integrity, security, restore & 10k performance', () => {
  it('preserves full historical integrity across deleted books, removed members, reset cards, missing sessions, unresolved WordIds, shared books, same-day & same-timestamp ratings, and rejects independent JSON in full restore', async () => {
    const apple = makeDictEntry('apple');
    const shared = makeDictEntry('shared');
    await seedDictionary(db, [apple, shared]);

    const books = createWordbookService(db);
    const settingsService = createSettingsService(db);
    const dictService = createDictionaryService(db);

    const liveBook = await books.createWordbook('现存词本');
    const secondBook = await books.createWordbook('共享词本');
    const goneBook = await books.createWordbook('已删词本');

    // Share 'shared' across two wordbooks; add sensitive personal note that MUST NOT leak to records export.
    await books.addWordbookWords(liveBook.id, [shared.id]);
    await books.addWordbookWords(secondBook.id, [shared.id]);
    await dictService.saveWordNote(shared.id, {
      text: 'SECRET_NOTE_MUST_NOT_EXPORT',
      examples: ['SECRET_EXAMPLE_MUST_NOT_EXPORT'],
    });

    const ghostId = createWordId('vanishedWord');
    const ts1 = new Date(2028, 1, 10, 10, 0, 0).getTime();
    const ts2 = new Date(2028, 1, 15, 11, 0, 0).getTime();

    // Sessions: one deleted book session, one cross-book session, one spelling session, one consolidation session.
    const recallSessionDeleted: LearningSession = {
      id: 'recall-del-book',
      studyDate: '2028-02-10',
      wordbookId: goneBook.id,
      scope: 'wordbook',
      mode: 'recall',
      queue: [{ wordId: apple.id, task: 'new' }],
      position: 1,
      status: 'completed',
      startedAt: ts1,
      updatedAt: ts1,
      completedAt: ts1,
      activeDurationMs: 12_000,
    };
    const recallSessionAcross: LearningSession = {
      id: 'recall-across',
      studyDate: '2028-02-15',
      wordbookId: liveBook.id,
      scope: 'allWordbooks',
      mode: 'recall',
      queue: [{ wordId: shared.id, task: 'review' }],
      position: 1,
      status: 'completed',
      startedAt: ts2,
      updatedAt: ts2,
      completedAt: ts2,
      activeDurationMs: 8_000,
    };
    const spellingSession: LearningSession = {
      id: 'spelling:req-1',
      studyDate: '2028-02-15',
      wordbookId: liveBook.id,
      scope: 'wordbook',
      mode: 'spelling',
      spellingMode: 'translation',
      spelling: {
        request: { prompt: 'translation', selection: 'daily', limit: 10, wordIds: [] },
        hintsUsed: [],
      },
      queue: [shared.id],
      position: 1,
      status: 'completed',
      startedAt: ts2,
      updatedAt: ts2,
      completedAt: ts2,
      activeDurationMs: 3_500,
    };
    const consolidationSession: ConsolidationSession = {
      id: 'cons-1',
      wordbookId: liveBook.id,
      studyDate: '2028-02-15',
      selection: 'all',
      order: 'wordbook',
      snapshot: [{ wordId: shared.id, firstLearnedAt: ts1, tasks: ['new'] }],
      pending: [],
      repeating: [],
      position: 1,
      lastWordId: shared.id,
      continuedWordId: null,
      startedAt: ts2,
      updatedAt: ts2,
      completedAt: ts2,
      activeDurationMs: 2_100,
    };

    await db.learningSessions.bulkAdd([recallSessionDeleted, recallSessionAcross, spellingSession]);
    await db.consolidationSessions.add(consolidationSession);
    await books.deleteWordbook(goneBook.id);

    // Seed reviews:
    // - apple on 2028-02-10 in deleted book (and apple is not in any book & has no recallCard -> simulates removed & reset!)
    // - shared twice on same day & same timestamp (distinct IDs!)
    // - ghostId with missing session ('legacy-missing')
    // - spelling with sensitive typed answer 'MY_SECRET_TYPED_ANSWER' (must NEVER be exported!)
    // - legacy spelling without submission & missing session
    // - consolidation rating with actual per-item durationMs
    await db.recallReviews.bulkAdd([
      {
        id: 'rr-1',
        wordId: apple.id,
        sessionId: 'recall-del-book',
        studyDate: '2028-02-10',
        reviewedAt: ts1,
        task: 'new',
        rating: 'Good',
      },
      {
        id: 'rr-2b',
        wordId: shared.id,
        sessionId: 'recall-across',
        studyDate: '2028-02-15',
        reviewedAt: ts2,
        task: 'review',
        rating: 'Easy',
      },
      {
        id: 'rr-2a',
        wordId: shared.id,
        sessionId: 'recall-across',
        studyDate: '2028-02-15',
        reviewedAt: ts2,
        task: 'review',
        rating: 'Hard',
      },
      {
        id: 'rr-orphan',
        wordId: ghostId,
        sessionId: 'missing-session-id',
        studyDate: '2028-02-15',
        reviewedAt: ts2,
        task: 'earlyReview',
        rating: 'Again',
      },
    ]);

    await db.spellingReviews.bulkAdd([
      {
        id: 'sr-1',
        wordId: shared.id,
        sessionId: 'spelling:req-1',
        studyDate: '2028-02-15',
        reviewedAt: ts2,
        rating: 'Hard',
        submission: {
          position: 0,
          answer: 'MY_SECRET_TYPED_ANSWER',
          hintsUsed: ['first-letter'],
          source: 'daily',
          activeDurationMs: 3_500,
        },
      },
      {
        id: 'sr-legacy',
        wordId: ghostId,
        sessionId: 'missing-spelling-session',
        studyDate: '2028-02-01',
        reviewedAt: new Date(2028, 1, 1, 2, 30, 0).getTime(),
        rating: 'Again',
      },
    ]);

    await db.consolidationRatings.add({
      id: 'cr-1',
      wordId: shared.id,
      sessionId: 'cons-1',
      position: 0,
      rating: 'Good',
      studyDate: '2028-02-15',
      ratedAt: ts2,
      activeDurationMs: 2_100,
    });

    // Change dayBoundaryMinutes AFTER records were persisted: historical studyDate filtering must NOT re-bucket them.
    await settingsService.updateSettings({ dayBoundaryMinutes: 600 });

    const before = await snapshotUserTables(db);

    // 1. Export all modules, all dates as JSON.
    const jsonExport = await exporter.exportLearningRecords({
      format: 'json',
      modules: ['recall', 'spelling', 'consolidation'],
      datePreset: 'all',
    });

    expect(jsonExport.mimeType).toBe('application/json;charset=utf-8');
    expect(jsonExport.content).not.toContain('MY_SECRET_TYPED_ANSWER');
    expect(jsonExport.content).not.toContain('SECRET_NOTE_MUST_NOT_EXPORT');
    expect(jsonExport.content).not.toContain('SECRET_EXAMPLE_MUST_NOT_EXPORT');

    const parsedJson = JSON.parse(jsonExport.content) as LearningRecordsJsonDocument;
    expect(parsedJson.format).toBe(LEARNING_RECORDS_EXPORT_FORMAT);
    expect(parsedJson.formatVersion).toBe(LEARNING_RECORDS_EXPORT_VERSION);
    expect(parsedJson.notice).toBe(EXPORT_NON_BACKUP_NOTICE);
    expect('tables' in parsedJson).toBe(false);
    expect('generation' in parsedJson).toBe(false);
    expect(parsedJson.summary.totalRecords).toBe(7);
    expect(parsedJson.summary.unresolvedWordCount).toBe(2);
    expect(parsedJson.summary.counts).toEqual({ recall: 4, spelling: 2, consolidation: 1 });

    // Deleted book's recall review keeps wordbookId from session, wordbookName = null (never guessed), durationMs = null.
    const delRecord = parsedJson.records.recall.find((r) => r.id === 'rr-1')!;
    expect(delRecord.word).toBe('apple');
    expect(delRecord.wordbookId).toBe(goneBook.id);
    expect(delRecord.wordbookName).toBeNull();
    expect(delRecord.durationMs).toBeNull();

    // Same-day, same-timestamp recall reviews both preserved in deterministic id order (rr-2a before rr-2b).
    const sameTsIds = parsedJson.records.recall
      .filter((r) => r.reviewedAt === ts2)
      .map((r) => r.id);
    expect(sameTsIds).toEqual(['rr-2a', 'rr-2b', 'rr-orphan']);

    // Unresolvable historical WordId has word === null (never fabricated from wordId).
    const orphanRecord = parsedJson.records.recall.find((r) => r.id === 'rr-orphan')!;
    expect(orphanRecord.word).toBeNull();
    expect(orphanRecord.wordId).toBe(ghostId);
    expect(orphanRecord.wordbookId).toBeNull();
    expect(orphanRecord.wordbookName).toBeNull();

    // Spelling record keeps real per-item durationMs & hint metadata, excludes user answer.
    const spellRecord = parsedJson.records.spelling.find((r) => r.id === 'sr-1')!;
    expect(spellRecord.durationMs).toBe(3_500);
    expect(spellRecord.outcome).toBe('提示后拼对');
    expect(spellRecord.hintsUsedCount).toBe(1);
    expect('answer' in spellRecord).toBe(false);

    // Independent JSON is strictly rejected by full backup validation!
    const backupService = createBackupService(db, clock, '0.2.0');
    await expect(backupService.validateBackup(jsonExport.content)).rejects.toBeInstanceOf(BackupError);
    await expect(backupService.validateBackup(jsonExport.content)).rejects.toMatchObject({
      code: 'invalid-format',
    });

    // 2. Export CSV with date filter (7d: 2028-02-09..2028-02-15 inclusive, excludes 2028-02-01 legacy spelling).
    const csv7d = await exporter.exportLearningRecords({
      format: 'csv',
      modules: ['recall', 'spelling', 'consolidation'],
      datePreset: '7d',
      includeWordId: true,
    });
    expect(csv7d.from).toBe('2028-02-09');
    expect(csv7d.through).toBe('2028-02-15');
    expect(csv7d.totalRecords).toBe(6);
    expect(csv7d.content.startsWith('\uFEFF')).toBe(true);
    expect(csv7d.content).not.toContain('MY_SECRET_TYPED_ANSWER');

    const csvRows = [...parseCsv(csv7d.content)];
    expect(csvRows).toHaveLength(7); // header + 6 rows
    expect(csvRows[0]).toEqual([
      '学习日',
      '记录时间',
      '学习模块',
      '单词',
      '词条标识',
      '任务或练习类型',
      '原始评分',
      '评分说明',
      '所属词本',
      '答题结果',
      '答题用时（毫秒）',
    ]);
    // Verify numeric duration column has no quote prefix for spelling (3500) & consolidation (2100), empty for recall.
    const recallRow = csvRows.find((r) => r[2] === '背诵' && r[3] === 'apple')!;
    expect(recallRow[8]).toBe(''); // deleted wordbook -> empty, not fabricated
    expect(recallRow[10]).toBe(''); // recall durationMs -> empty, never averaged
    const spellingRow = csvRows.find((r) => r[2] === '拼写')!;
    expect(spellingRow[9]).toBe('提示后拼对');
    expect(spellingRow[10]).toBe('3500');
    const consRow = csvRows.find((r) => r[2] === '今日巩固')!;
    expect(consRow[7]).toBe('巩固 · 认识');
    expect(consRow[10]).toBe('2100');

    // 3. Date validation: invalid date & reversed range must throw invalid-date-range.
    await expect(
      exporter.previewLearningRecordsExport({
        format: 'csv',
        modules: ['recall'],
        datePreset: 'custom',
        from: '2028-02-30',
        through: '2028-03-01',
      }),
    ).rejects.toMatchObject({ name: 'ExportError', code: 'invalid-date-range' });

    await expect(
      exporter.exportLearningRecords({
        format: 'csv',
        modules: ['recall'],
        datePreset: 'custom',
        from: '2028-02-16',
        through: '2028-02-15',
      }),
    ).rejects.toMatchObject({ name: 'ExportError', code: 'invalid-date-range' });

    // Custom inclusive boundaries.
    const customOnly10 = await exporter.exportLearningRecords({
      format: 'csv',
      modules: ['recall', 'spelling', 'consolidation'],
      datePreset: 'custom',
      from: '2028-02-10',
      through: '2028-02-10',
    });
    expect(customOnly10.totalRecords).toBe(1);

    // Zero writes across all 13 tables & generation.
    expect(await snapshotUserTables(db)).toEqual(before);
  });

  it('enforces DataGeneration checks across full restore and detects snapshot changes', async () => {
    const entry = makeDictEntry('alpha');
    await seedDictionary(db, [entry]);
    const books = createWordbookService(db);
    const book = await books.createWordbook('恢复校验本');
    await books.addWordbookWords(book.id, [entry.id]);

    const gen0 = await readDataGeneration(db);
    const p1 = await exporter.previewWordbookExport({
      wordbookId: book.id,
      format: 'txt',
      expectedGeneration: gen0,
    });

    // Simulate full restore advancing generation from 0 -> 1.
    const backupService = createBackupService(db, clock, '0.2.0');
    const file = await backupService.exportBackup();
    const validated = await backupService.validateBackup(file.text);
    const prep = await backupService.prepareRestore(validated, gen0);
    const restored = await backupService.restoreBackup(prep, true);
    expect(restored.status).toBe('restored');
    expect(await readDataGeneration(db)).toBe(gen0 + 1);

    // Old generation must be rejected for both preview and export.
    await expect(
      exporter.previewWordbookExport({
        wordbookId: book.id,
        format: 'txt',
        expectedGeneration: gen0,
      }),
    ).rejects.toBeInstanceOf(DataGenerationError);
    await expect(
      exporter.exportWordbook({
        wordbookId: book.id,
        format: 'txt',
        expectedGeneration: gen0,
      }),
    ).rejects.toMatchObject({ name: 'DataGenerationError', code: 'generation-changed' });
    await expect(
      exporter.previewLearningRecordsExport({
        format: 'csv',
        modules: ['recall'],
        datePreset: 'all',
        expectedGeneration: gen0,
      }),
    ).rejects.toMatchObject({ name: 'DataGenerationError', code: 'generation-changed' });

    // New generation succeeds and produces a different snapshot signature.
    const p2 = await exporter.previewWordbookExport({
      wordbookId: book.id,
      format: 'txt',
      expectedGeneration: gen0 + 1,
    });
    expect(p2.snapshotSignature).not.toBe(p1.snapshotSignature);
  });

  it('exports 10,000+ learning records and 2,000+ wordbook entries completely, deterministically, with zero writes', async () => {
    const dictEntries = Array.from({ length: 200 }, (_, i) => makeDictEntry(`word${i}`));
    await seedDictionary(db, dictEntries);

    const books = createWordbookService(db);
    const book = await books.createWordbook('大容量词本');
    const customBatch = Array.from({ length: 2_000 }, (_, i) => ({
      id: createWordId(`item-${i}`),
      word: `item-${i}`,
      normalizedWord: `item-${i}`,
      translation: `释义 ${i}`,
      phonetic: `p-${i}`,
      definition: '',
      partOfSpeech: 'n.',
    }));
    await db.customWords.bulkAdd(customBatch);
    await db.wordbookMembers.bulkAdd(
      customBatch.map((item, position) => ({
        wordbookId: book.id,
        wordId: item.id,
        position,
      })),
    );

    const baseTs = new Date(2028, 0, 1, 10, 0, 0).getTime();
    const recallBatch = Array.from({ length: 5_000 }, (_, i) => ({
      id: `r-${String(i).padStart(5, '0')}`,
      wordId: dictEntries[i % dictEntries.length].id,
      sessionId: 'bulk-recall-session',
      studyDate: '2028-02-14',
      reviewedAt: baseTs + i * 1000,
      task: (i % 3 === 0 ? 'new' : 'review') as 'new' | 'review',
      rating: (['Again', 'Hard', 'Good', 'Easy'] as const)[i % 4],
    }));
    const spellingBatch = Array.from({ length: 3_000 }, (_, i) => ({
      id: `s-${String(i).padStart(5, '0')}`,
      wordId: dictEntries[i % dictEntries.length].id,
      sessionId: 'bulk-spelling-session',
      studyDate: '2028-02-15',
      reviewedAt: baseTs + i * 1000,
      rating: (['Again', 'Hard', 'Good'] as const)[i % 3],
      submission: {
        position: i,
        answer: `secret-${i}`,
        hintsUsed: [] as [],
        source: 'daily' as const,
        activeDurationMs: 1200 + (i % 500),
      },
    }));
    const consolidationBatch = Array.from({ length: 2_500 }, (_, i) => ({
      id: `c-${String(i).padStart(5, '0')}`,
      wordId: dictEntries[i % dictEntries.length].id,
      sessionId: 'bulk-cons-session',
      position: i,
      rating: (['Again', 'Hard', 'Good', 'Easy'] as const)[i % 4],
      studyDate: '2028-02-15',
      ratedAt: baseTs + i * 1000,
      activeDurationMs: 800,
    }));

    await db.recallReviews.bulkAdd(recallBatch);
    await db.spellingReviews.bulkAdd(spellingBatch);
    await db.consolidationRatings.bulkAdd(consolidationBatch);

    const before = await snapshotUserTables(db);

    const wbStart = performance.now();
    const wbCsv = await exporter.exportWordbook({
      wordbookId: book.id,
      format: 'csv',
    });
    const wbElapsedMs = performance.now() - wbStart;
    expect(wbCsv.exportedCount).toBe(2_000);
    expect(wbCsv.content.split('\r\n')).toHaveLength(2_001);

    const recCsvStart = performance.now();
    const recCsv = await exporter.exportLearningRecords({
      format: 'csv',
      modules: ['recall', 'spelling', 'consolidation'],
      datePreset: 'all',
    });
    const recCsvElapsedMs = performance.now() - recCsvStart;
    expect(recCsv.totalRecords).toBe(10_500);
    expect(recCsv.content.split('\r\n')).toHaveLength(10_501);
    expect(recCsv.content).not.toContain('secret-0');

    const recJsonStart = performance.now();
    const recJson = await exporter.exportLearningRecords({
      format: 'json',
      modules: ['recall', 'spelling', 'consolidation'],
      datePreset: 'all',
    });
    const recJsonElapsedMs = performance.now() - recJsonStart;
    const parsed = JSON.parse(recJson.content) as LearningRecordsJsonDocument;
    expect(parsed.summary.totalRecords).toBe(10_500);
    expect(parsed.records.recall).toHaveLength(5_000);
    expect(parsed.records.spelling).toHaveLength(3_000);
    expect(parsed.records.consolidation).toHaveLength(2_500);

    // Log measured timings for the delivery report without relying on fragile timing assertions.
    console.info(
      `[Export Perf] 2000-word CSV: ${wbElapsedMs.toFixed(1)}ms | 10500-record CSV: ${recCsvElapsedMs.toFixed(1)}ms | 10500-record JSON: ${recJsonElapsedMs.toFixed(1)}ms`,
    );

    expect(await snapshotUserTables(db)).toEqual(before);
  }, 30_000);
});
