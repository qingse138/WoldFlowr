import type { IndexableType, Table } from 'dexie';

/** Read through the primary index in bounded batches inside the caller's snapshot. */
export async function scanStatisticsRows<Row, Key, Insert>(
  table: Table<Row, Key, Insert>,
  keyOf: (row: Row) => IndexableType,
  visit: (row: Row) => void,
) {
  const batchSize = 1_000;
  let rows = await table.limit(batchSize).toArray();
  while (rows.length > 0) {
    rows.forEach(visit);
    if (rows.length < batchSize) return;
    rows = await table.where(':id').above(keyOf(rows[rows.length - 1])).limit(batchSize).toArray();
  }
}
