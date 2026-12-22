import type { DataGeneration } from '../services/data-generation';
import type {
  LearningScope,
  RecallRating,
  RecallTask,
  SpellingMode,
  SpellingRating,
  StudyDate,
  Timestamp,
  WordbookId,
  WordId,
} from './index';
import type { ConsolidationOrder, ConsolidationSelection } from './consolidation';
import type { SpellingHintKind, SpellingPrompt, SpellingSelection } from './spelling';
import type { RecallSource } from '../lib/recall-policy';

export type ExportMimeType =
  | 'text/plain;charset=utf-8'
  | 'text/csv;charset=utf-8'
  | 'application/json;charset=utf-8';

export type WordbookExportFormat = 'txt' | 'csv';

export type WordbookExportField =
  | 'word'
  | 'phonetic'
  | 'translation'
  | 'inflections'
  | 'noteText'
  | 'noteExamples'
  | 'recallStatus'
  | 'spellingStatus'
  | 'recallNextReviewAt'
  | 'spellingNextReviewAt';

export interface WordbookExportFieldMeta {
  readonly id: WordbookExportField;
  readonly label: string;
  readonly required: boolean;
  readonly defaultEnabled: boolean;
  readonly isPrivate: boolean;
}

export interface WordbookExportOptions {
  readonly wordbookId: WordbookId;
  readonly format: WordbookExportFormat;
  /** Applicable to CSV; 'word' is always included first. Defaults to ['word', 'phonetic', 'translation']. */
  readonly fields?: readonly WordbookExportField[];
  /**
   * Must be explicitly set to true by the user to export only resolvable members
   * when one or more members cannot be resolved from builtin dictionary or custom words.
   */
  readonly includeResolvableOnly?: boolean;
  /**
   * Optional exact signature of the unresolved member set authorized by the user during preview.
   * When includeResolvableOnly is true and the current unresolved member set differs,
   * exportWordbook throws ExportError('unresolved-changed') instead of silently exporting.
   */
  readonly expectedUnresolvedSignature?: string;
  /** Maximum representative preview rows (preview only, 1–20, default 5). */
  readonly previewLimit?: number;
  /** Optional caller generation; throws DataGenerationError('generation-changed') on mismatch. */
  readonly expectedGeneration?: DataGeneration;
}

export interface WordbookExportPreviewRow {
  readonly wordId: WordId;
  readonly position: number;
  readonly cells: readonly string[];
}

export interface WordbookExportPreview {
  readonly generation: DataGeneration;
  readonly snapshotSignature: string;
  readonly readAt: Timestamp;
  readonly wordbookId: WordbookId;
  readonly wordbookName: string;
  readonly format: WordbookExportFormat;
  readonly fields: readonly WordbookExportField[];
  readonly headers: readonly string[];
  readonly dictionaryAvailable: boolean;
  readonly totalCount: number;
  readonly exportableCount: number;
  readonly unresolvedCount: number;
  /** Exact deterministic signature over all unresolved (position, wordId) members, or null when unresolvedCount === 0. */
  readonly unresolvedSignature: string | null;
  readonly unresolvedSampleIds: readonly WordId[];
  readonly previewLines: readonly string[];
  readonly previewRows: readonly WordbookExportPreviewRow[];
}

export interface WordbookExportResult {
  readonly generation: DataGeneration;
  readonly snapshotSignature: string;
  readonly exportedAt: Timestamp;
  readonly wordbookId: WordbookId;
  readonly wordbookName: string;
  readonly format: WordbookExportFormat;
  readonly fields: readonly WordbookExportField[];
  readonly filename: string;
  readonly mimeType: ExportMimeType;
  readonly content: string;
  readonly byteLength: number;
  readonly totalCount: number;
  readonly exportedCount: number;
  readonly skippedUnresolvedCount: number;
  readonly unresolvedSignature: string | null;
  readonly partial: boolean;
}

export type LearningRecordModule = 'recall' | 'spelling' | 'consolidation';
export type LearningRecordsExportFormat = 'csv' | 'json';
export type LearningRecordDatePreset = 'all' | '7d' | '30d' | 'custom';

export interface LearningRecordsExportOptions {
  readonly format: LearningRecordsExportFormat;
  readonly modules: readonly LearningRecordModule[];
  readonly datePreset: LearningRecordDatePreset;
  /** Required when datePreset === 'custom' (inclusive YYYY-MM-DD). */
  readonly from?: StudyDate;
  /** Required when datePreset === 'custom' (inclusive YYYY-MM-DD). */
  readonly through?: StudyDate;
  /** Optional CSV column for raw WordId (default false). */
  readonly includeWordId?: boolean;
  /** Maximum representative preview rows (preview only, 1–20, default 5). */
  readonly previewLimit?: number;
  /** Optional caller generation; throws DataGenerationError('generation-changed') on mismatch. */
  readonly expectedGeneration?: DataGeneration;
}

