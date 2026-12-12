import type { IndexableType, Table } from 'dexie';

export const statisticsBatchSize = 1_000;

/** Read through the primary index in bounded batches inside the caller's snapshot. */
export async function scanStatisticsRows<Row, Key, Insert>(
  table: Table<Row, Key, Insert>,
  keyOf: (row: Row) => IndexableType,
  visit: (row: Row) => void,
) {
  let rows = await table.limit(statisticsBatchSize).toArray();
  while (rows.length > 0) {
    rows.forEach(visit);
    if (rows.length < statisticsBatchSize) return;
    rows = await table.where(':id').above(keyOf(rows[rows.length - 1])).limit(statisticsBatchSize).toArray();
  }
}
