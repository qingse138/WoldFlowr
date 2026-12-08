import { Dexie } from 'dexie';
import type { WordFlowDatabase } from '../db/database';
import { db } from '../db/instance';
import { now } from '../lib/clock';
import { recallDayProgress, recallSource, type RecallSource } from '../lib/recall-policy';
import type { RecallRating, RecallTask, StudyDate, WordbookId } from '../types';
import { readRecallDay, type DailyRecallPlan } from './daily-recall-plan';
import { inspectRecallCheckpoint, recallSessionTables, requireRecallSession } from './recall-checkpoint';
import type { RecallSessionView } from './recall-sessions';
import { readAppSettings } from './settings';

export interface RecallSessionSummary {
  sessionId: string;
  wordbookId: WordbookId;
  studyDate: StudyDate;
  source: RecallSource;
  state: RecallSessionView['state'];
  newLearned: number;
  reviewed: number;
  earlyReviewed: number;
  ratings: Record<RecallRating, number>;
  activeDurationMs: number;
  pending: Record<RecallTask, number>;
  todayPlan: DailyRecallPlan;
}

export function createRecallSummaryService(database: WordFlowDatabase, clock = now) {
  function getRecallSessionSummary(sessionId: string): Promise<RecallSessionSummary> {
    return database.transaction('r', recallSessionTables(database), async () => {
      const [settings, session, rows] = await Promise.all([
        readAppSettings(database), requireRecallSession(database, sessionId),
        database.recallReviews.where('[sessionId+reviewedAt]')
          .between([sessionId, Dexie.minKey], [sessionId, Dexie.maxKey], true, true).toArray(),
      ]);
      const at = clock();
      const [checked, { plan }] = await Promise.all([
        inspectRecallCheckpoint(database, session, settings, at), readRecallDay(database, settings, at),
      ]);
      const ratings: Record<RecallRating, number> = { Again: 0, Hard: 0, Good: 0, Easy: 0 };
      for (const row of rows) ratings[row.rating]++;
      const { done, completed } = recallDayProgress(rows);
      const pending = recallDayProgress(checked.session.queue.slice(checked.session.position)).completed;
      return { sessionId, wordbookId: session.wordbookId, studyDate: session.studyDate,
        source: recallSource(session.id, session.queue[0]?.task), state: checked.state,
        newLearned: completed.new, reviewed: new Set([...done.review, ...done.earlyReview]).size,
        earlyReviewed: completed.earlyReview, ratings, activeDurationMs: session.activeDurationMs, pending, todayPlan: plan };
    });
  }

  return { getRecallSessionSummary };
}

export const { getRecallSessionSummary } = createRecallSummaryService(db);
