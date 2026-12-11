import { WordFlowDatabase } from '../src/db/database';
import { createConsolidationService } from '../src/services/consolidation-sessions';
import { createDailyRecallPlanService } from '../src/services/daily-recall-plan';

const database = new WordFlowDatabase();
const consolidation = createConsolidationService(database);
const daily = createDailyRecallPlanService(database);
export type ConsolidationHarness = typeof consolidation & typeof daily;

Object.defineProperty(window, 'wordFlowConsolidationTest', { value: { ...consolidation, ...daily } });
