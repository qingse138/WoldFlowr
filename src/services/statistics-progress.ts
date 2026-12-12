import type { WordFlowDatabase } from '../db/database';
import { hasLearnedRecall } from '../lib/recall-policy';
import { addStudyDays, studyDateAt } from '../lib/study-day';
import type { RecallCard, SpellingCard, StudyDate, WordId } from '../types';
import { scanStatisticsRows } from './statistics-batches';
import { wordbookProgressTally } from './wordbook-data';

function dueCounts() {
  return { recall: 0, spelling: 0 };
}

/** Current progress and due counts share the same unique members and batch reads. */
export async function readMemberProgress(database: WordFlowDatabase, at: Date, studyDate: StudyDate, boundary: number) {
  const books = await database.wordbooks.toArray();
  const byBook = new Map(books.map(book => [book.id, wordbookProgressTally()]));
  const byWord = new Map<WordId, ReturnType<typeof wordbookProgressTally>[]>();
  await scanStatisticsRows(database.wordbookMembers, row => [row.wordbookId, row.wordId], ({ wordbookId, wordId }) => {
    const progress = byBook.get(wordbookId);
    if (!progress) return;
    const shared = byWord.get(wordId);
    if (shared) shared.push(progress);
    else byWord.set(wordId, [progress]);
  });

  const forecast = { dueNow: dueCounts(), overdue: dueCounts(), laterToday: dueCounts(),
    days: Array.from({ length: 30 }, (_, i) => ({ studyDate: addStudyDays(studyDate, i + 1), ...dueCounts() })) };
  const futureDays = new Map(forecast.days.map(day => [day.studyDate, day]));
  const current = wordbookProgressTally();
  const recallCards = new Map<WordId, RecallCard>();
  const spellingCards = new Map<WordId, SpellingCard>();
  await Promise.all([
    scanStatisticsRows(database.recallCards, row => row.wordId, card => {
      if (byWord.has(card.wordId)) recallCards.set(card.wordId, card);
    }),
    scanStatisticsRows(database.spellingCards, row => row.wordId, card => {
      if (byWord.has(card.wordId)) spellingCards.set(card.wordId, card);
    }),
  ]);

  function addDue(mode: keyof ReturnType<typeof dueCounts>, dueAt: number) {
    const day = studyDateAt(new Date(dueAt), boundary);
    if (dueAt <= +at) {
      forecast.dueNow[mode]++;
      if (day < studyDate) forecast.overdue[mode]++;
    } else if (day === studyDate) {
      forecast.laterToday[mode]++;
    } else {
      const future = futureDays.get(day);
      if (future) future[mode]++;
    }
  }

  for (const [wordId, shares] of byWord) {
    const recallCard = recallCards.get(wordId);
    const spellingCard = spellingCards.get(wordId);
    current.add(recallCard, spellingCard);
    for (const progress of shares) progress.add(recallCard, spellingCard);
    if (hasLearnedRecall(recallCard)) addDue('recall', recallCard.fsrs.dueAt);
    if (spellingCard && spellingCard.status !== 'unpracticed') addDue('spelling', spellingCard.fsrs.dueAt);
  }
  return { current: current.totals(), forecast,
    wordbooks: books.map(({ id, name }) => ({ id, name, ...byBook.get(id)!.totals() })) };
}
