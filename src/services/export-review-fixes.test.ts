import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  WordFlowDatabase,
  userStore,
  userTableNames,
  type UserTableName,
} from '../db/database';
import {
  activateDictionaryVersion,
  commitDictionaryShard,
  stageDictionaryVersion,
} from '../db/dictionary-import';
import * as clock from '../lib/clock';
import { createWordId, normalizeWordForMatch } from '../lib/word-identity';
import type { DictionaryEntry, WordId } from '../types';
import type { LearningRecordsJsonDocument, WordbookExportField } from '../types/export';
import { readDataGeneration } from './data-generation';
import { createExportService, DEFAULT_WORDBOOK_CSV_FIELDS, ExportError } from './export';

const FIXED_TIME = new Date(2028, 1, 15, 14, 30, 0);

function makeEntry(word: string, translation = `n. ${word}`, phonetic = `${word}-ph`): DictionaryEntry {
  return {
    id: createWordId(word),
    word,
    normalizedWord: normalizeWordForMatch(word),
    phonetic,
    translation,
    definition: `def ${word}`,
    partOfSpeech: 'n',
    inflections: [{ label: '复数', form: `${word}s` }],
    tags: ['cet4'],
    collins: 3,
    oxford: true,
  };
}

function parseCsv(raw: string): string[][] {
  const input = raw.startsWith('\uFEFF') ? raw.slice(1) : raw;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r' && input[i + 1] === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i += 1;
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (inQuotes) throw new Error('Unterminated CSV quote');
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

async function seedDict(db: WordFlowDatabase, entries: DictionaryEntry[], version = 'dict-review-v1') {
  const shardSize = 2000;
  const shards: Array<{ id: string; entryCount: number }> = [];
  for (let start = 0; start < entries.length; start += shardSize) {
    shards.push({
      id: `s${Math.floor(start / shardSize)}`,
      entryCount: Math.min(shardSize, entries.length - start),
    });
  }
  await stageDictionaryVersion(db, undefined, version, shards);
  for (let start = 0; start < entries.length; start += shardSize) {
    await commitDictionaryShard(
      db,
      version,
      `s${Math.floor(start / shardSize)}`,
      entries.slice(start, start + shardSize),
    );
  }
  await activateDictionaryVersion(db, version);
}

async function snapshotAllTables(db: WordFlowDatabase) {
  const entries = await Promise.all(
    userTableNames.map(async (name: UserTableName) => [
      name,
      await db.table(userStore(name)).toArray(),
    ] as const),
  );
  return {
    generation: await readDataGeneration(db),
    tables: Object.fromEntries(entries),
  };
}

async function seedHundredWordBook(db: WordFlowDatabase) {
  const entries = Array.from({ length: 100 }, (_, i) => {
    const idx = String(i + 1).padStart(3, '0');
    return makeEntry(`word${idx}`, `释义${idx}`, `ph${idx}`);
  });
  await seedDict(db, entries);
  const bookId = 'wb-100';
  await db.wordbooks.add({ id: bookId, name: '百词校验本', createdAt: +FIXED_TIME });
  await db.wordbookMembers.bulkAdd(
    entries.map((entry, position) => ({
      wordbookId: bookId,
      wordId: entry.id,
      position,
    })),
  );
  await db.wordNotes.bulkAdd(
    entries.map((entry, i) => ({
      wordId: entry.id,
      text: `笔记-${i + 1}`,
      examples: [`例句-${i + 1}`],
      updatedAt: +FIXED_TIME,
    })),
  );
  await db.recallCards.bulkAdd(
    entries.map((entry, i) => ({
      wordId: entry.id,
      firstLearnedAt: +FIXED_TIME - 86_400_000,
      learningCount: 1,
      reviewCount: 1,
      fsrs: {
        dueAt: +FIXED_TIME + (i + 1) * 3_600_000,
        stability: 5,
        difficulty: 5,
        elapsedDays: 1,
        scheduledDays: 3,
        reps: 2,
        lapses: 0,
        learningSteps: 0,
        state: 'learning' as const,
        lastReviewAt: +FIXED_TIME - 3_600_000,
      },
    })),
  );
  await db.spellingCards.bulkAdd(
    entries.map((entry, i) => ({
      wordId: entry.id,
      status: 'correct' as const,
      consecutiveFirstTryWithoutHints: 1,
      fsrs: {
        dueAt: +FIXED_TIME + (i + 1) * 7_200_000,
        stability: 4,
        difficulty: 4,
        elapsedDays: 1,
        scheduledDays: 2,
        reps: 1,
        lapses: 0,
        learningSteps: 0,
        state: 'learning' as const,
        lastReviewAt: +FIXED_TIME - 7_200_000,
      },
    })),
  );
  return { bookId, entries };
}

let db: WordFlowDatabase;
let seq = 0;

beforeEach(async () => {
  seq += 1;
  db = new WordFlowDatabase(`wf-export-review-${seq}-${Date.now()}`);
  await db.open();
  vi.spyOn(clock, 'now').mockImplementation(() => FIXED_TIME);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete();
});

describe('PR #24 审查修复：P1-1 单词本导出完整快照覆盖与最小读取', () => {
  it('CE-1a / CE-1b / CE-1c：100 词本修改第 6、80、100 词已有笔记、例句与背诵/拼写卡片状态均使快照签名失效', async () => {
    const svc = createExportService(db);
    const { bookId, entries } = await seedHundredWordBook(db);

    // CE-1a: CSV with noteText -> mutate 80th word's existing note N1 -> N2 (counts & first 5 unchanged).
    const noteFields: WordbookExportField[] = ['word', 'phonetic', 'translation', 'noteText'];
    const beforeNote = await svc.exportWordbook({ wordbookId: bookId, format: 'csv', fields: noteFields });
    const rowsBefore = parseCsv(beforeNote.content);
    expect(rowsBefore).toHaveLength(101);
    expect(rowsBefore[80][3]).toBe('笔记-80');

    await db.wordNotes.update(entries[79].id, { text: '笔记-80-已修改N2' });
    const previewAfter80 = await svc.previewWordbookExport({
      wordbookId: bookId,
      format: 'csv',
      fields: noteFields,
      previewLimit: 5,
    });
    expect(previewAfter80.snapshotSignature).not.toBe(beforeNote.snapshotSignature);
    const afterNote = await svc.exportWordbook({ wordbookId: bookId, format: 'csv', fields: noteFields });
    expect(afterNote.snapshotSignature).toBe(previewAfter80.snapshotSignature);
    expect(parseCsv(afterNote.content)[80][3]).toBe('笔记-80-已修改N2');

    // Also verify 6th word (just beyond previewLimit 5) and 100th (last) word.
    await db.wordNotes.update(entries[5].id, { text: '笔记-6-更新' });
    const previewAfter6 = await svc.previewWordbookExport({
      wordbookId: bookId,
      format: 'csv',
      fields: noteFields,
      previewLimit: 5,
    });
    expect(previewAfter6.snapshotSignature).not.toBe(afterNote.snapshotSignature);

    await db.wordNotes.update(entries[99].id, { text: '笔记-100-更新' });
    const previewAfter100 = await svc.previewWordbookExport({
      wordbookId: bookId,
      format: 'csv',
      fields: noteFields,
      previewLimit: 5,
    });
    expect(previewAfter100.snapshotSignature).not.toBe(previewAfter6.snapshotSignature);

    // Note deletion (exists -> none) and re-creation (none -> exists).
    await db.wordNotes.delete(entries[79].id);
    const previewDeleted = await svc.previewWordbookExport({
      wordbookId: bookId,
      format: 'csv',
      fields: noteFields,
    });
    expect(previewDeleted.snapshotSignature).not.toBe(previewAfter100.snapshotSignature);
    await db.wordNotes.add({
      wordId: entries[79].id,
      text: '新建笔记-80',
      examples: ['例句-80'],
      updatedAt: +FIXED_TIME,
    });
    const previewRecreated = await svc.previewWordbookExport({
      wordbookId: bookId,
      format: 'csv',
      fields: noteFields,
    });
    expect(previewRecreated.snapshotSignature).not.toBe(previewDeleted.snapshotSignature);

    // CE-1b: CSV with noteExamples -> preview then mutate 80th word examples before export.
    const exFields: WordbookExportField[] = ['word', 'noteExamples'];
    const exPreview = await svc.previewWordbookExport({
      wordbookId: bookId,
      format: 'csv',
      fields: exFields,
      previewLimit: 5,
    });
    await db.wordNotes.update(entries[79].id, { examples: ['更新后的例句-80'] });
    const exExport = await svc.exportWordbook({
      wordbookId: bookId,
      format: 'csv',
      fields: exFields,
    });
    expect(exExport.snapshotSignature).not.toBe(exPreview.snapshotSignature);
    expect(parseCsv(exExport.content)[80][1]).toBe('更新后的例句-80');

    // CE-1c: CSV with recall & spelling status + dueAt -> mutate 80th word cards in-place (card count unchanged).
    const cardFields: WordbookExportField[] = [
      'word',
      'recallStatus',
      'spellingStatus',
      'recallNextReviewAt',
      'spellingNextReviewAt',
    ];
    const cardsPreviewBefore = await svc.previewWordbookExport({
      wordbookId: bookId,
      format: 'csv',
      fields: cardFields,
    });
    const oldRecall = (await db.recallCards.get(entries[79].id))!;
    await db.recallCards.put({
      ...oldRecall,
      fsrs: { ...oldRecall.fsrs, state: 'review', dueAt: oldRecall.fsrs.dueAt + 86_400_000 },
    });
    const cardsPreviewAfterRecall = await svc.previewWordbookExport({
      wordbookId: bookId,
      format: 'csv',
      fields: cardFields,
    });
    expect(cardsPreviewAfterRecall.snapshotSignature).not.toBe(cardsPreviewBefore.snapshotSignature);

    const oldSpelling = (await db.spellingCards.get(entries[79].id))!;
    await db.spellingCards.put({
      ...oldSpelling,
      status: 'mastered',
      fsrs: { ...oldSpelling.fsrs, dueAt: oldSpelling.fsrs.dueAt + 172_800_000 },
    });
    const cardsPreviewAfterSpelling = await svc.previewWordbookExport({
      wordbookId: bookId,
      format: 'csv',
      fields: cardFields,
    });
    expect(cardsPreviewAfterSpelling.snapshotSignature).not.toBe(cardsPreviewAfterRecall.snapshotSignature);
  });

  it('未选字段、无关词条、TXT 隐私变更、previewLimit 与调用时间均不引起无意义失效，且不读取未选私人表', async () => {
    const svc = createExportService(db);
    const { bookId, entries } = await seedHundredWordBook(db);

    // Add an unrelated word outside wb-100.
    const outside = makeEntry('outsideword', '外部词');
    await db.customWords.add({
      id: outside.id,
      word: outside.word,
      normalizedWord: outside.normalizedWord,
      translation: outside.translation,
      phonetic: outside.phonetic,
      definition: outside.definition,
      partOfSpeech: outside.partOfSpeech,
    });

    // Minimal read check for TXT and default CSV: wordNotes/recallCards/spellingCards must NOT be read.
    const noteBulkSpy = vi.spyOn(db.wordNotes, 'bulkGet');
    const noteCountSpy = vi.spyOn(db.wordNotes, 'count');
    const recallBulkSpy = vi.spyOn(db.recallCards, 'bulkGet');
    const spellingBulkSpy = vi.spyOn(db.spellingCards, 'bulkGet');

    const txtBefore = await svc.previewWordbookExport({ wordbookId: bookId, format: 'txt', previewLimit: 3 });
    const txtLimit20 = await svc.previewWordbookExport({ wordbookId: bookId, format: 'txt', previewLimit: 20 });
    expect(txtLimit20.snapshotSignature).toBe(txtBefore.snapshotSignature);

    const defaultCsvBefore = await svc.previewWordbookExport({
      wordbookId: bookId,
      format: 'csv',
      fields: [...DEFAULT_WORDBOOK_CSV_FIELDS],
      previewLimit: 5,
    });
    expect(noteBulkSpy).not.toHaveBeenCalled();
    expect(noteCountSpy).not.toHaveBeenCalled();
    expect(recallBulkSpy).not.toHaveBeenCalled();
    expect(spellingBulkSpy).not.toHaveBeenCalled();

    // Mutate private notes, cards, and unrelated outside word + advance clock timestamp.
    await db.wordNotes.update(entries[79].id, { text: '隐私修改', examples: ['隐私例句修改'] });
    await db.wordNotes.put({ wordId: outside.id, text: '外部笔记', examples: ['外部例句'], updatedAt: +FIXED_TIME });
    const c80 = (await db.recallCards.get(entries[79].id))!;
    await db.recallCards.put({ ...c80, fsrs: { ...c80.fsrs, state: 'relearning' } });
    vi.spyOn(clock, 'now').mockImplementation(() => new Date(+FIXED_TIME + 999_000));

    const txtAfter = await svc.previewWordbookExport({ wordbookId: bookId, format: 'txt', previewLimit: 5 });
    expect(txtAfter.snapshotSignature).toBe(txtBefore.snapshotSignature);

    const defaultCsvAfter = await svc.previewWordbookExport({
      wordbookId: bookId,
      format: 'csv',
      fields: [...DEFAULT_WORDBOOK_CSV_FIELDS],
      previewLimit: 12,
    });
    expect(defaultCsvAfter.snapshotSignature).toBe(defaultCsvBefore.snapshotSignature);

    // Changing noteText when only noteExamples is selected does NOT change signature.
    const onlyExamplesBefore = await svc.previewWordbookExport({
      wordbookId: bookId,
      format: 'csv',
      fields: ['word', 'noteExamples'],
    });
    await db.wordNotes.update(entries[79].id, { text: '再次修改正文但不改例句' });
    const onlyExamplesAfter = await svc.previewWordbookExport({
      wordbookId: bookId,
      format: 'csv',
      fields: ['word', 'noteExamples'],
    });
    expect(onlyExamplesAfter.snapshotSignature).toBe(onlyExamplesBefore.snapshotSignature);

    // Changing noteExamples when only noteText is selected does NOT change signature.
    const onlyTextBefore = await svc.previewWordbookExport({
      wordbookId: bookId,
      format: 'csv',
      fields: ['word', 'noteText'],
    });
    await db.wordNotes.update(entries[79].id, { examples: ['仅改例句不改正文'] });
    const onlyTextAfter = await svc.previewWordbookExport({
      wordbookId: bookId,
      format: 'csv',
      fields: ['word', 'noteText'],
    });
    expect(onlyTextAfter.snapshotSignature).toBe(onlyTextBefore.snapshotSignature);
  });

  it('无歧义结构化编码：字段内含竖线、引号、换行与 Unicode 时不同字段组合不会碰撞为同一签名', async () => {
    const svc = createExportService(db);
    const alpha = makeEntry('alpha', 'a|b');
    await seedDict(db, [alpha]);
    await db.wordbooks.add({ id: 'wb-delim', name: '分隔符测试', createdAt: +FIXED_TIME });
    await db.wordbookMembers.add({ wordbookId: 'wb-delim', wordId: alpha.id, position: 0 });
    await db.wordNotes.put({ wordId: alpha.id, text: 'c', examples: ['"引号"\n🚀'], updatedAt: +FIXED_TIME });

    const fields: WordbookExportField[] = ['word', 'translation', 'noteText', 'noteExamples'];
    const sigPipe1 = (await svc.previewWordbookExport({ wordbookId: 'wb-delim', format: 'csv', fields }))
      .snapshotSignature;

    // Shift '|' boundary from translation ('a|b', 'c') -> ('a', 'b|c').
    await db.customWords.put({
      id: alpha.id,
      word: 'alpha',
      normalizedWord: 'alpha',
      translation: 'a',
      phonetic: '',
      definition: '',
      partOfSpeech: '',
    });
    await db.wordNotes.update(alpha.id, { text: 'b|c' });
    const sigPipe2 = (await svc.previewWordbookExport({ wordbookId: 'wb-delim', format: 'csv', fields }))
      .snapshotSignature;
    expect(sigPipe2).not.toBe(sigPipe1);

    // Shift newline boundary ('a\nb', 'c') -> ('a', 'b\nc').
    await db.customWords.update(alpha.id, { translation: 'a\nb' });
    await db.wordNotes.update(alpha.id, { text: 'c' });
    const sigNl1 = (await svc.previewWordbookExport({ wordbookId: 'wb-delim', format: 'csv', fields }))
      .snapshotSignature;

    await db.customWords.update(alpha.id, { translation: 'a' });
    await db.wordNotes.update(alpha.id, { text: 'b\nc' });
    const sigNl2 = (await svc.previewWordbookExport({ wordbookId: 'wb-delim', format: 'csv', fields }))
      .snapshotSignature;
    expect(sigNl2).not.toBe(sigNl1);
  });
});

describe('PR #24 审查修复：P2-3 学习记录按格式完整快照校验', () => {
  it('CE-1e 与边界：已删除词本巩固记录修改 selection/order/session 等均准确反映在对应格式快照，不误伤无关格式或未选模块', async () => {
    const svc = createExportService(db);
    const apple = makeEntry('apple');
    await seedDict(db, [apple]);

    // Consolidation record referencing a deleted wordbook (wordbookLabel is empty).
    await db.consolidationSessions.add({
      id: 'cs-deleted-book',
      studyDate: '2028-02-15',
      wordbookId: 'deleted-wb',
      selection: 'all',
      order: 'wordbook',
      snapshot: [{ wordId: apple.id, firstLearnedAt: +FIXED_TIME, tasks: ['new'] }],
      pending: [],
      repeating: [],
      position: 1,
      lastWordId: apple.id,
      continuedWordId: null,
      startedAt: +FIXED_TIME,
      updatedAt: +FIXED_TIME,
      completedAt: +FIXED_TIME,
      activeDurationMs: 1200,
    });
    await db.consolidationRatings.add({
      id: 'cr-1',
      sessionId: 'cs-deleted-book',
      wordId: apple.id,
      position: 0,
      rating: 'Good',
      studyDate: '2028-02-15',
      ratedAt: +FIXED_TIME,
      activeDurationMs: 1200,
    });
    // Second record at the exact same timestamp.
    await db.consolidationRatings.add({
      id: 'cr-2',
      sessionId: 'cs-deleted-book',
      wordId: apple.id,
      position: 1,
      rating: 'Easy',
      studyDate: '2028-02-15',
      ratedAt: +FIXED_TIME,
      activeDurationMs: 900,
    });

    const csv1 = await svc.exportLearningRecords({
      format: 'csv',
      modules: ['consolidation'],
      datePreset: 'all',
    });
    const json1 = await svc.exportLearningRecords({
      format: 'json',
      modules: ['consolidation'],
      datePreset: 'all',
    });
    const parsedCsv1 = parseCsv(csv1.content);
    expect(parsedCsv1).toHaveLength(3); // header + 2 same-timestamp records
    expect(parsedCsv1[1][4]).toContain('今日全部');
    expect(parsedCsv1[1][7]).toBe(''); // deleted wordbook -> empty wordbookLabel

    // 1. Change JSON-only `order` ('studyOrder' -> 'random'): JSON signature MUST change; CSV signature MUST stay unchanged!
    await db.consolidationSessions.update('cs-deleted-book', { order: 'random' });
    const csvAfterOrder = await svc.previewLearningRecordsExport({
      format: 'csv',
      modules: ['consolidation'],
      datePreset: 'all',
    });
    const jsonAfterOrder = await svc.exportLearningRecords({
      format: 'json',
      modules: ['consolidation'],
      datePreset: 'all',
    });
    expect(csvAfterOrder.snapshotSignature).toBe(csv1.snapshotSignature);
    expect(jsonAfterOrder.snapshotSignature).not.toBe(json1.snapshotSignature);
    const parsedJsonOrder = JSON.parse(jsonAfterOrder.content) as LearningRecordsJsonDocument;
    expect(parsedJsonOrder.records.consolidation[0].order).toBe('random');

    // 2. Change `selection` ('all' -> 'review'): BOTH CSV (taskLabel) & JSON signatures MUST change!
    await db.consolidationSessions.update('cs-deleted-book', { selection: 'review' });
    const csvAfterSel = await svc.exportLearningRecords({
      format: 'csv',
      modules: ['consolidation'],
      datePreset: 'all',
    });
    const jsonAfterSel = await svc.exportLearningRecords({
      format: 'json',
      modules: ['consolidation'],
      datePreset: 'all',
    });
    expect(csvAfterSel.snapshotSignature).not.toBe(csv1.snapshotSignature);
    expect(jsonAfterSel.snapshotSignature).not.toBe(jsonAfterOrder.snapshotSignature);
    expect(parseCsv(csvAfterSel.content)[1][4]).toContain('今日复习');

    // 3. Remove associated session completely: records stay intact, BOTH CSV & JSON signatures change.
    await db.consolidationSessions.delete('cs-deleted-book');
    const csvNoSession = await svc.exportLearningRecords({
      format: 'csv',
      modules: ['consolidation'],
      datePreset: 'all',
    });
    const jsonNoSession = await svc.exportLearningRecords({
      format: 'json',
      modules: ['consolidation'],
      datePreset: 'all',
    });
    expect(csvNoSession.snapshotSignature).not.toBe(csvAfterSel.snapshotSignature);
    expect(jsonNoSession.snapshotSignature).not.toBe(jsonAfterSel.snapshotSignature);
    expect(parseCsv(csvNoSession.content)).toHaveLength(3);

    // 4. Add a spelling review with submission.hintsUsed & answer (unselected module): consolidation signatures MUST NOT change!
    await db.spellingReviews.add({
      id: 'sr-unselected',
      wordId: apple.id,
      sessionId: 'ss-1',
      studyDate: '2028-02-15',
      reviewedAt: +FIXED_TIME,
      rating: 'Hard',
      submission: {
        answer: 'aple-secret-input',
        hintsUsed: ['first-letter'],
        source: 'daily',
        position: 0,
        activeDurationMs: 1200,
      },
    });
    const csvAfterUnselected = await svc.previewLearningRecordsExport({
      format: 'csv',
      modules: ['consolidation'],
      datePreset: 'all',
    });
    const jsonAfterUnselected = await svc.previewLearningRecordsExport({
      format: 'json',
      modules: ['consolidation'],
      datePreset: 'all',
    });
    expect(csvAfterUnselected.snapshotSignature).toBe(csvNoSession.snapshotSignature);
    expect(jsonAfterUnselected.snapshotSignature).toBe(jsonNoSession.snapshotSignature);

    // 5. Spelling hintsUsed (JSON-only) change updates JSON signature without updating CSV signature, and NEVER exports userInput.
    const spCsv1 = await svc.exportLearningRecords({
      format: 'csv',
      modules: ['spelling'],
      datePreset: 'all',
    });
    const spJson1 = await svc.exportLearningRecords({
      format: 'json',
      modules: ['spelling'],
      datePreset: 'all',
    });
    expect(spCsv1.content).not.toContain('aple-secret-input');
    expect(spJson1.content).not.toContain('aple-secret-input');

    await db.spellingReviews.update('sr-unselected', {
      submission: {
        answer: 'aple-secret-input',
        hintsUsed: ['first-letter', 'length'],
        source: 'daily',
        position: 0,
        activeDurationMs: 1200,
      },
    });
    const spCsv2 = await svc.previewLearningRecordsExport({
      format: 'csv',
      modules: ['spelling'],
      datePreset: 'all',
    });
    const spJson2 = await svc.previewLearningRecordsExport({
      format: 'json',
      modules: ['spelling'],
      datePreset: 'all',
    });
    expect(spCsv2.snapshotSignature).toBe(spCsv1.snapshotSignature);
    expect(spJson2.snapshotSignature).not.toBe(spJson1.snapshotSignature);
  });
});

describe('PR #24 审查修复：P2-2 部分导出缺失成员集合精确签名校验', () => {
  it('CE-9a–f：缺失增减、同数量换词、超出样本上限修改及生成前变化均准确检测并阻止过期授权', async () => {
    const svc = createExportService(db);
    const known = makeEntry('known');
    await seedDict(db, [known]);

    const bookId = 'wb-partial';
    await db.wordbooks.add({ id: bookId, name: '部分缺失校验本', createdAt: +FIXED_TIME });
    const missingIds: WordId[] = Array.from({ length: 8 }, (_, i) => createWordId(`missing${i + 1}`));
    await db.wordbookMembers.bulkAdd([
      { wordbookId: bookId, wordId: known.id, position: 0 },
      { wordbookId: bookId, wordId: missingIds[0], position: 1 },
    ]);

    // 1 missing -> unresolvedSignature sig1
    const p1 = await svc.previewWordbookExport({ wordbookId: bookId, format: 'txt' });
    expect(p1.unresolvedCount).toBe(1);
    expect(p1.unresolvedSignature).toBeTruthy();

    // CE-9a: 1 missing -> 3 missing
    await db.wordbookMembers.bulkAdd([
      { wordbookId: bookId, wordId: missingIds[1], position: 2 },
      { wordbookId: bookId, wordId: missingIds[2], position: 3 },
    ]);
    const p3 = await svc.previewWordbookExport({ wordbookId: bookId, format: 'txt' });
    expect(p3.unresolvedCount).toBe(3);
    expect(p3.unresolvedSignature).not.toBe(p1.unresolvedSignature);

    // CE-9e: Exporting with stale expectedUnresolvedSignature (sig1) MUST fail with 'unresolved-changed'.
    await expect(
      svc.exportWordbook({
        wordbookId: bookId,
        format: 'txt',
        includeResolvableOnly: true,
        expectedUnresolvedSignature: p1.unresolvedSignature!,
      }),
    ).rejects.toMatchObject({ name: 'ExportError', code: 'unresolved-changed' });

    // CE-9b: 3 missing -> 1 missing (different from p3)
    await db.wordbookMembers.bulkDelete([
      [bookId, missingIds[1]],
      [bookId, missingIds[2]],
    ]);
    const p1Again = await svc.previewWordbookExport({ wordbookId: bookId, format: 'txt' });
    expect(p1Again.unresolvedSignature).toBe(p1.unresolvedSignature);

    // CE-9c: Same missing count (1), different WordId -> different unresolvedSignature!
    await db.wordbookMembers.delete([bookId, missingIds[0]]);
    await db.wordbookMembers.add({ wordbookId: bookId, wordId: missingIds[3], position: 1 });
    const p1Swapped = await svc.previewWordbookExport({ wordbookId: bookId, format: 'txt' });
    expect(p1Swapped.unresolvedCount).toBe(1);
    expect(p1Swapped.unresolvedSignature).not.toBe(p1.unresolvedSignature);

    // CE-9d: > 5 missing (7 missing), modify the 7th missing word beyond sample limit 5!
    await db.wordbookMembers.where('wordbookId').equals(bookId).delete();
    await db.wordbookMembers.bulkAdd([
      { wordbookId: bookId, wordId: known.id, position: 0 },
      ...missingIds.slice(0, 7).map((wordId, idx) => ({ wordbookId: bookId, wordId, position: idx + 1 })),
    ]);
    const p7a = await svc.previewWordbookExport({ wordbookId: bookId, format: 'txt' });
    expect(p7a.unresolvedCount).toBe(7);
    expect(p7a.unresolvedSampleIds).toHaveLength(5);

    // Replace the 7th missing word (missing7 -> missing8): sample (first 5) is IDENTICAL, but unresolvedSignature MUST change!
    await db.wordbookMembers.delete([bookId, missingIds[6]]);
    await db.wordbookMembers.add({ wordbookId: bookId, wordId: missingIds[7], position: 7 });
    const p7b = await svc.previewWordbookExport({ wordbookId: bookId, format: 'txt' });
    expect(p7b.unresolvedCount).toBe(7);
    expect(p7b.unresolvedSampleIds).toEqual(p7a.unresolvedSampleIds);
    expect(p7b.unresolvedSignature).not.toBe(p7a.unresolvedSignature);

    // All unresolvable -> must throw empty-export and never produce an empty file.
    await db.wordbookMembers.delete([bookId, known.id]);
    const pAllUnresolved = await svc.previewWordbookExport({ wordbookId: bookId, format: 'txt' });
    expect(pAllUnresolved.exportableCount).toBe(0);
    await expect(
      svc.exportWordbook({
        wordbookId: bookId,
        format: 'txt',
        includeResolvableOnly: true,
        expectedUnresolvedSignature: pAllUnresolved.unresolvedSignature!,
      }),
    ).rejects.toThrow(ExportError);
  });
});

describe('PR #24 审查修复：完整快照核对性能基准（2k / 10k 含笔记状态词本 / 10.5k 学习记录）与 13 表零写入', () => {
  it('10,000 词本含笔记与学习状态 CSV、2,000 词本 CSV、10,500 混合学习记录 CSV/JSON 完整校验性能与零写入', async () => {
    const svc = createExportService(db);

    // Seed 10,000 dictionary entries + 10,000-word book (with notes & recall/spelling cards) + 2,000-word book.
    const dict10k: DictionaryEntry[] = Array.from({ length: 10_000 }, (_, i) => {
      const idx = String(i + 1).padStart(5, '0');
      return makeEntry(`vocab${idx}`, `释义-${idx}`, `ph-${idx}`);
    });
    await seedDict(db, dict10k, 'dict-10k-v1');

    await db.wordbooks.bulkAdd([
      { id: 'wb-2k', name: '二千词基准本', createdAt: +FIXED_TIME },
      { id: 'wb-10k', name: '万词全字段基准本', createdAt: +FIXED_TIME + 1 },
    ]);
    await db.wordbookMembers.bulkAdd(
      dict10k.slice(0, 2_000).map((entry, position) => ({
        wordbookId: 'wb-2k',
        wordId: entry.id,
        position,
      })),
    );
    await db.wordbookMembers.bulkAdd(
      dict10k.map((entry, position) => ({
        wordbookId: 'wb-10k',
        wordId: entry.id,
        position,
      })),
    );
    await db.wordNotes.bulkAdd(
      dict10k.map((entry, i) => ({
        wordId: entry.id,
        text: `笔记内容-${i + 1}`,
        examples: [`例句内容-${i + 1}`],
        updatedAt: +FIXED_TIME,
      })),
    );
    await db.recallCards.bulkAdd(
      dict10k.map((entry, i) => ({
        wordId: entry.id,
        firstLearnedAt: +FIXED_TIME - 86_400_000,
        learningCount: 1,
        reviewCount: 1,
        fsrs: {
          dueAt: +FIXED_TIME + (i + 1) * 60_000,
          stability: 5,
          difficulty: 5,
          elapsedDays: 1,
          scheduledDays: 3,
          reps: 2,
          lapses: 0,
          learningSteps: 0,
          state: i % 2 === 0 ? ('review' as const) : ('learning' as const),
          lastReviewAt: +FIXED_TIME - 3_600_000,
        },
      })),
    );
    await db.spellingCards.bulkAdd(
      dict10k.map((entry, i) => ({
        wordId: entry.id,
        status: i % 3 === 0 ? ('mastered' as const) : ('correct' as const),
        consecutiveFirstTryWithoutHints: i % 3 === 0 ? 3 : 1,
        fsrs: {
          dueAt: +FIXED_TIME + (i + 1) * 120_000,
          stability: 4,
          difficulty: 4,
          elapsedDays: 1,
          scheduledDays: 2,
          reps: 1,
          lapses: 0,
          learningSteps: 0,
          state: 'review' as const,
          lastReviewAt: +FIXED_TIME - 7_200_000,
        },
      })),
    );

    // Seed 10,500 mixed learning records (4,000 recall + 3,500 spelling + 3,000 consolidation).
    await db.recallReviews.bulkAdd(
      Array.from({ length: 4_000 }, (_, i) => ({
        id: `rr-b-${i}`,
        wordId: dict10k[i % 10_000].id,
        sessionId: `rs-${Math.floor(i / 25)}`,
        studyDate: '2028-02-15',
        reviewedAt: +FIXED_TIME - i * 1000,
        task: i % 2 === 0 ? ('new' as const) : ('review' as const),
        rating: (['Again', 'Hard', 'Good', 'Easy'] as const)[i % 4],
      })),
    );
    await db.spellingReviews.bulkAdd(
      Array.from({ length: 3_500 }, (_, i) => ({
        id: `sr-b-${i}`,
        wordId: dict10k[i % 10_000].id,
        sessionId: `ss-${Math.floor(i / 25)}`,
        studyDate: '2028-02-14',
        reviewedAt: +FIXED_TIME - i * 1000,
        rating: (['Again', 'Hard', 'Good'] as const)[i % 3],
        submission: {
          answer: 'secret-typed-answer',
          hintsUsed: i % 2 === 0 ? [] : (['first-letter'] as const),
          source: 'daily' as const,
          position: i % 25,
          activeDurationMs: 900 + (i % 400),
        },
      })),
    );
    await db.consolidationRatings.bulkAdd(
      Array.from({ length: 3_000 }, (_, i) => ({
        id: `cr-b-${i}`,
        sessionId: `cs-${Math.floor(i / 25)}`,
        wordId: dict10k[i % 10_000].id,
        position: i % 25,
        rating: (['Again', 'Hard', 'Good', 'Easy'] as const)[i % 4],
        studyDate: '2028-02-13',
        ratedAt: +FIXED_TIME - i * 1000,
        activeDurationMs: 800 + (i % 500),
      })),
    );

    const before = await snapshotAllTables(db);
    expect(Object.keys(before.tables)).toHaveLength(13);

    const fullCsvFields: WordbookExportField[] = [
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
    ];

    const t2k0 = performance.now();
    const res2k = await svc.exportWordbook({ wordbookId: 'wb-2k', format: 'csv' });
    const ms2k = performance.now() - t2k0;
    expect(res2k.exportedCount).toBe(2_000);
    expect(parseCsv(res2k.content)).toHaveLength(2_001);

    const t10kPrev0 = performance.now();
    const prev10k = await svc.previewWordbookExport({
      wordbookId: 'wb-10k',
      format: 'csv',
      fields: fullCsvFields,
    });
    const ms10kPrev = performance.now() - t10kPrev0;
    expect(prev10k.totalCount).toBe(10_000);
    expect(prev10k.previewRows).toHaveLength(5);

    // Foreground re-verification preview on 10,000-word book.
    const t10kVerify0 = performance.now();
    const verify10k = await svc.previewWordbookExport({
      wordbookId: 'wb-10k',
      format: 'csv',
      fields: fullCsvFields,
    });
    const ms10kVerify = performance.now() - t10kVerify0;
    expect(verify10k.snapshotSignature).toBe(prev10k.snapshotSignature);

    const t10kExp0 = performance.now();
    const res10k = await svc.exportWordbook({
      wordbookId: 'wb-10k',
      format: 'csv',
      fields: fullCsvFields,
    });
    const ms10kExp = performance.now() - t10kExp0;
    expect(res10k.exportedCount).toBe(10_000);
    expect(res10k.snapshotSignature).toBe(prev10k.snapshotSignature);
    const rows10k = parseCsv(res10k.content);
    expect(rows10k).toHaveLength(10_001);
    expect(rows10k[8000][4]).toBe('笔记内容-8000');

    const tRecPrev0 = performance.now();
    const prevRec = await svc.previewLearningRecordsExport({
      format: 'csv',
      modules: ['recall', 'spelling', 'consolidation'],
      datePreset: 'all',
    });
    const msRecPrev = performance.now() - tRecPrev0;
    expect(prevRec.totalRecords).toBe(10_500);

    const tRecCsv0 = performance.now();
    const resRecCsv = await svc.exportLearningRecords({
      format: 'csv',
      modules: ['recall', 'spelling', 'consolidation'],
      datePreset: 'all',
    });
    const msRecCsv = performance.now() - tRecCsv0;
    expect(resRecCsv.totalRecords).toBe(10_500);
    expect(resRecCsv.snapshotSignature).toBe(prevRec.snapshotSignature);
    expect(parseCsv(resRecCsv.content)).toHaveLength(10_501);

    const tRecJson0 = performance.now();
    const resRecJson = await svc.exportLearningRecords({
      format: 'json',
      modules: ['recall', 'spelling', 'consolidation'],
      datePreset: 'all',
    });
    const msRecJson = performance.now() - tRecJson0;
    expect(resRecJson.totalRecords).toBe(10_500);
    const parsedJson = JSON.parse(resRecJson.content) as LearningRecordsJsonDocument;
    expect(parsedJson.summary.counts).toEqual({ recall: 4_000, spelling: 3_500, consolidation: 3_000 });

    console.log(
      `[PR24 Export Perf] 2k-CSV: ${ms2k.toFixed(1)}ms | ` +
        `10k-CSV-preview: ${ms10kPrev.toFixed(1)}ms | ` +
        `10k-CSV-reverify: ${ms10kVerify.toFixed(1)}ms | ` +
        `10k-CSV-export: ${ms10kExp.toFixed(1)}ms | ` +
        `10.5k-rec-preview: ${msRecPrev.toFixed(1)}ms | ` +
        `10.5k-rec-CSV: ${msRecCsv.toFixed(1)}ms | ` +
        `10.5k-rec-JSON: ${msRecJson.toFixed(1)}ms`,
    );

    const after = await snapshotAllTables(db);
    expect(after).toEqual(before);
  }, 60_000);
});
