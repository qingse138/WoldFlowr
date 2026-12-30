import { DailyRecallPlanError } from '../services/daily-recall-plan';
import { DataGenerationError } from '../services/data-generation';
import { DefaultDailyPlanError } from '../services/default-daily-plan';
import { DictionaryError, type WordDetails } from '../services/dictionary';
import type { DictionaryImportError } from '../services/dictionary-init';
import { ExportError } from '../services/export';
import type { LearningWordFilter } from '../services/learning-word-list';
import { RecallError } from '../services/recall-queue';
import { RecallResetError } from '../services/recall-reset';
import { SettingsError } from '../services/settings';
import { SpellingResetError } from '../services/spelling-reset';
import { WordImportError } from '../services/word-import';
import { WordbookError } from '../services/wordbooks';
import type {
  FsrsCardState,
  RecallRating,
  RecallTask,
  SpellingStatus,
  Timestamp,
  WordbookId,
  WordId,
} from '../types';

const TAG_LABELS: Record<string, string> = {
  ky: '考研',
  cet4: '四级',
  cet6: '六级',
  gk: '高考',
  zk: '中考',
  toefl: '托福',
  ielts: '雅思',
  gre: 'GRE',
};

export function tagLabel(tag: string): string {
  return TAG_LABELS[tag.toLowerCase()] ?? tag;
}

