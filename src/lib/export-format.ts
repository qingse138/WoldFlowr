import type {
  ExportMimeType,
  LearningRecordDatePreset,
  LearningRecordModule,
  LearningRecordsExportFormat,
  WordbookExportFormat,
} from '../types/export';
import type { StudyDate, Timestamp } from '../types';

export const UTF8_BOM = '\uFEFF';
export const CSV_LINE_ENDING = '\r\n';

/**
 * Matches spreadsheet formula triggers:
 * - Direct leading tab, carriage return, or newline
 * - Leading =, +, -, or @ (even after any ASCII/Unicode whitespace or BOM/control characters)
 */
const DANGEROUS_FORMULA_PREFIX = /^(?:[\t\r\n]|[\s\u0000-\u001f\u00a0\ufeff]*[=+\-@])/u;

/**
 * RFC 4180 quote check: commas, quotes, CR/LF, or leading/trailing whitespace
 * (quoting leading/trailing whitespace prevents spreadsheet parsers from silently trimming it).
 */
const NEEDS_CSV_QUOTING = /[",\r\n]|^\s|\s$/u;

const ILLEGAL_FILENAME_CHARS = /[<>:"/\\|?*\u0000-\u001f\u007f]/gu;
const WINDOWS_RESERVED_BASENAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/iu;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * Format an epoch millisecond timestamp into local `YYYY-MM-DD HH:mm:ss`.
 * Returns empty string for null, undefined, or invalid timestamps.
 */
export function formatExportTimestamp(ts: Timestamp | null | undefined): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || !Number.isSafeInteger(ts)) {
    return '';
  }
  const date = new Date(ts);
  if (!Number.isFinite(date.getTime())) {
    return '';
  }
  return [
    `${String(date.getFullYear()).padStart(4, '0')}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`,
    `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`,
  ].join(' ');
}

/** Format an epoch millisecond timestamp into a filename-safe local stamp `YYYYMMDD-HHmmss`. */
export function formatFilenameTimestamp(ts: Timestamp): string {
  const date = new Date(ts);
  if (!Number.isFinite(date.getTime())) {
    return '00000000-000000';
  }
  return `${String(date.getFullYear()).padStart(4, '0')}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}-${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`;
}

/**
 * Apply spreadsheet formula injection mitigation to an untrusted text value without
 * deleting any characters from the original text.
 */
export function neutralizeCsvFormula(value: string): string {
  if (value.length === 0) return '';
  return DANGEROUS_FORMULA_PREFIX.test(value) ? `'${value}` : value;
}

/**
 * Standard RFC 4180 field escaping (no formula prefixing — use formatCsvTextCell for untrusted text).
 */
export function escapeCsvField(value: string): string {
  if (value.length === 0) return '';
  if (!NEEDS_CSV_QUOTING.test(value)) return value;
  return `"${value.replace(/"/gu, '""')}"`;
}

/**
 * Serialize an untrusted text column for CSV:
 * 1. Neutralizes spreadsheet formula prefixes (`=`, `+`, `-`, `@`, tab, CR, LF, or leading whitespace + trigger)
 *    by prepending a single quote (`'`) while preserving all original user text.
 * 2. Applies RFC 4180 escaping so commas, double quotes, CRLF/LF, tabs, Unicode/Emoji, and edge spaces survive intact.
 */
export function formatCsvTextCell(value: string | null | undefined): string {
  if (value === null || value === undefined || value.length === 0) {
    return '';
  }
  return escapeCsvField(neutralizeCsvFormula(value));
}

/**
 * Serialize a trusted numeric column (non-negative finite numbers such as durationMs)
 * without adding a quote prefix so spreadsheets preserve numeric column type.
 */
export function formatCsvNumberCell(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return '';
  }
  return String(value);
}

/** Serialize a CSV header row (static trusted labels). */
export function formatCsvHeaderRow(headers: readonly string[]): string {
  return headers.map((header) => escapeCsvField(header)).join(',');
}

/**
 * Sanitize an arbitrary string (such as a wordbook name) into a cross-platform safe
 * single filename segment (no path separators, control chars, Windows reserved names,
 * trailing dots/spaces, or surrogate-pair truncation).
 */
