import type { Table } from 'dexie';
import type { WordFlowDatabase } from '../db/database';
import { db } from '../db/instance';
import { now } from '../lib/clock';
import {
  buildLearningRecordsExportFilename,
  buildWordbookExportFilename,
  createSignatureHasher,
  CSV_LINE_ENDING,
  formatCsvHeaderRow,
  formatCsvNumberCell,
  formatCsvTextCell,
  formatExportTimestamp,
  measureUtf8Bytes,
  mimeTypeForFormat,
  neutralizeCsvFormula,
  UTF8_BOM,
} from '../lib/export-format';
import { hasLearnedRecall, recallSource } from '../lib/recall-policy';
import { addStudyDays, isStudyDate, studyDateAt } from '../lib/study-day';
import { appRelease } from '../pwa/release';
import type {
  CustomWord,
  DictionaryEntry,
  LearningSession,
  RecallCard,
  RecallRating,
  RecallReview,
  RecallTask,
  SpellingCard,
  SpellingMode,
  SpellingRating,
  SpellingReview,
  SpellingStatus,
  StudyDate,
  Timestamp,
  Wordbook,
  WordbookId,
  WordId,
  WordNote,
} from '../types';
import type {
  ConsolidationRating,
  ConsolidationSelection,
  ConsolidationSession,
} from '../types/consolidation';
import type {
  ExportedConsolidationRecord,
  ExportedRecallRecord,
  ExportedSpellingRecord,
  LearningRecordDatePreset,
  LearningRecordModule,
  LearningRecordsExportFormat,
  LearningRecordsExportOptions,
  LearningRecordsExportPreview,
  LearningRecordsExportResult,
  LearningRecordsJsonDocument,
  WordbookExportField,
  WordbookExportFieldMeta,
  WordbookExportFormat,
  WordbookExportOptions,
  WordbookExportPreview,
  WordbookExportPreviewRow,
  WordbookExportResult,
} from '../types/export';
import type { SpellingPrompt, SpellingSelection } from '../types/spelling';
import { DataGenerationError, readDataGeneration } from './data-generation';
import { visibleCustomWord } from './dictionary-data';
import { readAppSettings } from './settings';
import { orderedWordbookMembers } from './wordbook-data';

export const LEARNING_RECORDS_EXPORT_FORMAT = 'wordflow-learning-records' as const;
export const LEARNING_RECORDS_EXPORT_VERSION = 1 as const;
export const EXPORT_NON_BACKUP_NOTICE =
  '仅供查看、分享或个人归档，不能替代完整备份，无法用于恢复全部学习数据。';

export const WORDBOOK_EXPORT_FIELDS: readonly WordbookExportFieldMeta[] = Object.freeze([
  { id: 'word', label: '单词', required: true, defaultEnabled: true, isPrivate: false },
  { id: 'phonetic', label: '音标', required: false, defaultEnabled: true, isPrivate: false },
  { id: 'translation', label: '中文释义', required: false, defaultEnabled: true, isPrivate: false },
  { id: 'inflections', label: '词形变化', required: false, defaultEnabled: false, isPrivate: false },
  { id: 'noteText', label: '个人笔记', required: false, defaultEnabled: false, isPrivate: true },
  { id: 'noteExamples', label: '个人例句', required: false, defaultEnabled: false, isPrivate: true },
  { id: 'recallStatus', label: '背诵学习状态', required: false, defaultEnabled: false, isPrivate: true },
  { id: 'spellingStatus', label: '拼写学习状态', required: false, defaultEnabled: false, isPrivate: true },
  { id: 'recallNextReviewAt', label: '背诵下次复习时间', required: false, defaultEnabled: false, isPrivate: true },
  { id: 'spellingNextReviewAt', label: '拼写下次复习时间', required: false, defaultEnabled: false, isPrivate: true },
]);

export const DEFAULT_WORDBOOK_CSV_FIELDS: readonly WordbookExportField[] = Object.freeze(
  WORDBOOK_EXPORT_FIELDS.filter((field) => field.defaultEnabled).map((field) => field.id),
);

export const PRIVATE_WORDBOOK_EXPORT_FIELDS: ReadonlySet<WordbookExportField> = new Set(
  WORDBOOK_EXPORT_FIELDS.filter((field) => field.isPrivate).map((field) => field.id),
);

export const LEARNING_RECORD_MODULES: readonly LearningRecordModule[] = Object.freeze([
  'recall',
  'spelling',
  'consolidation',
]);

const WORDBOOK_FIELD_LABELS = new Map<WordbookExportField, string>(
  WORDBOOK_EXPORT_FIELDS.map((meta) => [meta.id, meta.label]),
);
const WORDBOOK_FIELD_SET = new Set<string>(WORDBOOK_EXPORT_FIELDS.map((meta) => meta.id));
const MODULE_ORDER = new Map<LearningRecordModule, number>([
  ['recall', 0],
  ['spelling', 1],
  ['consolidation', 2],
]);

const BULK_CHUNK_SIZE = 1_000;
const FORMAT_YIELD_CHUNK = 2_500;
const DEFAULT_PREVIEW_LIMIT = 5;
const MAX_PREVIEW_LIMIT = 20;
const MAX_UNRESOLVED_SAMPLES = 5;

export type ExportErrorCode =
  | 'invalid-input'
  | 'invalid-date-range'
  | 'wordbook-not-found'
  | 'empty-export'
  | 'unresolved-words'
  | 'unresolved-changed'
  | 'aborted';

export class ExportError extends Error {
  constructor(
    readonly code: ExportErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ExportError';
  }
}

function checkAborted(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw new ExportError('aborted', '导出操作已取消。');
  }
}

