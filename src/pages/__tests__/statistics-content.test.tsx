// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it } from 'vitest';
import { db } from '../../db/instance';
import { readStatisticsSnapshot } from '../../services/statistics-data';
import { StatisticsContent } from '../StatisticsContent';
import { resetDb } from './helpers';

afterEach(cleanup);

it('renders actual zeroes in gaps and unknown historical time separately, including paged dates', async () => {
  await resetDb();
  const at = new Date(2028, 1, 29, 13);
  await db.recallReviews.add({ id: 'orphan', studyDate: '2028-01-01', wordId: 'word:v1:alpha',
    reviewedAt: +at, sessionId: 'legacy', task: 'new', rating: 'Good' });
  const data = await readStatisticsSnapshot(db, 'all', () => at);
  const user = userEvent.setup();
  render(<StatisticsContent data={data} />);

  const time = screen.getByRole('table', { name: '每日有效时长' });
  expect(within(time).getByRole('row', { name: /^2028-02-29 / }).textContent).toBe('2028-02-290秒0秒');
  const earlier = screen.getByRole('button', { name: '更早日期' });
  for (let page = 0; page < 4; page++) await user.click(earlier);
  expect(within(time).getByRole('row', { name: /^2028-01-01 / }).textContent).toBe('2028-01-01未知0秒');
  const counts = screen.getByRole('table', { name: '每日学习数量' });
  const first = within(counts).getByRole('row', { name: /^2028-01-01 / });
  expect(within(first).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['1', '0', '0']);
  expect((earlier as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getAllByText('暂无数据', { exact: true })).toHaveLength(2);
});