export interface LearningRecordCounts {
  readonly recall: number;
  readonly spelling: number;
  readonly consolidation: number;
}

export interface ExportedRecallRecord {
  readonly id: string;
  readonly wordId: WordId;
  readonly word: string | null;
  readonly studyDate: StudyDate;
  readonly reviewedAt: Timestamp;
  readonly reviewedAtIso: string;
  readonly task: RecallTask;
  readonly source: RecallSource;
  readonly rating: RecallRating;
  readonly ratingLabel: string;
  readonly sessionId: string;
  readonly sessionScope: LearningScope | null;
  readonly wordbookId: WordbookId | null;
  readonly wordbookName: string | null;
  readonly durationMs: null;
}

export interface ExportedSpellingRecord {
  readonly id: string;
  readonly wordId: WordId;
  readonly word: string | null;
  readonly studyDate: StudyDate;
  readonly reviewedAt: Timestamp;
  readonly reviewedAtIso: string;
  readonly rating: SpellingRating;
  readonly ratingLabel: string;
  readonly outcome: string;
  readonly prompt: SpellingPrompt | null;
  readonly selection: SpellingSelection | null;
  readonly legacyMode: SpellingMode | null;
  readonly source: 'daily' | 'selected' | null;
  readonly hintsUsedCount: number | null;
  readonly hintsUsed: readonly SpellingHintKind[] | null;
  readonly durationMs: number | null;
  readonly sessionId: string;
  readonly sessionScope: LearningScope | null;
  readonly wordbookId: WordbookId | null;
  readonly wordbookName: string | null;
}

export interface ExportedConsolidationRecord {
  readonly id: string;
  readonly wordId: WordId;
  readonly word: string | null;
  readonly studyDate: StudyDate;
  readonly ratedAt: Timestamp;
  readonly ratedAtIso: string;
  readonly rating: RecallRating;
  readonly ratingLabel: string;
  readonly position: number;
  readonly durationMs: number;
  readonly sessionId: string;
  readonly sessionStudyDate: StudyDate | null;
  readonly selection: ConsolidationSelection | null;
  readonly order: ConsolidationOrder | null;
  readonly wordbookId: WordbookId | null;
  readonly wordbookName: string | null;
}

export interface LearningRecordsJsonDocument {
  readonly format: 'wordflow-learning-records';
  readonly formatVersion: 1;
  readonly exportedAt: Timestamp;
  readonly exportedAtIso: string;
  readonly appVersion: string;
  readonly notice: string;
  readonly filter: {
    readonly modules: readonly LearningRecordModule[];
    readonly datePreset: LearningRecordDatePreset;
    readonly from: StudyDate | null;
    readonly through: StudyDate | null;
  };
  readonly summary: {
    readonly totalRecords: number;
    readonly unresolvedWordCount: number;
    readonly counts: LearningRecordCounts;
  };
  readonly records: {
    readonly recall: readonly ExportedRecallRecord[];
    readonly spelling: readonly ExportedSpellingRecord[];
    readonly consolidation: readonly ExportedConsolidationRecord[];
  };
}

export interface LearningRecordsExportPreview {
  readonly generation: DataGeneration;
  readonly snapshotSignature: string;
  readonly readAt: Timestamp;
  readonly currentStudyDate: StudyDate;
  readonly format: LearningRecordsExportFormat;
  readonly modules: readonly LearningRecordModule[];
  readonly datePreset: LearningRecordDatePreset;
  readonly from: StudyDate | null;
  readonly through: StudyDate | null;
  readonly includeWordId: boolean;
  readonly headers: readonly string[];
  readonly totalRecords: number;
  readonly unresolvedWordCount: number;
  readonly counts: LearningRecordCounts;
  readonly previewRows: readonly (readonly string[])[];
  readonly previewJson: string | null;
}

export interface LearningRecordsExportResult {
  readonly generation: DataGeneration;
  readonly snapshotSignature: string;
  readonly exportedAt: Timestamp;
  readonly format: LearningRecordsExportFormat;
  readonly modules: readonly LearningRecordModule[];
  readonly datePreset: LearningRecordDatePreset;
  readonly from: StudyDate | null;
  readonly through: StudyDate | null;
  readonly includeWordId: boolean;
  readonly filename: string;
  readonly mimeType: ExportMimeType;
  readonly content: string;
  readonly byteLength: number;
  readonly totalRecords: number;
  readonly unresolvedWordCount: number;
  readonly counts: LearningRecordCounts;
}
