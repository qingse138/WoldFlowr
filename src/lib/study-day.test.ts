import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { studyDateAt } from './study-day';

describe('device-local study date', () => {
  it.each([
    ['2027-01-01T03:59:59.999', '2026-12-31'], ['2027-01-01T04:00:00', '2027-01-01'],
    ['2028-03-01T03:00:00', '2028-02-29'], ['2027-03-01T03:00:00', '2027-02-28'],
  ])('%s belongs to %s', (input, day) => expect(studyDateAt(new Date(input))).toBe(day));

  it('uses the device zone through both DST transitions, including a repeated or missing cutoff', () => {
    // A fresh process sets TZ before Date initializes, including on Windows.
    const cases: Array<[string, number, string]> = [
      ['2026-03-08T07:59:59Z', 240, '2026-03-07'], ['2026-03-08T08:00:00Z', 240, '2026-03-08'],
      ['2026-11-01T08:59:59Z', 240, '2026-10-31'], ['2026-11-01T09:00:00Z', 240, '2026-11-01'],
      ['2026-11-01T05:29:59Z', 90, '2026-10-31'], ['2026-11-01T06:10:00Z', 90, '2026-11-01'],
      ['2026-03-08T07:29:59Z', 150, '2026-03-07'], ['2026-03-08T07:30:00Z', 150, '2026-03-08'],
    ];
    const source = `import { studyDateAt } from './src/lib/study-day.ts';
      console.log(JSON.stringify(${JSON.stringify(cases)}.map(([at,b]) => studyDateAt(new Date(at), b))))`;
    const result = execFileSync(process.execPath, ['--input-type=module', '-e', source], {
      encoding: 'utf8', env: { ...process.env, TZ: 'America/New_York' },
    });
    expect(JSON.parse(result)).toEqual(cases.map(([, , day]) => day));
  });
});
