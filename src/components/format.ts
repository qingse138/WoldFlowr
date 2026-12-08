import { DictionaryError, type WordDetails } from '../services/dictionary';
import type { DictionaryImportError } from '../services/dictionary-init';
import { SettingsError } from '../services/settings';
import { WordImportError } from '../services/word-import';
import { WordbookError } from '../services/wordbooks';
import type { WordbookId, WordId } from '../types';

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

export function bookImportPath(id: WordbookId): string {
  return `/books/${encodeURIComponent(id)}/import`;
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
