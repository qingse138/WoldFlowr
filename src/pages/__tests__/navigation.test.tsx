// @vitest-environment jsdom
import { cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderApp, resetDb } from './helpers';
import { dictionaryInitController } from './mock-dictionary-init';

vi.mock('../../services/dictionary-init', async () => {
  const mod = await import('./mock-dictionary-init');
  return mod.dictionaryInitMock;
});

describe('应用导航与底部标签栏', () => {
  beforeEach(async () => {
    await resetDb();
    dictionaryInitController.reset();
    delete document.documentElement.dataset.theme;
  });

  afterEach(() => {
    cleanup();
  });

  it('底部导航包含首页、单词本、拼写、统计和设置', async () => {
    renderApp('/');

    const nav = await screen.findByRole('navigation', { name: '主导航' });
    const links = within(nav).getAllByRole('link');
    expect(links.map((el) => el.textContent?.trim())).toEqual(['首页', '单词本', '拼写', '统计', '设置']);

    expect(await screen.findByRole('button', { name: /^学习统计/ })).toBeTruthy();
    expect(screen.queryByText(/开始学习/)).toBeNull();
  });

  it('支持通过底部导航切换页面以及从首页进入查词', async () => {
    const user = userEvent.setup();
    renderApp('/');

    const nav = await screen.findByRole('navigation', { name: '主导航' });
    await user.click(within(nav).getByRole('link', { name: '单词本' }));
    expect(await screen.findByRole('heading', { name: '单词本' })).toBeTruthy();
    await user.click(within(nav).getByRole('link', { name: '拼写' }));
    expect(await screen.findByRole('heading', { name: '单词拼写' })).toBeTruthy();
    await user.click(within(nav).getByRole('link', { name: '统计' }));
    expect(await screen.findByRole('heading', { name: '学习统计' })).toBeTruthy();

    await user.click(within(nav).getByRole('link', { name: '设置' }));
    expect(await screen.findByRole('heading', { name: '设置' })).toBeTruthy();

    await user.click(within(nav).getByRole('link', { name: '首页' }));
    const searchBtn = await screen.findByRole('button', { name: /查单词/ });
    await user.click(searchBtn);
    expect(await screen.findByRole('button', { name: '返回' })).toBeTruthy();
  });

  it('未知路径自动重定向回首页', async () => {
    renderApp('/non-existent-route/123');
    expect(await screen.findByRole('button', { name: /查单词/ })).toBeTruthy();
  });
});
