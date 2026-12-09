import { Dexie } from 'dexie';
import type { WordFlowDatabase } from '../db/database';
import { db } from '../db/instance';
import { now } from '../lib/clock';
import { createFsrsAdapter } from '../lib/fsrs';
import { hasLearnedRecall, isRecallDue, recallDayProgress, recallSource, recallStatus } from '../lib/recall-policy';
import type { RecallTask, Wordbook, WordbookId } from '../types';
import { readRecallDay, type DailyRecallPlan } from './daily-recall-plan';
import { findActiveDailyRecall, inspectRecallCheckpoint, recallSessionTables } from './recall-checkpoint';
import { RecallError, selectRecallQueue } from './recall-queue';
import { readAppSettings } from './settings';
import { readWordbookRecallCards } from './wordbook-data';

export interface HomeLearningData {
  wordbook: Wordbook | null;
  progress: { total: number; learned: number; unlearned: number; mastered: number; due: number; percent: number };
  plan: DailyRecallPlan;
  available: { new: number; review: number };
  continuation: {
    sessionId: string;
    state: 'ready' | 'awaiting-continuation';
    pending: Record<RecallTask, number>;
  } | null;
  action: 'start' | 'continue' | 'none';
}

export interface ResumableRecallSession {
  sessionId: string;
  source: 'selected' | 'earlyReview';
  wordbookId: WordbookId;
  wordbookName: string;
  state: 'ready' | 'awaiting-continuation' | 'book-changed';
  pending: Record<RecallTask, number>;
  updatedAt: number;
}

export function createHomeLearningService(database: WordFlowDatabase, clock = now) {
  async function getHomeLearningData(): Promise<HomeLearningData> {
    const initial = await readAppSettings(database);
    const adapter = await createFsrsAdapter(initial.desiredRetention);
    return database.transaction('r', recallSessionTables(database), async () => {
      const settings = await readAppSettings(database);
      if (initial.desiredRetention !== settings.desiredRetention) throw new RecallError('settings-changed');
      const at = clock();
      const [day, book] = await Promise.all([
        readRecallDay(database, settings, at),
        settings.activeWordbookId ? database.wordbooks.get(settings.activeWordbookId) : undefined,
      ]);
      const { plan } = day;
      if (!book) return { wordbook: null, plan, progress: { total: 0, learned: 0, unlearned: 0, mastered: 0, due: 0, percent: 0 },
        available: { new: 0, review: 0 }, continuation: null, action: 'none' };

      const [bookRecall, saved] = await Promise.all([
        readWordbookRecallCards(database, book.id), findActiveDailyRecall(database, book.id, settings),
      ]);
      const { cards, wordIds } = bookRecall;
      const total = wordIds.length;
      const learned = cards.filter(hasLearnedRecall).length;
      const progress = { total, learned, unlearned: total - learned, percent: total ? 100 * learned / total : 0,
        mastered: cards.filter(card => recallStatus(card) === 'mastered').length,
        due: cards.filter(card => isRecallDue(card, +at)).length };
      const queue = await selectRecallQueue(database, book.id, settings, adapter, at, { day, bookRecall });
      const { new: newCount, review } = recallDayProgress(queue.items).completed;
      const checked = saved?.mode === 'recall' && await inspectRecallCheckpoint(database, saved, settings, at, { day });
      const continuation: HomeLearningData['continuation'] = checked &&
        (checked.state === 'ready' || checked.state === 'awaiting-continuation') ? {
          sessionId: checked.session.id, state: checked.state,
          pending: recallDayProgress(checked.session.queue.slice(checked.session.position)).completed,
        } : null;
      const action = continuation ? 'continue' : newCount || review ? 'start' : 'none';
      return { wordbook: book, plan, progress, available: { new: newCount, review }, continuation, action };
    });
  }

  /** Read-only query of active selected/earlyReview recall checkpoints that still have valid pending work. */
  async function listResumableRecallSessions(): Promise<ResumableRecallSession[]> {
    return database.transaction('r', recallSessionTables(database), async () => {
      const settings = await readAppSettings(database);
      const at = clock();
      const prefix = ['recall', 'wordbook', 'active'];
      const rows = await database.learningSessions
        .where('[mode+scope+status+updatedAt]')
        .between([...prefix, Dexie.minKey], [...prefix, Dexie.maxKey])
        .reverse()
        .toArray();

      const bookCache = new Map<WordbookId, Wordbook | undefined>();
      const results: ResumableRecallSession[] = [];

      for (const row of rows) {
        if (row.mode !== 'recall') continue;
        const source = recallSource(row.id, row.queue[0]?.task);
        if (source !== 'selected' && source !== 'earlyReview') continue;

        let book = bookCache.get(row.wordbookId);
        if (!bookCache.has(row.wordbookId)) {
          book = await database.wordbooks.get(row.wordbookId);
          bookCache.set(row.wordbookId, book);
        }
        if (!book) continue;

        // Inspect against the session's owning book so emptied/expired checkpoints are excluded even when inactive
        const checked = await inspectRecallCheckpoint(
          database,
          row,
          { ...settings, activeWordbookId: row.wordbookId },
          at,
        );
        if (checked.state !== 'ready' && checked.state !== 'awaiting-continuation') continue;

        const state: ResumableRecallSession['state'] =
          settings.activeWordbookId === row.wordbookId ? checked.state : 'book-changed';

        results.push({
          sessionId: row.id,
          source,
          wordbookId: row.wordbookId,
          wordbookName: book.name,
          state,
          pending: recallDayProgress(checked.session.queue.slice(checked.session.position)).completed,
          updatedAt: row.updatedAt,
        });
      }

      results.sort((a, b) => {
        const aCurrent = a.state === 'book-changed' ? 1 : 0;
        const bCurrent = b.state === 'book-changed' ? 1 : 0;
        if (aCurrent !== bCurrent) return aCurrent - bCurrent;
        return b.updatedAt - a.updatedAt;
      });
      return results;
    });
  }

  return { getHomeLearningData, listResumableRecallSessions };
}

export const { getHomeLearningData, listResumableRecallSessions } = createHomeLearningService(db);
