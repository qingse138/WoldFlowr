// @vitest-environment jsdom
import { act, cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveCustomWord, type WordSearchHit } from '../../services/dictionary';
import { renderApp, resetDb, seedDictionary } from './helpers';
import { dictionaryInitController } from './mock-dictionary-init';

const prefixInterceptor = vi.hoisted(() => ({
  override: null as null | ((prefix: string) => Promise<WordSearchHit[]>),
}));

vi.mock('../../services/dictionary-init', async () => {
  const mod = await import('./mock-dictionary-init');
  return mod.dictionaryInitMock;
});

vi.mock('../../services/dictionary', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/dictionary')>();
  return {
    ...actual,
    searchWordsByPrefix: (prefix: string, options?: { limit?: number }) => {
      if (prefixInterceptor.override) {
        return prefixInterceptor.override(prefix);
      }
      return actual.searchWordsByPrefix(prefix, options);
    },
  };
});

describe('查词页面：精确、前缀、模糊、竞态与歧义', () => {
  beforeEach(async () => {
    await resetDb();
    dictionaryInitController.reset();
    prefixInterceptor.override = null;
  });

  afterEach(() => {
    cleanup();
    prefixInterceptor.override = null;
  });

  it('同时展示精确匹配、前缀匹配与模糊匹配结果，支持含空格词条进入详情', async () => {
    const user = userEvent.setup();
    const version = await seedDictionary([
      { word: 'dictionary', phonetic: "'dikʃənəri", translation: 'n. 词典, 字典' },
      { word: 'abandon', phonetic: "ə'bændən", translation: 'vt. 放弃, 抛弃' },
      { word: 'ability', phonetic: "ə'biliti", translation: 'n. 能力, 才能' },
      { word: 'a bit', phonetic: '', translation: '一点儿；有一点儿' },
    ]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    renderApp('/search');
    const input = await screen.findByLabelText('查词输入框');

    // Exact + Prefix
    await user.type(input, 'ab');
    expect(await screen.findByText('abandon')).toBeTruthy();
    expect(screen.getByText('ability')).toBeTruthy();

    // Fuzzy search for typo "dictinoary"
    await user.clear(input);
    await user.type(input, 'dictinoary');
    expect(await screen.findByText('拼写相近')).toBeTruthy();
    expect(await screen.findByText('dictionary')).toBeTruthy();

    // Word with space roundtrip to detail page
    await user.clear(input);
    await user.type(input, 'a bit');
    const exactSection = await screen.findByRole('region', { name: '完全匹配' });
    await user.click(within(exactSection).getByText('a bit'));
    expect(await screen.findByRole('heading', { level: 1, name: 'a bit' })).toBeTruthy();
    expect(screen.getByText('一点儿；有一点儿')).toBeTruthy();
  });

  it('异步竞态保护：慢返回的旧请求不会覆盖新查询结果', async () => {
    const user = userEvent.setup();
    const version = await seedDictionary([
      { word: 'abandon', translation: 'vt. 放弃' },
      { word: 'abcde', translation: '测试词' },
    ]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    let resolveAb!: (hits: WordSearchHit[]) => void;
    let resolveAbc!: (hits: WordSearchHit[]) => void;

    prefixInterceptor.override = (prefix: string) => {
      if (prefix === 'ab') {
        return new Promise<WordSearchHit[]>((resolve) => {
          resolveAb = resolve;
        });
      }
      if (prefix === 'abc') {
        return new Promise<WordSearchHit[]>((resolve) => {
          resolveAbc = resolve;
        });
      }
      return Promise.resolve([]);
    };

    renderApp('/search');
    const input = await screen.findByLabelText('查词输入框');

    await user.type(input, 'ab');
    await vi.waitFor(() => expect(resolveAb).toBeTypeOf('function'));

    await user.type(input, 'c');
    await vi.waitFor(() => expect(resolveAbc).toBeTypeOf('function'));

    // Resolve newer query first
    await act(async () => {
      resolveAbc([
        {
          wordId: 'word:v1:abcde',
          word: 'abcde',
          translation: '新查询结果',
          phonetic: '',
          isCustom: false,
        },
      ]);
    });

    expect(await screen.findByText('新查询结果')).toBeTruthy();

    // Resolve older stale query afterwards — must be discarded
    await act(async () => {
      resolveAb([
        {
          wordId: 'word:v1:abandon',
          word: 'abandon',
          translation: '过期旧结果',
          phonetic: '',
          isCustom: false,
        },
      ]);
    });

    expect(screen.getByText('新查询结果')).toBeTruthy();
    expect(screen.queryByText('过期旧结果')).toBeNull();
  });

  it('处理大小写歧义候选并跳转至用户所选词条详情', async () => {
    const user = userEvent.setup();
    const version = await seedDictionary([
      { word: 'ABC', translation: 'n. 基础知识；字母表' },
    ]);
    await saveCustomWord({ word: 'Abc', translation: '自定义缩写释义' });
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    renderApp('/search');
    const input = await screen.findByLabelText('查词输入框');
    await user.type(input, 'abc');

    expect(await screen.findByText('有多个大小写不同的词条，请选择：')).toBeTruthy();
    const region = screen.getByRole('region', { name: '大小写候选' });
    expect(within(region).getByText('ABC')).toBeTruthy();
    expect(within(region).getByText('Abc')).toBeTruthy();

    await user.click(within(region).getByText('Abc'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Abc' })).toBeTruthy();
    expect(screen.getByText('自定义缩写释义')).toBeTruthy();
  });

  it('无查询结果时提供创建自定义词条入口', async () => {
    const user = userEvent.setup();
    const version = await seedDictionary([{ word: 'apple', translation: 'n. 苹果' }]);
    dictionaryInitController.reset({
      availability: { status: 'available', activeVersion: version },
    });

    renderApp('/search');
    const input = await screen.findByLabelText('查词输入框');
    await user.type(input, 'zzqxw');

    expect(await screen.findByText('词典中没有找到 “zzqxw”')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '创建自定义词条' }));
    expect(await screen.findByRole('heading', { name: '新建自定义词条' })).toBeTruthy();
    expect((screen.getByLabelText('单词') as HTMLInputElement).value).toBe('zzqxw');
  });
});
