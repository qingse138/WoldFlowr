import { describe, expect, it } from 'vitest';
import { parseCsv } from './csv';
import {
  buildLearningRecordsExportFilename,
  buildWordbookExportFilename,
  CSV_LINE_ENDING,
  formatByteSize,
  formatCsvHeaderRow,
  formatCsvNumberCell,
  formatCsvTextCell,
  formatExportTimestamp,
  mimeTypeForFormat,
  neutralizeCsvFormula,
  sanitizeFilenameSegment,
  UTF8_BOM,
} from './export-format';

describe('export-format pure utilities', () => {
  it('preserves commas, quotes, CRLF/LF, multiline notes, Chinese, Unicode/Emoji, tabs, and edge spaces in CSV', () => {
    const samples = [
      'hello, world',
      'say "hi" to everyone',
      'line1\nline2\r\nline3',
      '中文释义，含引号"测试"与Emoji 🎯📘',
      '  leading and trailing spaces  ',
      'middle\ttab',
      'x'.repeat(2000),
      '',
    ];

    const header = formatCsvHeaderRow(['键', '字段']);
    const body = samples.map((value, idx) =>
      [formatCsvTextCell(`row-${idx}`), formatCsvTextCell(value)].join(','),
    );
    const csv = UTF8_BOM + [header, ...body].join(CSV_LINE_ENDING);

    expect(csv.startsWith('\uFEFF')).toBe(true);
    const parsed = [...parseCsv(csv)];
    expect(parsed).toHaveLength(samples.length + 1);
    expect(parsed[0]).toEqual(['键', '字段']);

    for (let i = 0; i < samples.length; i++) {
      expect(parsed[i + 1]).toEqual([`row-${i}`, samples[i]]);
    }
  });

  it('neutralizes CSV formula injection payloads without deleting original user text', () => {
    const dangerous = [
      '=SUM(A1:A2)',
      '+1+1',
      '-2+3',
      '@SUM(1,2)',
      '\t=1+1',
      '\tregular-tab-start',
      '\n=cmd',
      '\r\n+cmd',
      '   =HYPERLINK("http://example.com")',
      '\u00a0  -10',
      ' \t@cmd|" /C calc"!A0',
      '=1+1, "quoted"\nsecond line',
    ];

    for (const raw of dangerous) {
      const neutralized = neutralizeCsvFormula(raw);
      expect(neutralized).toBe(`'${raw}`);
      const serialized = formatCsvTextCell(raw);
      const [parsedRow] = [...parseCsv(serialized)];
      expect(parsedRow).toEqual([`'${raw}`]);
    }

    // Safe text values remain untouched.
    expect(neutralizeCsvFormula('normal text')).toBe('normal text');
    expect(neutralizeCsvFormula('a=b+c-d@e')).toBe('a=b+c-d@e');
    expect(neutralizeCsvFormula('12345')).toBe('12345');
  });

  it('keeps numeric CSV cells unquoted and pure numeric while returning empty for null/invalid', () => {
    expect(formatCsvNumberCell(0)).toBe('0');
    expect(formatCsvNumberCell(1250)).toBe('1250');
    expect(formatCsvNumberCell(60000)).toBe('60000');
    expect(formatCsvNumberCell(null)).toBe('');
    expect(formatCsvNumberCell(undefined)).toBe('');
    expect(formatCsvNumberCell(Number.NaN)).toBe('');
    expect(formatCsvNumberCell(-5)).toBe('');
  });

  it('sanitizes filenames against path traversal, illegal chars, reserved Windows names, control chars, and emoji truncation', () => {
    expect(sanitizeFilenameSegment('../../etc/passwd')).not.toContain('/');
    expect(sanitizeFilenameSegment('../../etc/passwd')).not.toContain('..');
    expect(sanitizeFilenameSegment('a<b>c:d"e/f\\g|h?i*j\u0000\u001f')).toBe('a_b_c_d_e_f_g_h_i_j');
    expect(sanitizeFilenameSegment('CON')).toBe('wordbook-CON');
    expect(sanitizeFilenameSegment('nul.txt')).toBe('wordbook-nul.txt');
    expect(sanitizeFilenameSegment('LPT9')).toBe('wordbook-LPT9');
    expect(sanitizeFilenameSegment('   ...   ')).toBe('wordbook');

    // Truncates by Unicode code point without splitting surrogate pairs.
    const longEmojiName = '🎯'.repeat(60);
    const sanitizedEmoji = sanitizeFilenameSegment(longEmojiName, 'wordbook', 10);
    expect(Array.from(sanitizedEmoji)).toHaveLength(10);
    expect(sanitizedEmoji).toBe('🎯'.repeat(10));

    const ts = new Date(2028, 1, 15, 14, 5, 9).getTime();
    expect(buildWordbookExportFilename('考研核心/词表', 'csv', ts)).toBe(
      'wordflow-wordbook-考研核心_词表-20280215-140509.csv',
    );
    expect(buildWordbookExportFilename('CON', 'txt', ts)).toBe(
      'wordflow-wordbook-wordbook-CON-20280215-140509.txt',
    );
    expect(
      buildLearningRecordsExportFilename('json', ['recall', 'spelling', 'consolidation'], 'all', null, null, ts),
    ).toBe('wordflow-learning-records-all-all-20280215-140509.json');
    expect(
      buildLearningRecordsExportFilename('csv', ['recall'], 'custom', '2028-02-01', '2028-02-15', ts),
    ).toBe('wordflow-learning-records-recall-2028-02-01-to-2028-02-15-20280215-140509.csv');
  });

  it('matches MIME types, timestamp formatting, and byte-size formatting accurately', () => {
    expect(mimeTypeForFormat('txt')).toBe('text/plain;charset=utf-8');
    expect(mimeTypeForFormat('csv')).toBe('text/csv;charset=utf-8');
    expect(mimeTypeForFormat('json')).toBe('application/json;charset=utf-8');
    expect(formatExportTimestamp(null)).toBe('');
    expect(formatExportTimestamp(undefined)).toBe('');
    expect(formatExportTimestamp(Number.NaN)).toBe('');
    expect(formatExportTimestamp(new Date(2028, 1, 15, 9, 4, 3).getTime())).toBe('2028-02-15 09:04:03');
    expect(formatByteSize(512)).toBe('512 B');
    expect(formatByteSize(2048)).toBe('2.0 KB');
  });
});
