import type { ConsolidationOrder, ConsolidationSelection } from '../types/consolidation';
import { ConsolidationError } from '../services/consolidation-sessions';
import { describeError } from './format';

export const consolidationPath = '/consolidation';
export const consolidationFromHome = 'consolidation-from-home';

export function consolidationRoundPath(id: string) {
  return `${consolidationPath}/${encodeURIComponent(id)}`;
}

export const selectionLabels: Record<ConsolidationSelection, string> = {
  new: '今日新学',
  review: '今日复习',
  all: '今日全部单词',
};

export const orderLabels: Record<ConsolidationOrder, string> = {
  wordbook: '按词本顺序',
  random: '随机顺序',
};

export const consolidationNotice = '今日巩固是独立练习，不影响正常 FSRS 复习计划。';

export function describeConsolidationError(error: unknown): string {
  if (error instanceof ConsolidationError) {
    switch (error.code) {
      case 'session-not-found': return '找不到该巩固轮次。';
      case 'book-changed': return '当前单词本已切换，请核对词本后重新发起练习。';
      case 'study-date-changed': return '已进入新的学习日，请核对今日候选后重新发起练习。';
      case 'round-active': return '请先完成当前轮次。';
      case 'round-abandoned': return '该巩固轮次已放弃，请从今日巩固重新开始新轮次。';
      case 'stale-operation': return '本轮进度已变化，请重新读取断点。';
      case 'request-conflict': return '该请求已用于另一轮练习，请重新发起。';
      case 'invalid-input': return '巩固请求无效，请重新打开今日巩固。';
    }
  }
  return describeError(error);
}
