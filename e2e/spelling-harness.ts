import { WordFlowDatabase } from '../src/db/database';
import { playWordPronunciation } from '../src/services/pronunciation';
import { createSpellingRequestId, createSpellingSessionService } from '../src/services/spelling-sessions';
import { createSpellingStatisticsService } from '../src/services/spelling-stats';

const database = new WordFlowDatabase();
const spelling = {
  ...createSpellingSessionService(database),
  ...createSpellingStatisticsService(database),
  createSpellingRequestId,
  playWordPronunciation,
};

declare global {
  interface Window { wordFlowSpellingTest: typeof spelling }
}

Object.defineProperty(window, 'wordFlowSpellingTest', { value: spelling });