function yieldToMain(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function isValidTimestamp(value: unknown): value is Timestamp {
  return typeof value === 'number' && Number.isSafeInteger(value) && Number.isFinite(value);
}

function safeIsoTimestamp(ts: Timestamp): string {
  if (!isValidTimestamp(ts)) return '';
  const date = new Date(ts);
  return Number.isFinite(date.getTime()) ? date.toISOString() : '';
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function normalizeWordbookCsvFields(
  fields?: readonly WordbookExportField[],
): WordbookExportField[] {
  if (fields === undefined) {
    return [...DEFAULT_WORDBOOK_CSV_FIELDS];
  }
  if (!Array.isArray(fields)) {
    throw new ExportError('invalid-input', '导出字段参数无效。');
  }
  const requested = new Set<WordbookExportField>(['word']);
  for (const field of fields) {
    if (typeof field !== 'string' || !WORDBOOK_FIELD_SET.has(field)) {
      throw new ExportError('invalid-input', '包含不支持的词本导出字段。');
    }
    requested.add(field as WordbookExportField);
  }
  return WORDBOOK_EXPORT_FIELDS.filter((meta) => requested.has(meta.id)).map((meta) => meta.id);
}

function normalizeWordbookFormat(format: WordbookExportFormat): WordbookExportFormat {
  if (format !== 'txt' && format !== 'csv') {
    throw new ExportError('invalid-input', '仅支持导出为 TXT 或 CSV 格式。');
  }
  return format;
}

function normalizePreviewLimit(limit?: number): number {
  if (limit === undefined) return DEFAULT_PREVIEW_LIMIT;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_PREVIEW_LIMIT) {
    throw new ExportError('invalid-input', '预览条数须为 1 至 20 之间的整数。');
  }
  return limit;
}

function normalizeLearningRecordModules(
  modules: readonly LearningRecordModule[],
): LearningRecordModule[] {
  if (!Array.isArray(modules) || modules.length === 0) {
    throw new ExportError('invalid-input', '请至少选择一个学习模块。');
  }
  const selected = new Set<LearningRecordModule>();
  for (const mod of modules) {
    if (!MODULE_ORDER.has(mod)) {
      throw new ExportError('invalid-input', '包含不支持的学习模块。');
    }
    selected.add(mod);
  }
  return LEARNING_RECORD_MODULES.filter((mod) => selected.has(mod));
}

function normalizeLearningRecordFormat(
  format: LearningRecordsExportFormat,
): LearningRecordsExportFormat {
  if (format !== 'csv' && format !== 'json') {
    throw new ExportError('invalid-input', '仅支持导出为 CSV 或 JSON 格式。');
  }
  return format;
}

function normalizeDatePreset(preset: LearningRecordDatePreset): LearningRecordDatePreset {
  if (preset !== 'all' && preset !== '7d' && preset !== '30d' && preset !== 'custom') {
    throw new ExportError('invalid-date-range', '不支持的日期范围选项。');
  }
  return preset;
}

function resolveDateRange(
  preset: LearningRecordDatePreset,
  today: StudyDate,
  from?: StudyDate,
  through?: StudyDate,
): { from: StudyDate | null; through: StudyDate | null } {
  switch (preset) {
    case 'all':
      return { from: null, through: null };
    case '7d':
      return { from: addStudyDays(today, -6), through: today };
    case '30d':
      return { from: addStudyDays(today, -29), through: today };
    case 'custom': {
      if (!isStudyDate(from) || !isStudyDate(through)) {
        throw new ExportError('invalid-date-range', '请输入有效的开始日期和结束日期（YYYY-MM-DD）。');
      }
      if (from > through) {
        throw new ExportError('invalid-date-range', '开始日期不能晚于结束日期。');
      }
      return { from, through };
    }
  }
}

async function bulkGetChunked<Row, Key>(
  getter: (keys: Key[]) => Promise<Array<Row | undefined>>,
  keys: readonly Key[],
): Promise<Array<Row | undefined>> {
  if (keys.length === 0) return [];
  const result: Array<Row | undefined> = new Array(keys.length);
  for (let start = 0; start < keys.length; start += BULK_CHUNK_SIZE) {
    const end = Math.min(start + BULK_CHUNK_SIZE, keys.length);
    const slice = await getter(keys.slice(start, end) as Key[]);
    for (let i = 0; i < slice.length; i++) {
      result[start + i] = slice[i];
    }
  }
  return result;
}

function recallStatusExportLabel(card: RecallCard | undefined): string {
  if (!hasLearnedRecall(card)) return '未学习';
  switch (card.fsrs.state) {
    case 'review':
      return '复习阶段';
    case 'relearning':
      return '重学中';
    case 'learning':
      return '学习中';
    default:
      return '未学习';
  }
}

function spellingStatusExportLabel(card: SpellingCard | undefined): string {
  const status: SpellingStatus = card?.status ?? 'unpracticed';
  switch (status) {
    case 'unpracticed':
      return '未拼写';
    case 'incorrect':
      return '拼写错误';
    case 'correct':
      return '拼写正确';
    case 'mastered':
      return '拼写熟练';
  }
}

function recallNextReviewExportValue(card: RecallCard | undefined): string {
  if (!hasLearnedRecall(card) || !isValidTimestamp(card.fsrs.dueAt)) {
    return '';
  }
  return formatExportTimestamp(card.fsrs.dueAt);
}

function spellingNextReviewExportValue(card: SpellingCard | undefined): string {
  if (!card || card.status === 'unpracticed' || !isValidTimestamp(card.fsrs.dueAt)) {
    return '';
  }
  return formatExportTimestamp(card.fsrs.dueAt);
}

function formatInflections(entry: DictionaryEntry | undefined): string {
  if (!entry || !Array.isArray(entry.inflections) || entry.inflections.length === 0) {
    return '';
  }
  return entry.inflections
    .filter((item) => item.label.trim() && item.form.trim())
    .map((item) => `${item.label.trim()}: ${item.form.trim()}`)
    .join('；');
}

interface ResolvedWordbookEntry {
  readonly wordId: WordId;
  readonly position: number;
  readonly word: string;
  readonly phonetic: string;
  readonly translation: string;
  readonly inflections: string;
  readonly noteText: string;
  readonly noteExamples: string;
  readonly recallStatus: string;
  readonly spellingStatus: string;
  readonly recallNextReviewAt: string;
  readonly spellingNextReviewAt: string;
}

function buildResolvedWordbookEntry(
  wordId: WordId,
  position: number,
  dictionary: DictionaryEntry | undefined,
  customRow: CustomWord | undefined,
  note: WordNote | undefined,
  recallCard: RecallCard | undefined,
  spellingCard: SpellingCard | undefined,
): ResolvedWordbookEntry | null {
  // Never fabricate or guess spelling from WordId when both dictionary and customWords lack this entry.
  const word = dictionary?.word ?? customRow?.word;
  if (typeof word !== 'string' || word.length === 0) {
    return null;
  }
  const custom = visibleCustomWord(dictionary ?? null, customRow);
  const phonetic = custom?.phonetic?.trim() || dictionary?.phonetic?.trim() || '';
  const translation = custom?.translation?.trim() || dictionary?.translation?.trim() || '';
  const inflections = formatInflections(dictionary);
  const noteText = note?.text.trim() ?? '';
  const noteExamples = note
    ? note.examples.map((line) => line.trim()).filter(Boolean).join('\n')
    : '';

  return {
    wordId,
    position,
    word,
    phonetic,
    translation,
    inflections,
    noteText,
    noteExamples,
    recallStatus: recallStatusExportLabel(recallCard),
    spellingStatus: spellingStatusExportLabel(spellingCard),
    recallNextReviewAt: recallNextReviewExportValue(recallCard),
    spellingNextReviewAt: spellingNextReviewExportValue(spellingCard),
  };
}

function extractWordbookCsvCells(
  entry: ResolvedWordbookEntry,
  fields: readonly WordbookExportField[],
): string[] {
  return fields.map((field) => entry[field]);
}

function wordbookCsvHeaders(fields: readonly WordbookExportField[]): string[] {
  return fields.map((field) => WORDBOOK_FIELD_LABELS.get(field) ?? field);
}

const RECALL_RATING_LABELS: Record<RecallRating, string> = {
  Again: '不认识',
  Hard: '模糊',
  Good: '认识',
  Easy: '熟练',
};

const SPELLING_RATING_LABELS: Record<SpellingRating, string> = {
  Again: '拼写错误',
  Hard: '使用提示后正确',
  Good: '无提示正确',
};

const SPELLING_OUTCOME_LABELS: Record<SpellingRating, string> = {
  Again: '拼写错误',
  Hard: '提示后拼对',
  Good: '无提示拼对',
};

const CONSOLIDATION_RATING_LABELS: Record<RecallRating, string> = {
  Again: '巩固 · 不认识',
  Hard: '巩固 · 模糊',
  Good: '巩固 · 认识',
  Easy: '巩固 · 熟练',
};

const SPELLING_PROMPT_LABELS: Record<SpellingPrompt, string> = {
  translation: '中文释义拼写',
  dictation: '英文听写',
};

const SPELLING_SELECTION_LABELS: Record<SpellingSelection, string> = {
  daily: '每日拼写',
  randomLearned: '随机已学',
  unpracticed: '尚未拼写',
  incorrect: '错词练习',
  manual: '手动选词',
};

const LEGACY_SPELLING_MODE_LABELS: Record<SpellingMode, string> = {
  translation: '中文释义拼写',
  dictation: '英文听写',
  randomLearned: '随机已学',
  unpracticed: '尚未拼写',
  incorrect: '错词练习',
  manual: '手动选词',
};

const CONSOLIDATION_SELECTION_LABELS: Record<ConsolidationSelection, string> = {
  new: '今日新学',
  review: '今日复习',
  all: '今日全部单词',
};

function recallTaskDisplayLabel(task: RecallTask, source: ReturnType<typeof recallSource>): string {
  if (source === 'selected') {
    switch (task) {
      case 'new':
        return '自选学习 · 新词';
      case 'review':
        return '自选学习 · 复习';
      case 'earlyReview':
        return '自选学习 · 提前复习';
    }
  }
  if (source === 'earlyReview' || task === 'earlyReview') {
    return '提前复习';
  }
  return task === 'new' ? '日常背诵 · 新词' : '日常背诵 · 复习';
}

function spellingTaskDisplayLabel(record: ExportedSpellingRecord): string {
  if (record.prompt && record.selection) {
    return `${SPELLING_PROMPT_LABELS[record.prompt]} · ${SPELLING_SELECTION_LABELS[record.selection]}`;
  }
  if (record.legacyMode) {
    return LEGACY_SPELLING_MODE_LABELS[record.legacyMode];
  }
  if (record.source === 'daily') return '每日拼写';
  if (record.source === 'selected') return '自主拼写';
  return '';
}

function consolidationTaskDisplayLabel(selection: ConsolidationSelection | null): string {
  if (!selection) return '今日巩固';
  return `今日巩固 · ${CONSOLIDATION_SELECTION_LABELS[selection]}`;
}

function learningRecordsCsvHeaders(includeWordId: boolean): string[] {
  const headers = ['学习日', '记录时间', '学习模块', '单词'];
  if (includeWordId) headers.push('词条标识');
  headers.push(
    '任务或练习类型',
    '原始评分',
    '评分说明',
    '所属词本',
    '答题结果',
    '答题用时（毫秒）',
  );
  return headers;
}

interface UnifiedCsvRecord {
  readonly moduleRank: number;
  readonly studyDate: StudyDate;
  readonly timestamp: Timestamp;
  readonly id: string;
  readonly moduleLabel: string;
  readonly word: string;
  readonly resolvedWord: string | null;
  readonly wordId: WordId;
  readonly taskLabel: string;
  readonly rating: string;
  readonly ratingLabel: string;
  readonly wordbookLabel: string;
  readonly outcome: string;
  readonly durationMs: number | null;
}

function formatUnifiedWordbookCsvLabel(
  sessionScope: 'wordbook' | 'allWordbooks' | null,
  wordbookName: string | null,
): string {
  if (sessionScope === 'allWordbooks') {
    return wordbookName ? `跨词本（起始：${wordbookName}）` : '跨词本复习';
  }
  return wordbookName ?? '';
}

function unifiedRecordToPreviewCells(row: UnifiedCsvRecord, includeWordId: boolean): string[] {
  const cells = [
    neutralizeCsvFormula(row.studyDate),
    neutralizeCsvFormula(formatExportTimestamp(row.timestamp)),
    neutralizeCsvFormula(row.moduleLabel),
    neutralizeCsvFormula(row.word),
  ];
  if (includeWordId) cells.push(neutralizeCsvFormula(row.wordId));
  cells.push(
    neutralizeCsvFormula(row.taskLabel),
    neutralizeCsvFormula(row.rating),
    neutralizeCsvFormula(row.ratingLabel),
    neutralizeCsvFormula(row.wordbookLabel),
    neutralizeCsvFormula(row.outcome),
    formatCsvNumberCell(row.durationMs),
  );
  return cells;
}

function unifiedRecordToCsvLine(row: UnifiedCsvRecord, includeWordId: boolean): string {
  const cells = [
    formatCsvTextCell(row.studyDate),
    formatCsvTextCell(formatExportTimestamp(row.timestamp)),
    formatCsvTextCell(row.moduleLabel),
    formatCsvTextCell(row.word),
  ];
  if (includeWordId) {
    cells.push(formatCsvTextCell(row.wordId));
  }
  cells.push(
    formatCsvTextCell(row.taskLabel),
    formatCsvTextCell(row.rating),
    formatCsvTextCell(row.ratingLabel),
    formatCsvTextCell(row.wordbookLabel),
    formatCsvTextCell(row.outcome),
    formatCsvNumberCell(row.durationMs),
  );
  return cells.join(',');
}

function compareUnifiedRecords(a: UnifiedCsvRecord, b: UnifiedCsvRecord): number {
  return (
    compareStrings(a.studyDate, b.studyDate) ||
    a.timestamp - b.timestamp ||
    a.moduleRank - b.moduleRank ||
    compareStrings(a.id, b.id)
  );
}

export function createExportService(
  database: WordFlowDatabase,
  clock: () => Date = now,
  appVersion: string = appRelease.version,
) {
  function wordbookReadTables(format: WordbookExportFormat, fields: readonly WordbookExportField[]): Table[] {
    const tables: Table[] = [
      database.runtimeState,
      database.wordbooks,
      database.wordbookMembers,
      database.dictionaryImports,
      database.dictionary,
      database.customWords,
    ];
    if (format === 'csv') {
      const set = new Set(fields);
      if (set.has('noteText') || set.has('noteExamples')) {
        tables.push(database.wordNotes);
      }
      if (set.has('recallStatus') || set.has('recallNextReviewAt')) {
        tables.push(database.recallCards);
      }
      if (set.has('spellingStatus') || set.has('spellingNextReviewAt')) {
        tables.push(database.spellingCards);
      }
    }
    return tables;
  }

  async function readWordbookSnapshot(options: WordbookExportOptions) {
    if (typeof options.wordbookId !== 'string' || options.wordbookId.trim().length === 0) {
      throw new ExportError('invalid-input', '请选择要导出的单词本。');
    }
    const format = normalizeWordbookFormat(options.format);
    const fields = format === 'csv' ? normalizeWordbookCsvFields(options.fields) : (['word'] as WordbookExportField[]);
    const previewLimit = normalizePreviewLimit(options.previewLimit);
    const tables = wordbookReadTables(format, fields);

    const fieldSet = new Set(fields);
    const needNotes = format === 'csv' && (fieldSet.has('noteText') || fieldSet.has('noteExamples'));
    const needRecall = format === 'csv' && (fieldSet.has('recallStatus') || fieldSet.has('recallNextReviewAt'));
    const needSpelling = format === 'csv' && (fieldSet.has('spellingStatus') || fieldSet.has('spellingNextReviewAt'));

    return database.transaction('r!', tables, async () => {
      const generation = await readDataGeneration(database);
      if (options.expectedGeneration !== undefined && generation !== options.expectedGeneration) {
        throw new DataGenerationError('generation-changed');
      }

      const book = await database.wordbooks.get(options.wordbookId);
      if (!book) {
        throw new ExportError('wordbook-not-found', '找不到该单词本，可能已在其他页面被删除。');
      }

      const at = +clock();
      const [activeDictImport, members] = await Promise.all([
        database.dictionaryImports.get('builtin'),
        orderedWordbookMembers(database, book.id).toArray(),
      ]);
      const activeVersion = activeDictImport?.activeVersion ?? null;
      const wordIds = members.map((member) => member.wordId);

      // Single consistent snapshot lookup via chunked bulkGet (zero N+1 queries).
      const [dictRows, customRows] = await Promise.all([
        activeVersion
          ? bulkGetChunked(
              (chunk) => database.dictionary.bulkGet(chunk),
              wordIds.map((id) => [activeVersion, id] as [string, WordId]),
            )
          : Promise.resolve<Array<DictionaryEntry | undefined>>(new Array(wordIds.length).fill(undefined)),
        bulkGetChunked((chunk) => database.customWords.bulkGet(chunk), wordIds),
      ]);

      // Classify ALL members strictly from real dictionary / customWords rows.
      const resolvableIndices: number[] = [];
      const unresolvedMembers: Array<{ position: number; wordId: WordId }> = [];
      const unresolvedSampleIds: WordId[] = [];

      for (let i = 0; i < members.length; i++) {
        const spelling = dictRows[i]?.word ?? customRows[i]?.word;
        if (typeof spelling === 'string' && spelling.length > 0) {
          resolvableIndices.push(i);
        } else {
          unresolvedMembers.push({ position: members[i].position, wordId: members[i].wordId });
          if (unresolvedSampleIds.length < MAX_UNRESOLVED_SAMPLES) {
            unresolvedSampleIds.push(members[i].wordId);
          }
        }
      }

      let unresolvedSignature: string | null = null;
      if (unresolvedMembers.length > 0) {
        const uHasher = createSignatureHasher();
        uHasher.fieldString('wordbook-unresolved:v1');
        uHasher.fieldString(book.id);
        uHasher.fieldNumber(unresolvedMembers.length);
        for (let i = 0; i < unresolvedMembers.length; i++) {
          uHasher.fieldNumber(unresolvedMembers[i].position);
          uHasher.fieldString(unresolvedMembers[i].wordId);
        }
        unresolvedSignature = uHasher.digest();
      }

      // Read only selected auxiliary tables for ALL resolvable members (never sliced by previewLimit,
      // and zero reads of unselected private tables or unrelated words).
      const resolvableWordIds = resolvableIndices.map((idx) => members[idx].wordId);
      const [noteRows, recallRows, spellingRows] = await Promise.all([
        needNotes
          ? bulkGetChunked((chunk) => database.wordNotes.bulkGet(chunk), resolvableWordIds)
          : Promise.resolve<Array<WordNote | undefined>>([]),
        needRecall
          ? bulkGetChunked((chunk) => database.recallCards.bulkGet(chunk), resolvableWordIds)
          : Promise.resolve<Array<RecallCard | undefined>>([]),
        needSpelling
          ? bulkGetChunked((chunk) => database.spellingCards.bulkGet(chunk), resolvableWordIds)
          : Promise.resolve<Array<SpellingCard | undefined>>([]),
      ]);

      const resolvedEntries: ResolvedWordbookEntry[] = [];
      for (let j = 0; j < resolvableIndices.length; j++) {
        const idx = resolvableIndices[j];
        const member = members[idx];
        const entry = buildResolvedWordbookEntry(
          member.wordId,
          member.position,
          dictRows[idx],
          customRows[idx],
          needNotes ? noteRows[j] : undefined,
          needRecall ? recallRows[j] : undefined,
          needSpelling ? spellingRows[j] : undefined,
        );
        if (entry) {
          resolvedEntries.push(entry);
        }
      }

      // Compute unambiguous, complete snapshotSignature over ALL members and ALL selected output fields.
      // Intentionally excludes previewLimit and call timestamp `at` so identical business snapshots
      // always match between preview, foreground verification, and full export.
      const hasher = createSignatureHasher();
      hasher.fieldString('wordbook-snapshot:v2');
      hasher.fieldNumber(generation);
      hasher.fieldString(book.id);
      hasher.fieldString(book.name);
      hasher.fieldString(format);
      hasher.fieldStringArray(fields);
      hasher.fieldBoolean(activeVersion !== null);
      hasher.fieldNumber(members.length);
      hasher.fieldNumber(resolvedEntries.length);
      hasher.fieldNumber(unresolvedMembers.length);
      hasher.fieldNullableString(unresolvedSignature);

      for (let i = 0; i < members.length; i++) {
        hasher.fieldNumber(members[i].position);
        hasher.fieldString(members[i].wordId);
      }

      if (format === 'txt') {
        for (let j = 0; j < resolvedEntries.length; j++) {
          hasher.fieldString(resolvedEntries[j].word);
        }
      } else {
        for (let j = 0; j < resolvedEntries.length; j++) {
          const cells = extractWordbookCsvCells(resolvedEntries[j], fields);
          for (let c = 0; c < cells.length; c++) {
            hasher.fieldString(cells[c]);
          }
        }
      }

      return {
        generation,
        snapshotSignature: hasher.digest(),
        at,
        book,
        format,
        fields,
        dictionaryAvailable: activeVersion !== null,
        totalCount: members.length,
        exportableCount: resolvedEntries.length,
        unresolvedCount: unresolvedMembers.length,
        unresolvedSignature,
        unresolvedSampleIds,
        resolvedEntries,
        previewLimit,
      };
    });
  }

  async function previewWordbookExport(
    options: WordbookExportOptions,
  ): Promise<WordbookExportPreview> {
    const snapshot = await readWordbookSnapshot(options);
    const headers = snapshot.format === 'csv' ? wordbookCsvHeaders(snapshot.fields) : ['单词'];
    const previewSlice = snapshot.resolvedEntries.slice(0, snapshot.previewLimit);
    const previewLines = previewSlice.map((entry) => entry.word);
    const previewRows: WordbookExportPreviewRow[] = previewSlice.map((entry) => ({
      wordId: entry.wordId,
      position: entry.position,
      cells:
        snapshot.format === 'csv'
          ? extractWordbookCsvCells(entry, snapshot.fields).map((cell) => neutralizeCsvFormula(cell))
          : [entry.word],
    }));

    return {
      generation: snapshot.generation,
      snapshotSignature: snapshot.snapshotSignature,
      readAt: snapshot.at,
      wordbookId: snapshot.book.id,
      wordbookName: snapshot.book.name,
      format: snapshot.format,
      fields: snapshot.fields,
      headers,
      dictionaryAvailable: snapshot.dictionaryAvailable,
      totalCount: snapshot.totalCount,
      exportableCount: snapshot.exportableCount,
      unresolvedCount: snapshot.unresolvedCount,
      unresolvedSignature: snapshot.unresolvedSignature,
      unresolvedSampleIds: snapshot.unresolvedSampleIds,
      previewLines,
      previewRows,
    };
  }

  async function exportWordbook(
    options: WordbookExportOptions,
    signal?: AbortSignal,
  ): Promise<WordbookExportResult> {
    checkAborted(signal);
    const snapshot = await readWordbookSnapshot(options);
    checkAborted(signal);

    if (snapshot.totalCount === 0) {
      throw new ExportError('empty-export', '该单词本暂无词条，无法导出。');
    }
    if (
      options.includeResolvableOnly === true &&
      options.expectedUnresolvedSignature !== undefined &&
      options.expectedUnresolvedSignature !== snapshot.unresolvedSignature
    ) {
      throw new ExportError(
        'unresolved-changed',
        '无法解析的词条范围已发生变化，请重新核对最新预览后再确认导出。',
      );
    }
    if (snapshot.unresolvedCount > 0 && options.includeResolvableOnly !== true) {
      throw new ExportError(
        'unresolved-words',
        `有 ${snapshot.unresolvedCount} 个词条无法解析。请先确认本地词典可用，或明确勾选「仅导出可解析词条」。`,
      );
    }
    if (snapshot.exportableCount === 0) {
      throw new ExportError('empty-export', '没有可解析的词条可供导出。');
    }

    // Format outside the IndexedDB transaction; yield periodically for large books to keep UI responsive.
    let content: string;
    if (snapshot.format === 'txt') {
      const lines: string[] = new Array(snapshot.resolvedEntries.length);
      for (let i = 0; i < snapshot.resolvedEntries.length; i++) {
        if (i > 0 && i % FORMAT_YIELD_CHUNK === 0) {
          checkAborted(signal);
          await yieldToMain();
        }
        lines[i] = snapshot.resolvedEntries[i].word;
      }
      content = lines.join('\n');
    } else {
      const rows: string[] = new Array(snapshot.resolvedEntries.length + 1);
      rows[0] = formatCsvHeaderRow(wordbookCsvHeaders(snapshot.fields));
      for (let i = 0; i < snapshot.resolvedEntries.length; i++) {
        if (i > 0 && i % FORMAT_YIELD_CHUNK === 0) {
          checkAborted(signal);
          await yieldToMain();
        }
        const cells = extractWordbookCsvCells(snapshot.resolvedEntries[i], snapshot.fields);
        rows[i + 1] = cells.map((cell) => formatCsvTextCell(cell)).join(',');
      }
      content = UTF8_BOM + rows.join(CSV_LINE_ENDING);
    }
    checkAborted(signal);

    const filename = buildWordbookExportFilename(snapshot.book.name, snapshot.format, snapshot.at);
    const mimeType = mimeTypeForFormat(snapshot.format);
    return {
      generation: snapshot.generation,
      snapshotSignature: snapshot.snapshotSignature,
      exportedAt: snapshot.at,
      wordbookId: snapshot.book.id,
      wordbookName: snapshot.book.name,
      format: snapshot.format,
      fields: snapshot.fields,
      filename,
      mimeType,
      content,
      byteLength: measureUtf8Bytes(content),
      totalCount: snapshot.totalCount,
      exportedCount: snapshot.resolvedEntries.length,
      skippedUnresolvedCount: snapshot.unresolvedCount,
      unresolvedSignature: snapshot.unresolvedSignature,
      partial: snapshot.unresolvedCount > 0,
    };
  }

  async function readLearningRecordsSnapshot(options: LearningRecordsExportOptions) {
    const format = normalizeLearningRecordFormat(options.format);
    const modules = normalizeLearningRecordModules(options.modules);
    const datePreset = normalizeDatePreset(options.datePreset);
    const includeWordId = Boolean(options.includeWordId);
    const previewLimit = normalizePreviewLimit(options.previewLimit);

    if (datePreset === 'custom') {
      // Fail fast on invalid custom dates before touching IndexedDB.
      resolveDateRange('custom', '2000-01-01', options.from, options.through);
    }

    const moduleSet = new Set(modules);
    const tables: Table[] = [
      database.runtimeState,
      database.settings,
      database.wordbooks,
      database.dictionaryImports,
      database.dictionary,
      database.customWords,
    ];
    if (moduleSet.has('recall')) {
      tables.push(database.recallReviews);
    }
    if (moduleSet.has('spelling')) {
      tables.push(database.spellingReviews);
    }
    if (moduleSet.has('recall') || moduleSet.has('spelling')) {
      tables.push(database.learningSessions);
    }
    if (moduleSet.has('consolidation')) {
      tables.push(database.consolidationRatings, database.consolidationSessions);
    }

    return database.transaction('r!', tables, async () => {
      const generation = await readDataGeneration(database);
      if (options.expectedGeneration !== undefined && generation !== options.expectedGeneration) {
        throw new DataGenerationError('generation-changed');
      }

      const [settings, activeDictImport, wordbooks] = await Promise.all([
        readAppSettings(database),
        database.dictionaryImports.get('builtin'),
        database.wordbooks.toArray(),
      ]);

      const atDate = clock();
      const at = +atDate;
      const currentStudyDate = studyDateAt(atDate, settings.dayBoundaryMinutes);
      const { from, through } = resolveDateRange(datePreset, currentStudyDate, options.from, options.through);
      const activeVersion = activeDictImport?.activeVersion ?? null;

      // Query persisted review/rating tables using the existing studyDate index when bounded.
      const readByDate = <Row>(
        table: {
          toArray(): Promise<Row[]>;
          where(index: string): {
            between(lower: string, upper: string, includeLower: boolean, includeUpper: boolean): {
              toArray(): Promise<Row[]>;
            };
          };
        },
      ): Promise<Row[]> =>
        from !== null && through !== null
          ? table.where('studyDate').between(from, through, true, true).toArray()
          : table.toArray();

      const [recallRows, spellingRows, consolidationRows] = await Promise.all([
        moduleSet.has('recall')
          ? readByDate<RecallReview>(database.recallReviews)
          : Promise.resolve<RecallReview[]>([]),
        moduleSet.has('spelling')
          ? readByDate<SpellingReview>(database.spellingReviews)
          : Promise.resolve<SpellingReview[]>([]),
        moduleSet.has('consolidation')
          ? readByDate<ConsolidationRating>(database.consolidationRatings)
          : Promise.resolve<ConsolidationRating[]>([]),
      ]);

      const learningSessionIds = new Set<string>();
      const consolidationSessionIds = new Set<string>();
      const uniqueWordIds = new Set<WordId>();

      for (const row of recallRows) {
        learningSessionIds.add(row.sessionId);
        uniqueWordIds.add(row.wordId);
      }
      for (const row of spellingRows) {
        learningSessionIds.add(row.sessionId);
        uniqueWordIds.add(row.wordId);
      }
      for (const row of consolidationRows) {
        consolidationSessionIds.add(row.sessionId);
        uniqueWordIds.add(row.wordId);
      }

      const learningSessionIdList = [...learningSessionIds];
      const consolidationSessionIdList = [...consolidationSessionIds];
      const wordIdList = [...uniqueWordIds];

      const [learningSessionRows, consolidationSessionRows, dictRows, customRows] = await Promise.all([
        learningSessionIdList.length > 0
          ? bulkGetChunked((chunk) => database.learningSessions.bulkGet(chunk), learningSessionIdList)
          : Promise.resolve<Array<LearningSession | undefined>>([]),
        consolidationSessionIdList.length > 0
          ? bulkGetChunked(
              (chunk) => database.consolidationSessions.bulkGet(chunk),
              consolidationSessionIdList,
            )
          : Promise.resolve<Array<ConsolidationSession | undefined>>([]),
        activeVersion && wordIdList.length > 0
          ? bulkGetChunked(
              (chunk) => database.dictionary.bulkGet(chunk),
              wordIdList.map((id) => [activeVersion, id] as [string, WordId]),
            )
          : Promise.resolve<Array<DictionaryEntry | undefined>>([]),
        wordIdList.length > 0
          ? bulkGetChunked((chunk) => database.customWords.bulkGet(chunk), wordIdList)
          : Promise.resolve<Array<CustomWord | undefined>>([]),
      ]);

      const wordbookMap = new Map<WordbookId, Wordbook>(wordbooks.map((book) => [book.id, book]));
      const learningSessionMap = new Map<string, LearningSession>();
      for (let i = 0; i < learningSessionIdList.length; i++) {
        const session = learningSessionRows[i];
        if (session) learningSessionMap.set(learningSessionIdList[i], session);
      }
      const consolidationSessionMap = new Map<string, ConsolidationSession>();
      for (let i = 0; i < consolidationSessionIdList.length; i++) {
        const session = consolidationSessionRows[i];
        if (session) consolidationSessionMap.set(consolidationSessionIdList[i], session);
      }

      // Resolve word spellings strictly from dictionary or customWords; unresolvable -> null.
      const resolvedWordMap = new Map<WordId, string | null>();
      for (let i = 0; i < wordIdList.length; i++) {
        const spelling = dictRows[i]?.word ?? customRows[i]?.word ?? null;
        resolvedWordMap.set(wordIdList[i], spelling && spelling.length > 0 ? spelling : null);
      }

      return {
        generation,
        at,
        currentStudyDate,
        format,
        modules,
        datePreset,
        from,
        through,
        includeWordId,
        previewLimit,
        activeVersion,
        recallRows,
        spellingRows,
        consolidationRows,
        wordbookMap,
        learningSessionMap,
        consolidationSessionMap,
        resolvedWordMap,
      };
    });
  }

  function materializeLearningRecords(
    snapshot: Awaited<ReturnType<typeof readLearningRecordsSnapshot>>,
  ) {
    const recallRecords: ExportedRecallRecord[] = [];
    const spellingRecords: ExportedSpellingRecord[] = [];
    const consolidationRecords: ExportedConsolidationRecord[] = [];
    const unified: UnifiedCsvRecord[] = [];
    let unresolvedWordCount = 0;

    for (const row of snapshot.recallRows) {
      const word = snapshot.resolvedWordMap.get(row.wordId) ?? null;
      if (word === null) unresolvedWordCount++;

      const session = snapshot.learningSessionMap.get(row.sessionId);
      const validSession = session && session.mode === 'recall' ? session : null;
      const wordbookId = validSession ? validSession.wordbookId : null;
      const wordbookName =
        wordbookId !== null ? (snapshot.wordbookMap.get(wordbookId)?.name ?? null) : null;
      const source = recallSource(row.sessionId, row.task);
      const ratingLabel = RECALL_RATING_LABELS[row.rating];

      const record: ExportedRecallRecord = {
        id: row.id,
        wordId: row.wordId,
        word,
        studyDate: row.studyDate,
        reviewedAt: row.reviewedAt,
        reviewedAtIso: safeIsoTimestamp(row.reviewedAt),
        task: row.task,
        source,
        rating: row.rating,
        ratingLabel,
        sessionId: row.sessionId,
        sessionScope: validSession ? validSession.scope : null,
        wordbookId,
        wordbookName,
        // Never fabricate per-item duration from session averages.
        durationMs: null,
      };
      recallRecords.push(record);

      unified.push({
        moduleRank: 0,
        studyDate: row.studyDate,
        timestamp: row.reviewedAt,
        id: row.id,
        moduleLabel: '背诵',
        word: word ?? '',
        resolvedWord: word,
        wordId: row.wordId,
        taskLabel: recallTaskDisplayLabel(row.task, source),
        rating: row.rating,
        ratingLabel,
        wordbookLabel: formatUnifiedWordbookCsvLabel(record.sessionScope, wordbookName),
        outcome: '',
        durationMs: null,
      });
    }

    for (const row of snapshot.spellingRows) {
      const word = snapshot.resolvedWordMap.get(row.wordId) ?? null;
      if (word === null) unresolvedWordCount++;

      const session = snapshot.learningSessionMap.get(row.sessionId);
      const validSession = session && session.mode === 'spelling' ? session : null;
      const wordbookId = validSession ? validSession.wordbookId : null;
      const wordbookName =
        wordbookId !== null ? (snapshot.wordbookMap.get(wordbookId)?.name ?? null) : null;
      const ratingLabel = SPELLING_RATING_LABELS[row.rating];
      const outcome = SPELLING_OUTCOME_LABELS[row.rating];
      const request = validSession?.spelling?.request ?? null;
      const submission = row.submission;
      const durationMs =
        submission && Number.isSafeInteger(submission.activeDurationMs) && submission.activeDurationMs >= 0
          ? submission.activeDurationMs
          : null;

      // Never export submission.answer (user's typed spelling input).
      const record: ExportedSpellingRecord = {
        id: row.id,
        wordId: row.wordId,
        word,
        studyDate: row.studyDate,
        reviewedAt: row.reviewedAt,
        reviewedAtIso: safeIsoTimestamp(row.reviewedAt),
        rating: row.rating,
        ratingLabel,
        outcome,
        prompt: request ? request.prompt : null,
        selection: request ? request.selection : null,
        legacyMode: validSession ? validSession.spellingMode : null,
        source: submission ? submission.source : null,
        hintsUsedCount: submission ? submission.hintsUsed.length : null,
        hintsUsed: submission ? [...submission.hintsUsed] : null,
        durationMs,
        sessionId: row.sessionId,
        sessionScope: validSession ? validSession.scope : null,
        wordbookId,
        wordbookName,
      };
      spellingRecords.push(record);

      unified.push({
        moduleRank: 1,
        studyDate: row.studyDate,
        timestamp: row.reviewedAt,
        id: row.id,
        moduleLabel: '拼写',
        word: word ?? '',
        resolvedWord: word,
        wordId: row.wordId,
        taskLabel: spellingTaskDisplayLabel(record),
        rating: row.rating,
        ratingLabel,
        wordbookLabel: formatUnifiedWordbookCsvLabel(record.sessionScope, wordbookName),
        outcome,
        durationMs,
      });
    }

    for (const row of snapshot.consolidationRows) {
      const word = snapshot.resolvedWordMap.get(row.wordId) ?? null;
      if (word === null) unresolvedWordCount++;

      const session = snapshot.consolidationSessionMap.get(row.sessionId) ?? null;
      const wordbookId = session ? session.wordbookId : null;
      const wordbookName =
        wordbookId !== null ? (snapshot.wordbookMap.get(wordbookId)?.name ?? null) : null;
      const ratingLabel = CONSOLIDATION_RATING_LABELS[row.rating];
      const durationMs =
        Number.isSafeInteger(row.activeDurationMs) && row.activeDurationMs >= 0
          ? row.activeDurationMs
          : 0;

      const record: ExportedConsolidationRecord = {
        id: row.id,
        wordId: row.wordId,
        word,
        studyDate: row.studyDate,
        ratedAt: row.ratedAt,
        ratedAtIso: safeIsoTimestamp(row.ratedAt),
        rating: row.rating,
        ratingLabel,
        position: row.position,
        durationMs,
        sessionId: row.sessionId,
        sessionStudyDate: session ? session.studyDate : null,
        selection: session ? session.selection : null,
        order: session ? session.order : null,
        wordbookId,
        wordbookName,
      };
      consolidationRecords.push(record);

      unified.push({
        moduleRank: 2,
        studyDate: row.studyDate,
        timestamp: row.ratedAt,
        id: row.id,
        moduleLabel: '今日巩固',
        word: word ?? '',
        resolvedWord: word,
        wordId: row.wordId,
        taskLabel: consolidationTaskDisplayLabel(record.selection),
        rating: row.rating,
        ratingLabel,
        wordbookLabel: wordbookName ?? '',
        outcome: '',
        durationMs,
      });
    }

    // Deterministic, reproducible sorting across all modules.
    recallRecords.sort(
      (a, b) =>
        compareStrings(a.studyDate, b.studyDate) ||
        a.reviewedAt - b.reviewedAt ||
        compareStrings(a.id, b.id),
    );
    spellingRecords.sort(
      (a, b) =>
        compareStrings(a.studyDate, b.studyDate) ||
        a.reviewedAt - b.reviewedAt ||
        compareStrings(a.id, b.id),
    );
    consolidationRecords.sort(
      (a, b) =>
        compareStrings(a.studyDate, b.studyDate) ||
        a.ratedAt - b.ratedAt ||
        compareStrings(a.id, b.id),
    );
    unified.sort(compareUnifiedRecords);

    // Format-specific, unambiguous structured snapshotSignature covering ALL actual output fields.
    // JSON-only metadata does not spuriously invalidate CSV files, and call timestamps do not
    // cause identical business snapshots to diverge.
    const hasher = createSignatureHasher();
    hasher.fieldString('learning-records-snapshot:v2');
    hasher.fieldNumber(snapshot.generation);
    hasher.fieldString(snapshot.format);
    hasher.fieldStringArray(snapshot.modules);
    hasher.fieldString(snapshot.datePreset);
    hasher.fieldNullableString(snapshot.from);
    hasher.fieldNullableString(snapshot.through);
    hasher.fieldNumber(recallRecords.length);
    hasher.fieldNumber(spellingRecords.length);
    hasher.fieldNumber(consolidationRecords.length);
    hasher.fieldNumber(unresolvedWordCount);

    if (snapshot.format === 'csv') {
      hasher.fieldBoolean(snapshot.includeWordId);
      hasher.fieldStringArray(learningRecordsCsvHeaders(snapshot.includeWordId));
      for (let i = 0; i < unified.length; i++) {
        const row = unified[i];
        hasher.fieldNumber(row.moduleRank);
        hasher.fieldString(row.id);
        hasher.fieldString(row.studyDate);
        hasher.fieldNumber(row.timestamp);
        hasher.fieldString(formatExportTimestamp(row.timestamp));
        hasher.fieldString(row.moduleLabel);
        hasher.fieldString(row.wordId);
        hasher.fieldNullableString(row.resolvedWord);
        hasher.fieldString(row.taskLabel);
        hasher.fieldString(row.rating);
        hasher.fieldString(row.ratingLabel);
        hasher.fieldString(row.wordbookLabel);
        hasher.fieldString(row.outcome);
        hasher.fieldNumber(row.durationMs);
      }
    } else {
      hasher.fieldString(LEARNING_RECORDS_EXPORT_FORMAT);
      hasher.fieldNumber(LEARNING_RECORDS_EXPORT_VERSION);
      hasher.fieldString(appVersion);
      hasher.fieldString(EXPORT_NON_BACKUP_NOTICE);

      hasher.fieldNumber(recallRecords.length);
      for (let i = 0; i < recallRecords.length; i++) {
        const r = recallRecords[i];
        hasher.fieldString(r.id);
        hasher.fieldString(r.wordId);
        hasher.fieldNullableString(r.word);
        hasher.fieldString(r.studyDate);
        hasher.fieldNumber(r.reviewedAt);
        hasher.fieldString(r.reviewedAtIso);
        hasher.fieldString(r.task);
        hasher.fieldString(r.source);
        hasher.fieldString(r.rating);
        hasher.fieldString(r.ratingLabel);
        hasher.fieldString(r.sessionId);
        hasher.fieldNullableString(r.sessionScope);
        hasher.fieldNullableString(r.wordbookId);
        hasher.fieldNullableString(r.wordbookName);
        hasher.fieldNumber(r.durationMs);
      }

      hasher.fieldNumber(spellingRecords.length);
      for (let i = 0; i < spellingRecords.length; i++) {
        const s = spellingRecords[i];
        hasher.fieldString(s.id);
        hasher.fieldString(s.wordId);
        hasher.fieldNullableString(s.word);
        hasher.fieldString(s.studyDate);
        hasher.fieldNumber(s.reviewedAt);
        hasher.fieldString(s.reviewedAtIso);
        hasher.fieldString(s.rating);
        hasher.fieldString(s.ratingLabel);
        hasher.fieldString(s.outcome);
        hasher.fieldNullableString(s.prompt);
        hasher.fieldNullableString(s.selection);
        hasher.fieldNullableString(s.legacyMode);
        hasher.fieldNullableString(s.source);
        hasher.fieldNumber(s.hintsUsedCount);
        hasher.fieldStringArray(s.hintsUsed);
        hasher.fieldNumber(s.durationMs);
        hasher.fieldString(s.sessionId);
        hasher.fieldNullableString(s.sessionScope);
        hasher.fieldNullableString(s.wordbookId);
        hasher.fieldNullableString(s.wordbookName);
      }

      hasher.fieldNumber(consolidationRecords.length);
      for (let i = 0; i < consolidationRecords.length; i++) {
        const c = consolidationRecords[i];
        hasher.fieldString(c.id);
        hasher.fieldString(c.wordId);
        hasher.fieldNullableString(c.word);
        hasher.fieldString(c.studyDate);
        hasher.fieldNumber(c.ratedAt);
        hasher.fieldString(c.ratedAtIso);
        hasher.fieldString(c.rating);
        hasher.fieldString(c.ratingLabel);
        hasher.fieldNumber(c.position);
        hasher.fieldNumber(c.durationMs);
        hasher.fieldString(c.sessionId);
        hasher.fieldNullableString(c.sessionStudyDate);
        hasher.fieldNullableString(c.selection);
        hasher.fieldNullableString(c.order);
        hasher.fieldNullableString(c.wordbookId);
        hasher.fieldNullableString(c.wordbookName);
      }
    }

    return {
      snapshotSignature: hasher.digest(),
      counts: {
        recall: recallRecords.length,
        spelling: spellingRecords.length,
        consolidation: consolidationRecords.length,
      },
      totalRecords: unified.length,
      unresolvedWordCount,
      recallRecords,
      spellingRecords,
      consolidationRecords,
      unified,
    };
  }

  function buildJsonDocument(
    snapshot: Awaited<ReturnType<typeof readLearningRecordsSnapshot>>,
    data: ReturnType<typeof materializeLearningRecords>,
    recall: readonly ExportedRecallRecord[],
    spelling: readonly ExportedSpellingRecord[],
    consolidation: readonly ExportedConsolidationRecord[],
  ): LearningRecordsJsonDocument {
    return {
      format: LEARNING_RECORDS_EXPORT_FORMAT,
      formatVersion: LEARNING_RECORDS_EXPORT_VERSION,
      exportedAt: snapshot.at,
      exportedAtIso: safeIsoTimestamp(snapshot.at),
      appVersion,
      notice: EXPORT_NON_BACKUP_NOTICE,
      filter: {
        modules: snapshot.modules,
        datePreset: snapshot.datePreset,
        from: snapshot.from,
        through: snapshot.through,
      },
      summary: {
        totalRecords: data.totalRecords,
        unresolvedWordCount: data.unresolvedWordCount,
        counts: data.counts,
      },
      records: {
        recall,
        spelling,
        consolidation,
      },
    };
  }

  async function previewLearningRecordsExport(
    options: LearningRecordsExportOptions,
  ): Promise<LearningRecordsExportPreview> {
    const snapshot = await readLearningRecordsSnapshot(options);
    const data = materializeLearningRecords(snapshot);
    const headers = learningRecordsCsvHeaders(snapshot.includeWordId);
    const previewSlice = data.unified.slice(0, snapshot.previewLimit);
    const previewRows = previewSlice.map((row) =>
      unifiedRecordToPreviewCells(row, snapshot.includeWordId),
    );

    let previewJson: string | null = null;
    if (snapshot.format === 'json' && data.totalRecords > 0) {
      // Pick up to previewLimit representative records matching the unified chronological order.
      const recallPreview: ExportedRecallRecord[] = [];
      const spellingPreview: ExportedSpellingRecord[] = [];
      const consolidationPreview: ExportedConsolidationRecord[] = [];
      const recallById = new Map(data.recallRecords.map((item) => [item.id, item]));
      const spellingById = new Map(data.spellingRecords.map((item) => [item.id, item]));
      const consolidationById = new Map(data.consolidationRecords.map((item) => [item.id, item]));

      for (const item of previewSlice) {
        if (item.moduleRank === 0) {
          const found = recallById.get(item.id);
          if (found) recallPreview.push(found);
        } else if (item.moduleRank === 1) {
          const found = spellingById.get(item.id);
          if (found) spellingPreview.push(found);
        } else {
          const found = consolidationById.get(item.id);
          if (found) consolidationPreview.push(found);
        }
      }
      previewJson = JSON.stringify(
        buildJsonDocument(snapshot, data, recallPreview, spellingPreview, consolidationPreview),
        null,
        2,
      );
    }

    return {
      generation: snapshot.generation,
      snapshotSignature: data.snapshotSignature,
      readAt: snapshot.at,
      currentStudyDate: snapshot.currentStudyDate,
      format: snapshot.format,
      modules: snapshot.modules,
      datePreset: snapshot.datePreset,
      from: snapshot.from,
      through: snapshot.through,
      includeWordId: snapshot.includeWordId,
      headers,
      totalRecords: data.totalRecords,
      unresolvedWordCount: data.unresolvedWordCount,
      counts: data.counts,
      previewRows,
      previewJson,
    };
  }

  async function exportLearningRecords(
    options: LearningRecordsExportOptions,
    signal?: AbortSignal,
  ): Promise<LearningRecordsExportResult> {
    checkAborted(signal);
    const snapshot = await readLearningRecordsSnapshot(options);
    checkAborted(signal);
    const data = materializeLearningRecords(snapshot);

    if (data.totalRecords === 0) {
      throw new ExportError('empty-export', '所选范围内暂无学习记录，无法导出。');
    }

    let content: string;
    if (snapshot.format === 'csv') {
      const lines: string[] = new Array(data.unified.length + 1);
      lines[0] = formatCsvHeaderRow(learningRecordsCsvHeaders(snapshot.includeWordId));
      for (let i = 0; i < data.unified.length; i++) {
        if (i > 0 && i % FORMAT_YIELD_CHUNK === 0) {
          checkAborted(signal);
          await yieldToMain();
        }
        lines[i + 1] = unifiedRecordToCsvLine(data.unified[i], snapshot.includeWordId);
      }
      content = UTF8_BOM + lines.join(CSV_LINE_ENDING);
    } else {
      checkAborted(signal);
      const doc = buildJsonDocument(
        snapshot,
        data,
        data.recallRecords,
        data.spellingRecords,
        data.consolidationRecords,
      );
      content = JSON.stringify(doc, null, 2);
    }
    checkAborted(signal);

    const filename = buildLearningRecordsExportFilename(
      snapshot.format,
      snapshot.modules,
      snapshot.datePreset,
      snapshot.from,
      snapshot.through,
      snapshot.at,
    );
    const mimeType = mimeTypeForFormat(snapshot.format);

    return {
      generation: snapshot.generation,
      snapshotSignature: data.snapshotSignature,
      exportedAt: snapshot.at,
      format: snapshot.format,
      modules: snapshot.modules,
      datePreset: snapshot.datePreset,
      from: snapshot.from,
      through: snapshot.through,
      includeWordId: snapshot.includeWordId,
      filename,
      mimeType,
      content,
      byteLength: measureUtf8Bytes(content),
      totalRecords: data.totalRecords,
      unresolvedWordCount: data.unresolvedWordCount,
      counts: data.counts,
    };
  }

  return {
    previewWordbookExport,
    exportWordbook,
    previewLearningRecordsExport,
    exportLearningRecords,
  };
}

const defaultExportService = createExportService(db);
export const {
  previewWordbookExport,
  exportWordbook,
  previewLearningRecordsExport,
  exportLearningRecords,
} = defaultExportService;
