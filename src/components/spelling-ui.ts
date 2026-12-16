import { SpellingError } from '../services/spelling-sessions';
import type { DataGeneration } from '../services/data-generation';
import type { SpellingRating, WordbookId, WordId } from '../types';
import type { SpellingHintKind, SpellingPrompt, SpellingRequest, SpellingSelection } from '../types/spelling';
import { describeError, formatCount } from './format';

const spellingPercentFormatter = new Intl.NumberFormat('zh-CN', {
  style: 'percent',
  maximumFractionDigits: 1,
});

export function formatSpellingAccuracy(
  accuracy: number | null,
  correctCount: number,
  scoredCount: number,
): string {
  if (accuracy === null || scoredCount === 0) return '无评分记录';
  return `${spellingPercentFormatter.format(accuracy)}（答对 ${formatCount(correctCount)} / 共 ${formatCount(scoredCount)} 题）`;
}

export const spellingPath = '/spelling';
export const spellingFromHome = { entry: { from: 'home' } } as const;

export type SpellingEntry = typeof spellingFromHome.entry | {
  from: 'wordbook';
  wordbookId: WordbookId;
  generation: DataGeneration;
  wordIds: WordId[];
};

export type SpellingSetupLocation = {
  entry?: SpellingEntry | null;
  training?: { wordbookId: WordbookId; generation: DataGeneration; request: SpellingRequest };
};

export function spellingRoundPath(id: string) {
  return `${spellingPath}/${encodeURIComponent(id)}`;
}

export function reopenSpellingHome() {
  window.history.replaceState(null, '', '#/');
  window.location.reload();
}

export const promptLabels: Record<SpellingPrompt, string> = {
  translation: '中文释义拼写',
  dictation: '英文听写',
};

export const selectionLabels: Record<SpellingSelection, string> = {
  daily: '每日拼写',
  randomLearned: '随机已学',
  unpracticed: '尚未拼写',
  incorrect: '错词练习',
  manual: '手动选词',
};

export const hintLabels: Record<SpellingHintKind, string> = {
  'first-letter': '首字母',
  length: '单词长度',
  'partial-letters': '部分字母',
};

export const spellingRatingLabels: Record<SpellingRating, string> = {
  Again: 'Again（拼写错误）',
  Hard: 'Hard（使用提示后正确）',
  Good: 'Good（无提示正确）',
};

export function describeSpellingError(error: unknown): string {
  if (error instanceof SpellingError) {
    switch (error.code) {
      case 'book-changed': return '当前单词本已变化，请核对词本后重新发起练习。';
      case 'study-date-changed': return '已进入新的学习日，请核对今日进度后重试。';
      case 'request-conflict': return '此次开始请求未生效，请核对当前断点后重新发起。';
      case 'session-not-found': return '找不到该拼写轮次。';
      case 'stale-operation': return '本轮进度已变化，本次操作未生效。';
      case 'settings-changed': return '记忆保持率已变化，本次操作未保存，请重试。';
      case 'quota-reached': return '今日拼写额度已用完，本次操作未生效。';
      case 'invalid-input': return '拼写请求无效，请核对练习设置。';
    }
  }
  return describeError(error);
}
