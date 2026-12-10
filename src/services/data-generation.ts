import type { Table } from 'dexie';
import type { WordFlowDatabase } from '../db/database';
import { db } from '../db/instance';

export type DataGeneration = number;

export class DataGenerationError extends Error {
  constructor(readonly code: 'generation-changed' | 'generation-unavailable') {
    super(code === 'generation-changed'
      ? '数据已恢复，旧操作未执行。请重新打开页面并核对当前数据。'
      : '无法确认本地数据代次。请关闭旧版 WordFlow 页面，更新后重试。');
    this.name = 'DataGenerationError';
  }
}

export async function readDataGeneration(database: WordFlowDatabase): Promise<DataGeneration> {
  const row = await database.runtimeState.get('generation');
  if (!row || !Number.isSafeInteger(row.value) || row.value < 0) throw new DataGenerationError('generation-unavailable');
  return row.value;
}

export function getDataGeneration() {
  return readDataGeneration(db);
}

export function subscribeDatabaseBlocked(listener: () => void) {
  db.on('blocked', listener);
  return () => db.on('blocked').unsubscribe(listener);
}

/** Pass the generation captured when the intent or its source state was formed. */
export function runDataWrite<T>(database: WordFlowDatabase, generation: DataGeneration, tables: readonly Table[],
    work: () => Promise<T>): Promise<T> {
  return database.transaction('rw!', [database.runtimeState, ...tables], async () => {
    if (await readDataGeneration(database) !== generation) throw new DataGenerationError('generation-changed');
    return work();
  });
}
