import type { WordFlowDatabase } from '../db/database';
import { maxRecallPresentationMs } from '../lib/recall-policy';
import { addStudyDays } from '../lib/study-day';
import type { RecallRating, RecallReview, StudyDate, WordId } from '../types';
import { spellingReviewTally } from './spelling-tally';
import { scanStatisticsRows } from './statistics-batches';

function recallTally() {
  const words = new Set<WordId>();
  const newWords = new Set<WordId>();
  const reviewedWords = new Set<WordId>();
  const earlyWords = new Set<WordId>();
  const ratings: Record<RecallRating, number> = { Again: 0, Hard: 0, Good: 0, Easy: 0 };
  let scoredCount = 0;
  let reviewCount = 0;
  let earlyReviewCount = 0;
  return {
    add(row: RecallReview) {
      scoredCount++;
      ratings[row.rating]++;
      words.add(row.wordId);
      if (row.task === 'new') {
        newWords.add(row.wordId);
      } else {
        reviewCount++;
        reviewedWords.add(row.wordId);
        if (row.task === 'earlyReview') {
          earlyReviewCount++;
          earlyWords.add(row.wordId);
        }
      }
    },
    totals: () => ({ scoredCount, ratings, reviewCount, earlyReviewCount, uniqueWordCount: words.size,
      newWordCount: newWords.size, reviewedWordCount: reviewedWords.size, earlyReviewedWordCount: earlyWords.size }),
  };
}

function studyDayTally() {
  return { recall: recallTally(), spelling: spellingReviewTally(), recallActiveMs: 0,
    recallScoresWithoutDailyTime: 0, spellingScoresWithoutDailyTime: 0 };
}

type StudyDayTally = ReturnType<typeof studyDayTally>;

export function emptyHistoryDay(studyDate: StudyDate) {
  const day = studyDayTally();
  return { studyDate, recall: day.recall.totals(), spelling: day.spelling.totals(), recallActiveMs: 0,
    recallScoresWithoutDailyTime: 0, spellingScoresWithoutDailyTime: 0 };
}

/** Caller reads all learning history for lifetime totals and session completeness in one snapshot. */
export async function readStudyHistory(database: WordFlowDatabase, from?: StudyDate, through?: StudyDate) {
  const daily = new Map<StudyDate, StudyDayTally>();
  const activeDates = new Set<StudyDate>();
  const recall = recallTally();
  const spelling = spellingReviewTally();
  const selectedRecall = from === undefined ? recall : recallTally();
  const selectedSpelling = from === undefined ? spelling : spellingReviewTally();
  const recallSessions = new Map<string, { studyDate: StudyDate; count: number; spansDays: boolean }>();
  const spellingSessionTime = new Map<string, number>();
  let unallocatedRecallMs = 0;
  let unallocatedSpellingMs = 0;

  function inRange(day: StudyDate) {
    return from === undefined || (day >= from && through !== undefined && day <= through);
  }

  function tallyFor(day: StudyDate) {
    const existing = daily.get(day);
    if (existing) return existing;
    const tally = studyDayTally();
    daily.set(day, tally);
    return tally;
  }

  await scanStatisticsRows(database.recallReviews, row => row.id, row => {
    recall.add(row);
    activeDates.add(row.studyDate);
    if (inRange(row.studyDate)) {
      if (selectedRecall !== recall) selectedRecall.add(row);
      const day = tallyFor(row.studyDate);
      day.recall.add(row);
      day.recallScoresWithoutDailyTime++;
    }
    const session = recallSessions.get(row.sessionId);
    if (session) {
      session.count++;
      session.spansDays ||= session.studyDate !== row.studyDate;
    } else {
      recallSessions.set(row.sessionId, { studyDate: row.studyDate, count: 1, spansDays: false });
    }
  });

  await scanStatisticsRows(database.spellingReviews, row => row.id, row => {
    spelling.add(row);
    activeDates.add(row.studyDate);
    if (inRange(row.studyDate)) {
      if (selectedSpelling !== spelling) selectedSpelling.add(row);
      const day = tallyFor(row.studyDate);
      day.spelling.add(row);
      day.spellingScoresWithoutDailyTime += Number(!row.submission);
    }
    if (row.submission) {
      spellingSessionTime.set(row.sessionId, (spellingSessionTime.get(row.sessionId) ?? 0) + row.submission.activeDurationMs);
    }
  });

  await scanStatisticsRows(database.learningSessions, row => row.id, session => {
    if (session.mode === 'spelling') {
      unallocatedSpellingMs += Math.max(0, session.activeDurationMs - (spellingSessionTime.get(session.id) ?? 0));
      return;
    }
    const ratings = recallSessions.get(session.id);
    if (ratings && !ratings.spansDays && ratings.studyDate === session.studyDate && ratings.count === session.position &&
        session.activeDurationMs <= ratings.count * maxRecallPresentationMs) {
      const day = daily.get(ratings.studyDate);
      if (day) {
        day.recallActiveMs += session.activeDurationMs;
        day.recallScoresWithoutDailyTime -= ratings.count;
      }
    } else {
      unallocatedRecallMs += session.activeDurationMs;
    }
  });

  const dates = [...activeDates].sort();
  const days = [...daily].sort(([left], [right]) => left.localeCompare(right)).map(([studyDate, day]) => ({
    studyDate, recall: day.recall.totals(), spelling: day.spelling.totals(),
    recallActiveMs: day.recallActiveMs, recallScoresWithoutDailyTime: day.recallScoresWithoutDailyTime,
    spellingScoresWithoutDailyTime: day.spellingScoresWithoutDailyTime }));
  return { dates, days, lifetime: { recall: recall.totals(), spelling: spelling.totals() },
    selected: { recall: selectedRecall.totals(), spelling: selectedSpelling.totals() },
    unallocatedRecallMs, unallocatedSpellingMs };
}

export function learningStreak(dates: readonly StudyDate[], today: StudyDate) {
  let current = 0;
  let longest = 0;
  let run = 0;
  let end: StudyDate | null = null;
  let activeDays = 0;
  const yesterday = addStudyDays(today, -1);
  for (const day of dates) {
    if (day > today) break;
    run = end === addStudyDays(day, -1) ? run + 1 : 1;
    longest = Math.max(longest, run);
    if (day === today || day === yesterday) current = run;
    activeDays++;
    end = day;
  }
  return { current, longest, activeDays, lastStudyDate: end };
}
