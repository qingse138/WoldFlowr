// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it } from 'vitest';
import { db } from '../../db/instance';
import { readStatisticsSnapshot } from '../../services/statistics-data';
import { StatisticsContent } from '../StatisticsContent';
import { resetDb } from './helpers';

afterEach(cleanup);

it('renders actual zeroes in gaps and unknown historical time separately, including paged dates', async () => {
  await resetDb();
  const at = new Date(2028, 1, 29, 13);
  await db.recallReviews.add({
    id: 'orphan',
    studyDate: '2028-01-01',
    wordId: 'word:v1:alpha',
    reviewedAt: +at,
    sessionId: 'legacy',
    task: 'new',
    rating: 'Good',
  });
  const data = await readStatisticsSnapshot(db, 'all', () => at);
  const user = userEvent.setup();
  render(
    <MemoryRouter>
      <StatisticsContent data={data} />
    </MemoryRouter>,
  );

  // Overview must NOT render redundant backend-style daily tables.
  expect(screen.queryByRole('table', { name: '每日有效时长' })).toBeNull();
  expect(screen.queryByRole('table', { name: '每日学习数量' })).toBeNull();

  // Open Detailed Records subview to verify gap zeroes and unknown historical duration.
  const entries = within(screen.getByRole('navigation', { name: '统计详情分类' }));
  await user.click(entries.getByRole('button', { name: /^详细记录/ }));
  const time = screen.getByRole('table', { name: '每日有效时长' });
  expect(within(time).getByRole('row', { name: /^2028-02-29 / }).textContent).toBe('2028-02-290秒0秒');
  const earlier = screen.getByRole('button', { name: '更早日期' });
  for (let page = 0; page < 4; page++) await user.click(earlier);
  expect(within(time).getByRole('row', { name: /^2028-01-01 / }).textContent).toBe('2028-01-01未知0秒');
  const counts = screen.getByRole('table', { name: '每日学习数量' });
  const first = within(counts).getByRole('row', { name: /^2028-01-01 / });
  expect(within(first).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['1', '0', '0']);
  expect((earlier as HTMLButtonElement).disabled).toBe(true);

  // Spelling tab shows exact "暂无数据" when unscored (never fake 0%).
  await user.click(screen.getByRole('radio', { name: '拼写' }));
  expect(screen.getByText('暂无数据', { exact: true })).toBeTruthy();

  // Return to overview and verify trend chart on paged 2028-01-01 (page offset preserved).
  await user.click(screen.getByRole('button', { name: /返回统计总览/ }));
  const trend = within(screen.getByRole('region', { name: '学习趋势' }));
  await user.click(trend.getByRole('button', { name: '2028-01-01 新学 1 词' }));
  expect(trend.getByText(/新学 1 词 · 复习 0 词 · 拼写 0 词 · 时长 未知/)).toBeTruthy();
  await user.click(trend.getByRole('radio', { name: '时长' }));
  expect(trend.getByRole('button', { name: '2028-01-01 时长 未知' }).getAttribute('aria-pressed')).toBe('true');

  // Open Forecast subview and verify 7-day / 30-day exact table rows.
  await user.click(screen.getByRole('button', { name: /复习预测/ }));
  await user.click(screen.getByRole('button', { name: /查看精确逐日预测表/ }));
  const forecast = within(screen.getByRole('table', { name: '每日待复习预测' }));
  expect(forecast.getAllByRole('row')).toHaveLength(8);
  await user.click(screen.getByRole('radio', { name: '未来 30 天' }));
  expect(forecast.getAllByRole('row')).toHaveLength(31);

  // Open Cumulative History subview and verify lifetime spelling also shows "暂无数据".
  await user.click(screen.getByRole('button', { name: /返回统计总览/ }));
  await user.click(screen.getByRole('button', { name: /累计学习历史/ }));
  expect(screen.getByText('暂无数据', { exact: true })).toBeTruthy();
});