export function sanitizeFilenameSegment(raw: string, fallback = 'wordbook', maxCodePoints = 40): string {
  const normalized = raw.normalize('NFC');
  let cleaned = normalized
    .replace(ILLEGAL_FILENAME_CHARS, '_')
    .replace(/\.{2,}/gu, '_')
    .replace(/\s+/gu, '_')
    .replace(/_+/gu, '_')
    .replace(/^[._]+|[._]+$/gu, '');

  const codePoints = Array.from(cleaned);
  if (codePoints.length > maxCodePoints) {
    cleaned = codePoints.slice(0, maxCodePoints).join('').replace(/^[._]+|[._]+$/gu, '');
  }

  if (!cleaned) {
    return fallback;
  }
  if (WINDOWS_RESERVED_BASENAME.test(cleaned)) {
    return `${fallback}-${cleaned}`;
  }
  return cleaned;
}

export function mimeTypeForFormat(format: WordbookExportFormat | LearningRecordsExportFormat): ExportMimeType {
  switch (format) {
    case 'txt':
      return 'text/plain;charset=utf-8';
    case 'csv':
      return 'text/csv;charset=utf-8';
    case 'json':
      return 'application/json;charset=utf-8';
  }
}

export function buildWordbookExportFilename(
  wordbookName: string,
  format: WordbookExportFormat,
  exportedAt: Timestamp,
): string {
  const safeBook = sanitizeFilenameSegment(wordbookName, 'wordbook', 36);
  const stamp = formatFilenameTimestamp(exportedAt);
  return `wordflow-wordbook-${safeBook}-${stamp}.${format}`;
}

export function buildLearningRecordsExportFilename(
  format: LearningRecordsExportFormat,
  modules: readonly LearningRecordModule[],
  datePreset: LearningRecordDatePreset,
  from: StudyDate | null,
  through: StudyDate | null,
  exportedAt: Timestamp,
): string {
  const moduleTag = modules.length === 3 ? 'all' : modules.join('-');
  const rangeTag =
    datePreset === 'custom' && from && through
      ? `${from}-to-${through}`
      : datePreset;
  const stamp = formatFilenameTimestamp(exportedAt);
  return `wordflow-learning-records-${moduleTag}-${rangeTag}-${stamp}.${format}`;
}

export function measureUtf8Bytes(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.floor(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Deterministic, unambiguous length-prefixed 64-bit structured hasher for snapshot change detection
 * (non-cryptographic). Distinct field boundaries and types cannot collide even when user text
 * contains pipes, newlines, NULs, quotes, or arbitrary Unicode.
 */
export function createSignatureHasher() {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;

  const mixCode = (code: number) => {
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code + 0x9e3779b9 + (h2 << 6) + (h2 >>> 2);
    h2 = Math.imul(h2, 0x85ebca6b);
  };

  const mixRaw = (text: string) => {
    for (let i = 0; i < text.length; i++) {
      mixCode(text.charCodeAt(i));
    }
  };

  const mixTagLen = (tag: number, len: number) => {
    mixCode(tag);
    mixCode(len & 0xffff);
    mixCode((len >>> 16) & 0xffff);
  };

  const fieldString = (value: string) => {
    mixTagLen(0x53, value.length); // 'S'
    mixRaw(value);
  };

  const fieldNullableString = (value: string | null | undefined) => {
    if (value === null || value === undefined) {
      mixTagLen(0x4e, 0); // 'N'
      return;
    }
    fieldString(value);
  };

  const fieldNumber = (value: number | null | undefined) => {
    if (value === null || value === undefined || !Number.isFinite(value)) {
      mixTagLen(0x4e, 0); // 'N'
      return;
    }
    const text = String(value);
    mixTagLen(0x44, text.length); // 'D'
    mixRaw(text);
  };

  const fieldBoolean = (value: boolean) => {
    mixTagLen(0x42, value ? 1 : 0); // 'B'
  };

  const fieldStringArray = (values: readonly string[] | null | undefined) => {
    if (values === null || values === undefined) {
      mixTagLen(0x4e, 0); // 'N'
      return;
    }
    mixTagLen(0x41, values.length); // 'A'
    for (let i = 0; i < values.length; i++) {
      fieldString(values[i]);
    }
  };

  return {
    update: fieldString,
    fieldString,
    fieldNullableString,
    fieldNumber,
    fieldBoolean,
    fieldStringArray,
    digest(): string {
      return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
    },
  };
}