export function splitLines(text: string): string[] {
  return text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function briefTranslation(detail: WordDetails): string {
  return splitLines(detail.custom?.translation ?? '')[0] ??
    splitLines(detail.dictionary?.translation ?? '')[0] ?? '';
}

export function formatCount(count: number): string {
  return count.toLocaleString('zh-CN');
}

export function shortVersion(version: string): string {
  const match = /^([A-Za-z0-9._-]+?-[a-f0-9]{8})[a-f0-9]+$/i.exec(version);
  if (match) {
    return match[1];
  }
  return version.length > 20 ? `${version.slice(0, 18)}…` : version;
}

export function wordPath(id: WordId): string {
  return `/word/${encodeURIComponent(id)}`;
}

export function customEditPath(id: WordId): string {
  return `/custom/${encodeURIComponent(id)}/edit`;
}

export function bookPath(id: WordbookId): string {
  return `/books/${encodeURIComponent(id)}`;
}

export function bookListPath(id: WordbookId, filter?: LearningWordFilter): string {
  if (filter && filter !== 'all') {
    return `/books/${encodeURIComponent(id)}?filter=${encodeURIComponent(filter)}`;
  }
  return bookPath(id);
}

export function bookImportPath(id: WordbookId): string {
  return `/books/${encodeURIComponent(id)}/import`;
}

export function studyPath(sessionId?: string): string {
  return sessionId ? `/study/${encodeURIComponent(sessionId)}` : '/study';
}

export function studySummaryPath(sessionId: string): string {
  return `/study/${encodeURIComponent(sessionId)}/summary`;
}

export function formatPercent(percent: number, learned: number): string {
  if (learned <= 0 || percent <= 0) {
    return '0%';
  }
  if (percent < 1) {
    return `${percent.toFixed(1)}%`;
  }
  return `${Math.round(percent)}%`;
}

export function formatPreviewInterval(fsrs: FsrsCardState, referenceMs: Timestamp): string {
  const baseMs = fsrs.lastReviewAt ?? referenceMs;
  const deltaMs = Math.max(0, fsrs.dueAt - baseMs);
  if (deltaMs < 60_000) {
    return `${Math.max(1, Math.round(deltaMs / 1000))}秒`;
  }
  if (deltaMs < 3_600_000) {
    return `${Math.round(deltaMs / 60_000)}分钟`;
  }
  if (deltaMs < 86_400_000) {
    return `${Math.round(deltaMs / 3_600_000)}小时`;
  }
  if (deltaMs < 60 * 86_400_000) {
    return `${Math.max(1, Math.round(deltaMs / 86_400_000))}天`;
  }
  if (deltaMs < 365 * 86_400_000) {
    return `${(deltaMs / (30 * 86_400_000)).toFixed(1).replace(/\.0$/, '')}个月`;
  }
  return `${(deltaMs / (365 * 86_400_000)).toFixed(1).replace(/\.0$/, '')}年`;
}

export function formatDuration(ms: number): string {
  const safeMs = Math.max(0, Math.floor(ms));
  if (safeMs === 0) {
    return '0秒';
  }
  const totalSeconds = Math.max(1, Math.round(safeMs / 1000));
  if (totalSeconds < 60) {
    return `${totalSeconds}秒`;
  }
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return minutes > 0 ? `${hours}小时 ${minutes}分` : `${hours}小时`;
  }
  return seconds > 0 ? `${minutes}分 ${seconds}秒` : `${minutes}分`;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatDateTime(ts: Timestamp): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function formatShortDate(ts: Timestamp): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function recallRatingLabel(rating: RecallRating): string {
  switch (rating) {
    case 'Again':
      return '不认识';
    case 'Hard':
      return '模糊';
    case 'Good':
      return '认识';
    case 'Easy':
      return '熟练';
  }
}

export function recallTaskLabel(task: RecallTask): string {
  switch (task) {
    case 'new':
      return '新词';
    case 'review':
      return '复习';
    case 'earlyReview':
      return '提前复习';
  }
}

export function spellingStatusLabel(status: SpellingStatus): string {
  switch (status) {
    case 'unpracticed':
      return '未拼写';
    case 'incorrect':
      return '拼写错误';
    case 'correct':
      return '拼写正确';
    case 'mastered':
      return '拼写熟练';
  }
}

export function isWordId(value: string | undefined): value is WordId {
  return (
    typeof value === 'string' &&
    value.startsWith('word:v1:') &&
    value.slice('word:v1:'.length).trim().length > 0
  );
}

export function describeImportError(code: DictionaryImportError['code']): string {
  switch (code) {
    case 'network':
      return '网络连接失败';
    case 'manifest':
      return '词典清单无效';
    case 'shard':
      return '词典分片校验失败';
    case 'storage':
      return '本地存储写入失败（可能空间不足）';
    case 'environment':
      return '需要 HTTPS 或 localhost 才能校验词典';
  }
}

export function describeError(error: unknown): string {
  if (error instanceof DataGenerationError) return error.message;
  if (error instanceof ExportError) return error.message;
  if (error instanceof DictionaryError) {
    switch (error.code) {
      case 'INVALID_INPUT':
        return '输入内容无效，请检查后重试';
      case 'VERSION_CHANGED':
        return '词典刚更新，请重试';
      case 'WORD_IN_USE':
        return '无法删除：该词仍被单词本、笔记或学习记录使用。请先从相关单词本移出并删除笔记。';
      case 'CUSTOM_WORD_CHANGED':
        return '释义已在其他页面变更。请复制当前输入，再重新打开编辑。';
      case 'NOTE_CHANGED':
        return '笔记已在其他页面变更，未覆盖他页内容。请先加载最新笔记后再编辑。';
    }
  }

  if (error instanceof WordbookError) {
    switch (error.code) {
      case 'invalid-input':
        return '输入无效，请检查单词本名称或所选目标';
      case 'wordbook-not-found':
        return '找不到该单词本，可能已被删除';
      case 'word-not-found':
        return '找不到所选词条，请刷新后重试';
    }
  }

  if (error instanceof WordImportError) {
    switch (error.code) {
      case 'invalid-input':
        return '输入内容格式无效，请检查后重试';
      case 'unsupported-format':
        return '仅支持 TXT、CSV、JSON；Excel 请另存为 CSV';
      case 'invalid-encoding':
        return '无法用所选编码读取，可尝试 GB18030 或 UTF-16';
      case 'invalid-selection':
        return '候选已变化，请重新选择';
      case 'csv-column-required':
        return '无法自动确定单词列，请选择单词所在的列';
    }
  }

  if (error instanceof SettingsError) {
    return '设置项无效，请检查后重试';
  }

  if (error instanceof RecallError) {
    switch (error.code) {
      case 'book-changed':
        return '当前学习的单词本已切换，请刷新后重试';
      case 'settings-changed':
        return '学习设置已更新，正在同步最新排程';
      case 'stale-operation':
        return '当前卡片状态已更新，已为你刷新最新进度';
      case 'session-not-found':
        return '找不到该学习会话';
      case 'invalid-input':
        return '学习操作无效，请刷新后重试';
    }
  }

  if (error instanceof DailyRecallPlanError) {
    switch (error.code) {
      case 'invalid-input':
        return '请输入大于或等于 0 的整数目标';
      case 'study-date-changed':
        return '已进入新的学习日，今日计划已刷新，请重新确认修改';
    }
  }

  if (error instanceof DefaultDailyPlanError) {
    switch (error.code) {
      case 'invalid-input':
        return '请输入大于或等于 0 的安全整数目标';
      case 'study-date-changed':
        return '已进入新的学习日，请核对当前默认与今日计划后再确认';
      case 'default-targets-changed':
        return '其他页面已修改每日默认计划，请核对最新设置后再确认';
      case 'today-plan-changed':
        return '其他页面已修改今日计划，请核对后再决定是否应用到今天';
    }
  }

  if (error instanceof RecallResetError) {
    switch (error.code) {
      case 'confirmation-required':
        return '请先核对影响范围并确认重置';
      case 'preview-changed':
        return '所选单词状态或待办刚刚发生变化，已刷新影响范围，请重新确认';
    }
  }

  if (error instanceof SpellingResetError) {
    switch (error.code) {
      case 'invalid-input':
        return '所选拼写重置参数无效，请重新选择';
      case 'confirmation-required':
        return '请先核对拼写重置影响范围并明确确认';
      case 'no-resettable-words':
        return '所选单词当前没有可重置的拼写状态';
      case 'active-session-conflict':
        return '所选单词仍有未完成的拼写练习待答，请先完成相关轮次后再重置';
      case 'preview-changed':
        return '所选单词的拼写状态、共享单词本或活跃轮次已发生变化，请重新核对后再确认';
    }
  }

  return '操作失败，请稍后重试';
}

export function rawErrorMessage(error: unknown): string | null {
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }
  if (typeof error === 'string' && error.trim()) {
    return error.trim();
  }
  return null;
}
