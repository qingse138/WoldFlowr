import type { WordFlowDatabase } from '../db/database';
import { db } from '../db/instance';
import { runDataWrite, type DataGeneration } from './data-generation';
import { now } from '../lib/clock';
import type { WordbookId, WordId } from '../types';
import { complete } from './recall-checkpoint';
import { requireWordbook } from './wordbook-data';

export interface RecallResetPreview {
  wordbookId: WordbookId;
  wordIds: WordId[];
  affected: Array<{ wordId: WordId; wordbookIds: WordbookId[] }>;
  missing: WordId[];
  unchanged: number;
  pendingItems: number;
  confirmation: string;
}

type ConfirmedRecallReset = Pick<RecallResetPreview, 'wordbookId' | 'wordIds' | 'confirmation'> & { confirmed: true };

export class RecallResetError extends Error {
  constructor(readonly code: 'confirmation-required' | 'preview-changed') {
    super(code);
    this.name = 'RecallResetError';
  }
}

async function readResetSnapshot(database: WordFlowDatabase, wordbookId: WordbookId, wordIds: WordId[]) {
  await requireWordbook(database, wordbookId);
  const members = await database.wordbookMembers.bulkGet(wordIds.map(wordId => [wordbookId, wordId]));
  const present = wordIds.filter((_, i) => members[i]);
  const missing = wordIds.filter((_, i) => !members[i]);
  const cards = (await database.recallCards.bulkGet(present)).filter(card => card !== undefined);
  const ids = cards.map(card => card.wordId);
  const affected = ids.map(wordId => ({ wordId, wordbookIds: [] as WordbookId[] }));
  const checkpoints = [];
  if (ids.length) {
    const byWord = new Map(affected.map(row => [row.wordId, row]));
    const [liveBookIds, memberships, active] = await Promise.all([
      database.wordbooks.toCollection().primaryKeys(), database.wordbookMembers.where('wordId').anyOf(ids).toArray(),
      database.learningSessions.where('[mode+scope+status]').anyOf(
        ['recall', 'wordbook', 'active'], ['recall', 'allWordbooks', 'active'],
      ).toArray(),
    ]);
    const liveBooks = new Set(liveBookIds);
    for (const member of memberships) {
      if (liveBooks.has(member.wordbookId)) byWord.get(member.wordId)?.wordbookIds.push(member.wordbookId);
    }
    for (const row of affected) row.wordbookIds.sort();
    for (const session of active) {
      if (session.mode !== 'recall') continue;
      const pending = session.queue.slice(session.position);
      const kept = pending.filter(item => !byWord.has(item.wordId));
      if (kept.length < pending.length) checkpoints.push({ session, pending, kept });
    }
    checkpoints.sort((a, b) => a.session.id.localeCompare(b.session.id));
  }

  const preview: RecallResetPreview = { wordbookId, wordIds, affected, missing, unchanged: present.length - ids.length,
    pendingItems: checkpoints.reduce((total, row) => total + row.pending.length - row.kept.length, 0),
    confirmation: JSON.stringify([wordbookId, wordIds, missing, affected, cards,
      checkpoints.map(({ session, pending }) => [session.id, session.position, pending])]) };
  return { preview, checkpoints };
}

export function createRecallResetService(database: WordFlowDatabase, clock = now) {
  const tables = [database.wordbooks, database.wordbookMembers, database.recallCards, database.learningSessions];

  function previewRecallReset(wordbookId: WordbookId, wordIds: readonly WordId[]): Promise<RecallResetPreview> {
    const selection = [...new Set(wordIds)];
    return database.transaction('r', tables, async () => (await readResetSnapshot(database, wordbookId, selection)).preview);
  }

  async function resetWordRecall(input: ConfirmedRecallReset, generation: DataGeneration = 0): Promise<{ reset: number; removedPending: number }> {
    if (!input || input.confirmed !== true || !input.confirmation) throw new RecallResetError('confirmation-required');
    const { wordbookId, confirmation } = input;
    const selection = [...new Set(input.wordIds)];
    return runDataWrite(database, generation, tables, async () => {
      const { preview, checkpoints } = await readResetSnapshot(database, wordbookId, selection);
      if (confirmation !== preview.confirmation) throw new RecallResetError('preview-changed');
      const at = clock();
      const affectedIds = preview.affected.map(row => row.wordId);
      await database.recallCards.bulkDelete(affectedIds);
      if (checkpoints.length) {
        await database.learningSessions.bulkPut(checkpoints.map(({ session, kept }) => {
          const updated = { ...session, queue: [...session.queue.slice(0, session.position), ...kept], updatedAt: +at };
          return kept.length ? updated : complete(updated, at);
        }));
      }
      return { reset: affectedIds.length, removedPending: preview.pendingItems };
    });
  }

  return { previewRecallReset, resetWordRecall };
}

export const { previewRecallReset, resetWordRecall } = createRecallResetService(db);
