import { describe, expect, it } from 'vitest';
import { parseCsv } from './csv';

describe('parseCsv', () => {
  it('handles the UTF-8 BOM, RFC quotes, embedded CRLF, and trailing empty cells', () => {
    const csv = '\uFEFFword,definition,tag\r\nalpha,"a ""quote"", then\r\na new line",\r\nbeta,,';
    expect([...parseCsv(csv)]).toEqual([
      ['word', 'definition', 'tag'],
      ['alpha', 'a "quote", then\r\na new line', ''],
      ['beta', '', ''],
    ]);
  });

  it('supports carriage returns, blank records, and alternate delimiters', () => {
    expect([...parseCsv('alpha;"be;ta"\r\rgamma;', ';')]).toEqual([
      ['alpha', 'be;ta'],
      [''],
      ['gamma', ''],
    ]);
    expect([...parseCsv('\uFEFF')]).toEqual([]);
  });

  it.each(['alpha,"beta', 'alpha,be"ta', 'alpha,"beta"text'])('rejects malformed quotation (%s)', (csv) => {
    expect(() => [...parseCsv(csv)]).toThrow(SyntaxError);
  });
});
