import type { WordFlowDatabase } from '../db/database';
import { db } from '../db/instance';
import { trackAppWrite } from '../lib/app-writes';
import { createWordId, getWordSpelling } from '../lib/word-identity';
import { DataGenerationError, readDataGeneration, runDataWrite, type DataGeneration } from './data-generation';
import { now } from '../lib/clock';
import type { WordbookMember, WordbookId, WordId } from '../types';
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

export interface SingleRecallPreview {
  wordId: WordId;
  generation: DataGeneration;
  hasCard: boolean;
  wordbooks: Array<{ id: WordbookId; name: string }>;
  pendingItems: number;
  affectedSessions: number;
  confirmation: Readonly<{ kind: 'single-recall' }>;
}

type SingleInput = Pick<SingleRecallPreview, 'wordId' | 'generation' | 'confirmation'> & { confirmed: true };

function validateTarget(id: WordId, generation: DataGeneration) {
  if (!Number.isSafeInteger(generation) || generation < 0 || typeof id !== 'string' ||
      !getWordSpelling(id).trim() || createWordId(getWordSpelling(id)) !== id) {
    throw new RecallResetError('invalid-input');
  }
}

export class RecallResetError extends Error {
  constructor(readonly code: 'invalid-input' | 'no-card' | 'confirmation-required' | 'preview-changed') {
    super(code);
    this.name = 'RecallResetError';
  }
}

async function readBookSnapshot(database: WordFlowDatabase, wordbookId: WordbookId, wordIds: WordId[]) {
  await requireWordbook(database, wordbookId);
  const members = await database.wordbookMembers.bulkGet(wordIds.map(wordId => [wordbookId, wordId]));
  const present = wordIds.filter((_, i) => members[i]);
  const missing = wordIds.filter((_, i) => !members[i]);
  const snapshot = await readResetSnapshot(database, present);
  const { affected, cards, checkpoints, pendingItems } = snapshot;
  const preview: RecallResetPreview = { wordbookId, wordIds, affected, missing, unchanged: present.length - cards.length,
    pendingItems, confirmation: JSON.stringify([wordbookId, wordIds, missing, affected, cards,
      checkpoints.map(({ session, pending }) => [session.id, session.position, pending])]) };
  return { preview, snapshot };
}

async function readResetSnapshot(database: WordFlowDatabase, present: WordId[]) {
  const cards = (await database.recallCards.bulkGet(present)).filter(card => card !== undefined);
  const ids = cards.map(card => card.wordId);
  const affected = ids.map(wordId => ({ wordId, wordbookIds: [] as WordbookId[] }));
  const checkpoints = [];
  const shared: WordbookMember[] = [];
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
      if (!liveBooks.has(member.wordbookId)) continue;
      shared.push(member);
      byWord.get(member.wordId)?.wordbookIds.push(member.wordbookId);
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

  return { affected, cards, checkpoints, shared,
    pendingItems: checkpoints.reduce((total, row) => total + row.pending.length - row.kept.length, 0) };
}

type Snapshot = Awaited<ReturnType<typeof readResetSnapshot>>;

export function createRecallResetService(database: WordFlowDatabase, clock = now) {
  const tables = [database.wordbooks, database.wordbookMembers, database.recallCards, database.learningSessions];

  function previewRecallReset(wordbookId: WordbookId, wordIds: readonly WordId[]): Promise<RecallResetPreview> {
    const selection = [...new Set(wordIds)];
    return database.transaction('r', tables, async () => (await readBookSnapshot(database, wordbookId, selection)).preview);
  }

  async function resetWordRecall(input: ConfirmedRecallReset, generation: DataGeneration = 0): Promise<{ reset: number; removedPending: number }> {
    if (!input || input.confirmed !== true || !input.confirmation) throw new RecallResetError('confirmation-required');
    const { wordbookId, confirmation } = input;
    const selection = [...new Set(input.wordIds)];
    return runDataWrite(database, generation, tables, async () => {
      const { preview, snapshot } = await readBookSnapshot(database, wordbookId, selection);
      if (confirmation !== preview.confirmation) throw new RecallResetError('preview-changed');
      return applyReset(snapshot);
    });
  }

  async function applyReset(snapshot: Snapshot) {
    const { checkpoints } = snapshot;
    const at = clock();
    const affectedIds = snapshot.affected.map(row => row.wordId);
    await database.recallCards.bulkDelete(affectedIds);
    if (checkpoints.length) {
      await database.learningSessions.bulkPut(checkpoints.map(({ session, kept }) => {
        const updated = { ...session, queue: [...session.queue.slice(0, session.position), ...kept], updatedAt: +at };
        return kept.length ? updated : complete(updated, at);
      }));
    }
    return { reset: affectedIds.length, removedPending: snapshot.pendingItems };
  }

  // A capability lives only as long as its preview. Never trust caller-edited display fields.
  const issued = new WeakMap<SingleRecallPreview['confirmation'], string>();
  const singleTables = [...tables, database.recallReviews];

  async function readSingle(wordId: WordId, generation: DataGeneration) {
    const snapshot = await readResetSnapshot(database, [wordId]);
    const books = await database.wordbooks.bulkGet(snapshot.affected[0]?.wordbookIds ?? []);
    const wordbooks = books.flatMap(book => book ? [{ id: book.id, name: book.name }] : []);
    // A reset and re-learning can recreate identical card values within one millisecond.
    const reviews = await database.recallReviews.where('[wordId+reviewedAt]').between(
      [wordId, -Infinity], [wordId, Infinity]).count();
    const signature = JSON.stringify([wordId, generation, snapshot.cards, reviews, wordbooks,
      snapshot.shared, snapshot.checkpoints.map(row => row.session)]);
    return { snapshot, wordbooks, signature };
  }

  async function previewSingleRecallReset(wordId: WordId, expected: DataGeneration): Promise<SingleRecallPreview> {
    validateTarget(wordId, expected);
    return database.transaction('r', [...singleTables, database.runtimeState], async () => {
      const generation = await readDataGeneration(database);
      if (generation !== expected) throw new DataGenerationError('generation-changed');
      const { snapshot, wordbooks, signature } = await readSingle(wordId, generation);
      const confirmation = Object.freeze({ kind: 'single-recall' } as const);
      issued.set(confirmation, signature);
      return { wordId, generation, wordbooks, hasCard: snapshot.cards.length === 1,
        pendingItems: snapshot.pendingItems, affectedSessions: snapshot.checkpoints.length, confirmation };
    });
  }

  const resetSingleRecall = trackAppWrite(async (input: SingleInput) => {
    if (!input || typeof input !== 'object' || 'wordIds' in input || 'wordbookId' in input || 'source' in input) {
      throw new RecallResetError('invalid-input');
    }
    const { wordId, generation, confirmation, confirmed } = input;
    validateTarget(wordId, generation);
    return runDataWrite(database, generation, singleTables, async () => {
      const original = issued.get(confirmation);
      if (confirmed !== true || !original) throw new RecallResetError('confirmation-required');
      const { snapshot, signature } = await readSingle(wordId, generation);
      if (signature !== original) throw new RecallResetError('preview-changed');
      if (!snapshot.cards.length) throw new RecallResetError('no-card');
      return applyReset(snapshot);
    });
  });

  return { previewRecallReset, resetWordRecall, previewSingleRecallReset, resetSingleRecall };
}

export const { previewRecallReset, resetWordRecall, previewSingleRecallReset, resetSingleRecall } = createRecallResetService(db);
