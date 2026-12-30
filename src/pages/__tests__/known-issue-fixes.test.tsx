// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation, useNavigate, type NavigateFunction } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../App';
import { bookImportPath } from '../../components/format';
import { db } from '../../db/instance';
import { hasAppWrites } from '../../lib/app-writes';
import { createBackupService } from '../../services/backup';
import { backupTableNames } from '../../services/backup-format';
import * as generation from '../../services/data-generation';
import * as recall from '../../services/daily-recall-plan';
import * as spelling from '../../services/spelling-sessions';
import * as books from '../../services/wordbooks';
import * as imports from '../../services/word-import';
import { renderApp, resetDb, seedDictionary } from './helpers';
import { dictionaryInitController } from './mock-dictionary-init';

vi.mock('../../services/dictionary-init', async () => (await import('./mock-dictionary-init')).dictionaryInitMock);

async function snapshot() {
  expect(backupTableNames).toHaveLength(13);
  const entries = await Promise.all(backupTableNames.map(async name => [name, await db[name].toArray()] as const));
  return { tables: Object.fromEntries(entries), generation: await generation.readDataGeneration(db) };
}

// The service instance performs the full replacement without notifying this page.
async function prepareSilentRestore() {
  const service = createBackupService(db);
  const backup = await service.validateBackup((await service.exportBackup()).text);
  return async () => {
    const preparation = await service.prepareRestore(backup);
    expect((await service.restoreBackup(preparation, true)).status).toBe('restored');
    expect(await generation.readDataGeneration(db)).toBe(1);
  };
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2028, 1, 29, 13));
  await resetDb();
  await db.runtimeState.put({ id: 'generation', value: 0 });
  const activeVersion = await seedDictionary([{ word: 'apple' }]);
  dictionaryInitController.reset({ availability: { status: 'available', activeVersion } });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('8D-1 已提交计划的只读核对', () => {
  it.each([
    ['CE-1 相同', /刚才提交的修改已生效/],
    ['CE-1 核对后再刷新', /刚才提交的修改已生效/],
    ['CE-2 全变', /此前提交已完成.*全部.*已变更.*最新计划/],
    ['CE-3 其他字段', /刚才提交的修改已生效/],
    ['CE-4 部分变化', /此前提交已完成.*部分.*每日拼写目标.*已变更.*最新计划/],
    ['CE-5 跨日', /2028-02-29.*提交已完成.*新学习日.*2028-03-01/],
    ['CE-6 无广播恢复', /先前提交的修改可能已被恢复覆盖/],
    ['CE-6 代次暂不可用', /刚才提交的修改已生效/],
  ] as const)('%s，CE-7 不重放任一写入', async (scenario, message) => {
    const user = userEvent.setup();
    await books.createWordbook('计划本');
    const before = await snapshot();
    const restore = await prepareSilentRestore();
    const day = '2028-02-29';
    const single = scenario === 'CE-2 全变';
    const otherRecall = recall.updateDailyRecallPlan;
    const otherSpelling = spelling.updateDailySpellingPlan;
    const read = generation.getDataGeneration;
    let failNext = false;
    vi.spyOn(generation, 'getDataGeneration').mockImplementation(async () => {
      if (!failNext) return read();
      failNext = false;
      throw new generation.DataGenerationError('generation-unavailable');
    });
    const first = vi.spyOn(recall, 'updateDailyRecallPlan').mockImplementation(async (...args) => {
      const result = await otherRecall(...args);
      failNext = single;
      return result;
    });
    const second = vi.spyOn(spelling, 'updateDailySpellingPlan').mockImplementation(async (...args) => {
      const result = await otherSpelling(...args);
      failNext = true;
      return result;
    });
    renderApp('/');
    const edit = await screen.findByRole('button', { name: '调整计划' }) as HTMLButtonElement;
    await waitFor(() => expect(edit.disabled).toBe(false));
    await user.click(edit);
    const dialog = within(await screen.findByRole('dialog', { name: '每日计划' }));
    const input = dialog.getByLabelText('今日新词目标') as HTMLInputElement;
    await waitFor(() => expect(input.disabled).toBe(false));
    const original = (await recall.getDailyRecallPlan()).targets;
    fireEvent.change(input, { target: { value: '17' } });
    if (!single) fireEvent.change(dialog.getByLabelText('每日拼写目标'), { target: { value: '23' } });
    const save = dialog.getByRole('button', { name: '保存计划' }) as HTMLButtonElement;
    await user.click(save);
    await dialog.findByText(/计划修改已提交，但核对最新数据代次失败/);
    expect(save.disabled).toBe(true);
    expect(await snapshot()).toEqual({ ...before, tables: { ...before.tables, dailyPlans: [
      { studyDate: day, ...original, newWordTarget: 17, spellingTarget: single ? 0 : 23 },
    ] } });

    if (single) await otherRecall({ newWordTarget: 31 }, day, 0);
    if (scenario === 'CE-3 其他字段') await otherRecall({ reviewTarget: 52 }, day, 0);
    if (scenario === 'CE-4 部分变化') await otherSpelling(35, day, 0);
    if (scenario === 'CE-5 跨日') vi.setSystemTime(new Date(2028, 2, 1, 13));
    if (scenario === 'CE-6 无广播恢复') await restore();
    const committed = await snapshot();
    const retry = () => user.click(dialog.getByRole('button', { name: '重新读取' }));
    if (scenario === 'CE-6 代次暂不可用') {
      failNext = true;
      await retry();
      await waitFor(() => expect(failNext).toBe(false));
      expect(dialog.getByText(/无法确认本地数据代次/)).toBeTruthy();
      expect(save.disabled).toBe(true);
      expect(await snapshot()).toEqual(committed);
    }
    await retry();
    await dialog.findByText(message);
    if (single || scenario === 'CE-4 部分变化' || scenario === 'CE-5 跨日' || scenario === 'CE-6 无广播恢复') {
      expect(dialog.queryByText(/刚才提交的修改已生效/)).toBeNull();
    }
    if (scenario === 'CE-6 无广播恢复') {
      expect(save.disabled).toBe(true);
      expect(dialog.queryByRole('button', { name: '重新读取' })).toBeNull();
    } else {
      const latest = await recall.getDailyRecallPlan();
      expect(input.value).toBe(String(latest.targets.newWordTarget));
      expect((dialog.getByLabelText('今日复习上限') as HTMLInputElement).value).toBe(String(latest.targets.reviewTarget));
      expect((dialog.getByLabelText('每日拼写目标') as HTMLInputElement).value)
        .toBe(String((await spelling.getDailySpellingPlan()).spellingTarget));
    }
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(single ? 0 : 1);
    expect(await snapshot()).toEqual(committed);
    if (scenario === 'CE-1 核对后再刷新') {
      await otherSpelling(42, day, 0);
      const updated = await snapshot();
      fireEvent.focus(window);
      await dialog.findByText('已完成 0 · 当前目标 42');
      expect(dialog.queryByText(/刚才提交的修改已生效/)).toBeNull();
      expect(first).toHaveBeenCalledTimes(1);
      expect(second).toHaveBeenCalledTimes(1);
      expect(await snapshot()).toEqual(updated);
    }
  });
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { resolve, promise };
}

describe('8D-1 导入目标创建', () => {
  it.each([
    'CE-8 创建中离页', 'CE-9 刷新中离页', 'CE-10 A→B', 'CE-10 A→B→A',
    'CE-10 离页再进A', 'CE-10 A→B迟到失败', 'CE-11 留在A', 'CE-12 刷新中恢复', 'CE-12 创建前恢复', 'CE-13 失败后离页',
  ])('%s，CE-13 连续提交仅一次', async scenario => {
    const user = userEvent.setup();
    const a = await books.createWordbook('甲本');
    const b = await books.createWordbook('乙本');
    const before = await snapshot();
    const restore = await prepareSilentRestore();
    const create = books.createWordbook;
    const list = books.listWordbooks;
    const entered = deferred();
    const gate = deferred();
    const holdRefresh = scenario === 'CE-9 刷新中离页' || scenario === 'CE-12 刷新中恢复';
    const failure = scenario.includes('失败');
    const leaveAfterFailure = scenario === 'CE-13 失败后离页';
    let waiting = false;
    const createSpy = vi.spyOn(books, 'createWordbook').mockImplementation(async (...args) => {
      if (!holdRefresh) {
        entered.resolve();
        await gate.promise;
      }
      if (failure) throw new Error('创建写入失败');
      const created = await create(...args);
      waiting = holdRefresh;
      return created;
    });
    vi.spyOn(books, 'listWordbooks').mockImplementation(async () => {
      if (waiting) {
        waiting = false;
        entered.resolve();
        await gate.promise;
      }
      return list();
    });
    let navigate!: NavigateFunction;
    function Probe() {
      navigate = useNavigate();
      return <output data-testid="path">{useLocation().pathname}</output>;
    }
    const pathA = bookImportPath(a.id);
    const pathB = bookImportPath(b.id);
    render(<MemoryRouter initialEntries={[pathA]}><Probe /><App /></MemoryRouter>);
    const path = () => screen.getByTestId('path').textContent;
    const go = async (target: string) => {
      await act(async () => { await navigate(target); });
      expect(path()).toBe(target);
    };
    const targetButton = (name: string) => screen.findByRole('button', { name: '选择目标单词本，当前为 ' + name });
    await user.click(await targetButton('甲本'));
    const picker = within(await screen.findByRole('dialog', { name: '选择导入目标单词本' }));
    await user.type(picker.getByLabelText('新建单词本'), failure ? '甲本' : '新目标');
    const form = picker.getByRole('button', { name: '创建' }).closest('form')!;
    act(() => { fireEvent.submit(form); fireEvent.submit(form); });
    await entered.promise;
    expect(hasAppWrites()).toBe(true);
    expect(createSpy).toHaveBeenCalledTimes(1);
    if (!holdRefresh) expect(await snapshot()).toEqual(before);
    if (scenario.includes('离页') && !failure) await go('/search');
    if (scenario === 'CE-10 离页再进A') await go(pathA);
    if (scenario.includes('A→B')) {
      await go(pathB);
      await targetButton('乙本');
      if (scenario.endsWith('→A')) await go(pathA);
    }
    if (scenario.startsWith('CE-10')) {
      await targetButton(path() === pathA ? '甲本' : '乙本');
      await user.click(screen.getByText('批量粘贴'));
      await user.type(screen.getByLabelText('粘贴单词列表'), 'apple banana');
      await screen.findByText('识别到 2 个单词');
    }
    if (scenario.startsWith('CE-12')) await restore();
    const priorPath = path();
    const baseline = await snapshot();
    gate.resolve();
    await waitFor(() => expect(hasAppWrites()).toBe(false));
    if (leaveAfterFailure) {
      expect(await picker.findByRole('alert')).toBeTruthy();
      await go('/search');
    }
    expect(createSpy).toHaveBeenCalledTimes(1);
    const after = await snapshot();
    if (scenario.startsWith('CE-12') || failure) {
      expect(after).toEqual(baseline);
    } else {
      const created = (await list()).filter(book => book.name === '新目标');
      expect(created).toHaveLength(1);
      const rows = [a, b, created[0]].sort((x, y) => x.id.localeCompare(y.id));
      expect(after).toEqual({ ...before, tables: { ...before.tables, wordbooks: rows } });
      if (holdRefresh) expect(after).toEqual(baseline);
      if (scenario === 'CE-11 留在A') {
        // The write settles independently of the router committing the new page.
        await targetButton('新目标');
        expect(path()).toBe(bookImportPath(created[0].id));
        expect(await snapshot()).toEqual(after);
        return;
      }
    }
    expect(path()).toBe(leaveAfterFailure ? '/search' : priorPath);
    if (scenario.startsWith('CE-10')) {
      expect(screen.getByDisplayValue('apple banana')).toBeTruthy();
      expect(screen.getByText('识别到 2 个单词')).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();
      await targetButton(priorPath === pathA ? '甲本' : '乙本');
    }
    expect(screen.queryByText(/已创建|创建成功|导入成功|创建写入失败/)).toBeNull();
  });
});


describe('PR30 导入目标提交后核对', () => {
  async function setup() {
    const a = await books.createWordbook('甲本');
    const b = await books.createWordbook('同名');
    const restore = await prepareSilentRestore();
    const before = await snapshot();
    const create = vi.spyOn(books, 'createWordbook');
    let navigate!: NavigateFunction;
    function Probe() {
      navigate = useNavigate();
      return <output data-testid="path">{useLocation().pathname}</output>;
    }
    const pathA = bookImportPath(a.id);
    const pathB = bookImportPath(b.id);
    render(<MemoryRouter initialEntries={[pathA]}><Probe /><App /></MemoryRouter>);
    const path = () => screen.getByTestId('path').textContent;
    const go = async (url: string) => act(async () => { await navigate(url); });
    const open = async () => {
      fireEvent.click(await screen.findByRole('button', { name: '选择目标单词本，当前为 甲本' }));
      await screen.findByRole('option', { name: '同名' });
    };
    await open();
    const checks = vi.spyOn(generation, 'getDataGeneration');
    function submit() {
      const field = screen.getByLabelText('新建单词本');
      fireEvent.change(field, { target: { value: '同名' } });
      const form = field.closest('form')!;
      act(() => { fireEvent.submit(form); fireEvent.submit(form); });
    }
    async function committed(call = 0) {
      const created = await create.mock.results[call].value;
      const rows = [a, b, created].sort((x, y) => x.id.localeCompare(y.id));
      expect(await snapshot()).toEqual({ ...before, tables: { ...before.tables, wordbooks: rows } });
      return created as typeof a;
    }
    return { before, pathA, pathB, path, go, open, create, checks, submit, committed, restore };
  }

  const retry = () => screen.getByRole('button', { name: '重新核对并选择' });
  const settled = () => waitFor(() => expect(hasAppWrites()).toBe(false));
  const unavailable = () => new generation.DataGenerationError('generation-unavailable');

  it.each([
    'IR-1/5/6/9/13 连续失败后选中真实 ID', 'IR-2 代次不可用', 'IR-3 已完整恢复',
    'IR-4 恢复与异常交错', 'IR-7 删除', 'IR-8 改名', 'IR-12 列表失败', '选择目标读取失败',
  ])('%s', async scenario => {
    const { path, pathA, create, checks, submit, committed, restore } = await setup();
    const gate = deferred();
    if (scenario.startsWith('IR-3')) {
      checks.mockImplementationOnce(async () => { await gate.promise; return generation.readDataGeneration(db); });
    } else if (scenario.startsWith('IR-2')) {
      checks.mockRejectedValueOnce(unavailable());
    } else if (scenario.startsWith('IR-12')) {
      vi.spyOn(books, 'listWordbooks').mockRejectedValueOnce(new Error('list'));
    } else if (scenario.startsWith('选择')) {
      vi.spyOn(books, 'getWordbook').mockRejectedValueOnce(new Error('target'));
    } else {
      checks.mockRejectedValueOnce(new Error('read'));
    }
    submit();
    if (scenario.startsWith('IR-3')) {
      await waitFor(() => expect(checks).toHaveBeenCalledOnce());
      await committed();
      await restore();
      gate.resolve();
    }
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(scenario.startsWith('IR-3') ? '数据已恢复，先前创建' : '词本「同名」已创建');
    expect(alert.textContent).not.toContain('操作失败');
    expect(screen.queryByLabelText('新建单词本')).toBeNull();
    expect(path()).toBe(pathA);
    await settled();
    expect(create).toHaveBeenCalledOnce();
    if (scenario.startsWith('IR-2')) expect(alert.textContent).toContain('代次暂不可用');
    if (scenario.startsWith('IR-12')) expect(alert.textContent).toContain('刷新词本列表失败');
    if (scenario.startsWith('选择')) expect(alert.textContent).toContain('暂时无法选择');
    const created = scenario.startsWith('IR-3') ? null : await committed();
    if (scenario.startsWith('IR-4')) await restore();
    if (scenario.startsWith('IR-7')) await books.deleteWordbook(created!.id);
    if (scenario.startsWith('IR-8')) await books.renameWordbook(created!.id, '新名称');
    const baseline = await snapshot();
    if (scenario.includes('连续失败') || scenario.startsWith('IR-4')) {
      expect(alert.textContent).toContain('暂时无法核对');
      checks.mockRejectedValueOnce(unavailable());
      const action = retry();
      act(() => { fireEvent.click(action); fireEvent.click(action); fireEvent.doubleClick(action); });
      await screen.findByText(/代次暂不可用/);
      expect(checks).toHaveBeenCalledTimes(2);
      expect(alert.textContent).not.toContain('数据已恢复');
      expect(await snapshot()).toEqual(baseline);
    }
    if (created) fireEvent.click(retry());
    if (scenario.includes('恢复') || scenario.includes('删除')) {
      await screen.findByText(scenario.includes('删除') ? /目标词本已不存在/ : /数据已恢复，先前创建/);
      expect(screen.queryByRole('button', { name: '重新核对并选择' })).toBeNull();
      expect(path()).toBe(pathA);
      if (scenario.includes('删除')) {
        fireEvent.click(screen.getByRole('button', { name: '返回选择已有词本' }));
        fireEvent.click(await screen.findByRole('option', { name: '同名' }));
        await screen.findByRole('button', { name: '选择目标单词本，当前为 同名' });
      } else {
        expect(screen.getByRole('link', { name: /重新打开单词本/ })).toBeTruthy();
        expect(baseline.generation).toBe(1);
      }
    } else {
      await screen.findByRole('button', { name: '选择目标单词本，当前为 ' + (scenario.includes('改名') ? '新名称' : '同名') });
      expect(path()).toBe(bookImportPath(created!.id));
      if (scenario.includes('连续失败')) expect(checks).toHaveBeenCalledTimes(5);
    }
    expect(create).toHaveBeenCalledOnce();
    expect(await snapshot()).toEqual(baseline);
  });

  it('IR-3/4 读取目标期间恢复，即使恢复包含同一 ID 也不能沿用旧选择', async () => {
    const { path, pathA, checks, create, submit, committed } = await setup();
    checks.mockRejectedValueOnce(unavailable());
    submit();
    await screen.findByText(/代次暂不可用/);
    const created = await committed();
    const restore = await prepareSilentRestore();
    const gate = deferred();
    const get = books.getWordbook;
    const lookup = vi.spyOn(books, 'getWordbook').mockImplementationOnce(async id => {
      await gate.promise;
      return get(id);
    });
    fireEvent.click(retry());
    await waitFor(() => expect(lookup).toHaveBeenCalledWith(created.id));
    await restore();
    const restored = await snapshot();
    expect(restored.tables.wordbooks).toContainEqual(created);
    gate.resolve();
    await screen.findByText(/数据已恢复，先前创建/);
    expect(path()).toBe(pathA);
    expect(create).toHaveBeenCalledOnce();
    expect(checks).toHaveBeenCalledTimes(3);
    expect(await snapshot()).toEqual(restored);
  });

  it('IR-7 代次核对挂起时删除已创建目标，禁止导航到已删除 ID', async () => {
    const { path, pathA, checks, create, submit, committed } = await setup();
    const gate = deferred();
    checks.mockRejectedValueOnce(unavailable()).mockImplementationOnce(async () => {
      await gate.promise;
      return generation.readDataGeneration(db);
    });
    submit();
    await screen.findByText(/代次暂不可用/);
    const created = await committed();
    fireEvent.click(retry());
    await waitFor(() => expect(checks).toHaveBeenCalledTimes(2));
    await books.deleteWordbook(created.id);
    const deleted = await snapshot();
    gate.resolve();
    await waitFor(() => expect(screen.queryByText(/代次暂不可用/)).toBeNull());
    expect(path()).toBe(pathA);
    expect(screen.getByText(/目标词本已不存在/)).toBeTruthy();
    expect(create).toHaveBeenCalledOnce();
    expect(await snapshot()).toEqual(deleted);
  });

  it('IR-10/14 已有词本选择读取失败不误报创建，重选不写入', async () => {
    const { path, pathA, pathB, checks, create, before } = await setup();
    checks.mockRejectedValueOnce(new Error('read'));
    const option = screen.getByRole('option', { name: '同名' });
    fireEvent.click(option);
    expect((await screen.findByRole('alert')).textContent).not.toContain('已创建');
    expect(path()).toBe(pathA);
    fireEvent.click(option);
    await waitFor(() => expect(path()).toBe(pathB));
    expect(create).not.toHaveBeenCalled();
    expect(await snapshot()).toEqual(before);
  });

  it('IR-11/14 创建事务回滚，允许用户重新创建同名词本', async () => {
    const { before, path, create, submit, committed } = await setup();
    const abort = () => { throw new Error('abort creating'); };
    db.wordbooks.hook('creating', abort);
    try {
      submit();
      expect((await screen.findByRole('alert')).textContent).not.toContain('已创建');
      expect(await snapshot()).toEqual(before);
    } finally {
      db.wordbooks.hook('creating').unsubscribe(abort);
    }
    submit();
    await screen.findByRole('button', { name: '选择目标单词本，当前为 同名' });
    expect(create).toHaveBeenCalledTimes(2);
    expect(path()).toBe(bookImportPath((await committed(1)).id));
  });

  it('IR-13/14 退出部分成功后允许另一次明确的同名创建', async () => {
    const { before, path, create, submit, checks, committed } = await setup();
    checks.mockRejectedValueOnce(unavailable());
    submit();
    await screen.findByText(/代次暂不可用/);
    const first = await committed();
    await userEvent.setup().keyboard('{Enter}{Enter}');
    expect(create).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '返回选择已有词本' }));
    submit();
    await screen.findByRole('button', { name: '选择目标单词本，当前为 同名' });
    expect(create).toHaveBeenCalledTimes(2);
    const second = await create.mock.results[1].value;
    expect(first.id).not.toBe(second.id);
    expect(path()).toBe(bookImportPath(second.id));
    const rows = [...before.tables.wordbooks, first, second].sort((x, y) => x.id.localeCompare(y.id));
    expect(await snapshot()).toEqual({ ...before, tables: { ...before.tables, wordbooks: rows } });
  });

  it.each(['离页重入', 'A→B→A'])('IR-12 列表失败迟到，%s 保留新输入和选择器', async scenario => {
    const { path, pathA, pathB, create, submit, committed, go } = await setup();
    const gate = deferred();
    const list = vi.spyOn(books, 'listWordbooks').mockImplementationOnce(async () => {
      await gate.promise;
      throw new Error('late');
    });
    submit();
    await waitFor(() => expect(list).toHaveBeenCalledOnce());
    await committed();
    const baseline = await snapshot();
    await go(scenario === 'A→B→A' ? pathB : '/search');
    await go(pathA);
    fireEvent.click(await screen.findByRole('button', { name: '选择目标单词本，当前为 甲本' }));
    fireEvent.change(screen.getByLabelText('新建单词本'), { target: { value: '新输入' } });
    gate.resolve();
    await settled();
    expect(path()).toBe(pathA);
    expect(screen.getByDisplayValue('新输入')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(create).toHaveBeenCalledOnce();
    expect(await snapshot()).toEqual(baseline);
  });
});


describe('PR30 第二轮导入草稿保护', () => {
  const button = (name: string) => screen.getByRole('button', { name });
  const target = (name: string) => screen.findByRole('button', { name: '选择目标单词本，当前为 ' + name });
  const recover = () => fireEvent.click(button('返回原目标并保留草稿'));
  const retry = () => fireEvent.click(button('重新核对并选择'));

  async function csv(name = 'proof.csv', word = 'banana') {
    fireEvent.click(screen.getByRole('radio', { name: '文件' }));
    const bytes = new TextEncoder().encode('编号;英文列\n1;' + word);
    const file = new File([bytes], name, { type: 'text/csv' });
    if (typeof file.arrayBuffer !== 'function') {
      Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.buffer });
    }
    fireEvent.change(screen.getByLabelText('选择导入文件'), { target: { files: [file] } });
    fireEvent.click(screen.getByRole('radio', { name: '分号' }));
    fireEvent.click(screen.getByRole('radio', { name: '首行是表头' }));
    fireEvent.click(await screen.findByRole('radio', { name: '英文列' }));
    await screen.findByText(/共 1 行数据 · 识别到 1 个单词/);
    return file;
  }

  async function setup({ paste = false, manual = false, failLoad = false } = {}) {
    const a = await books.createWordbook('甲本');
    const c = await books.createWordbook('同名');
    await books.addWordbookWords(c.id, ['word:v1:apple']);
    const baseline = await snapshot();
    let navigate!: NavigateFunction;
    function Path() {
      navigate = useNavigate();
      return <output data-testid="draft-path">{useLocation().pathname}</output>;
    }
    const pathA = bookImportPath(a.id);
    const pathC = bookImportPath(c.id);
    render(<MemoryRouter initialEntries={[pathA]}><Path /><App /></MemoryRouter>);
    const path = () => screen.getByTestId('draft-path').textContent;
    const go = async (url: string) => act(async () => { await navigate(url); });
    await target('甲本');
    const fileImport = vi.spyOn(imports, 'importWordFile');
    const textImport = vi.spyOn(imports, 'importWordInput');
    if (paste) {
      fireEvent.click(screen.getByRole('radio', { name: '批量粘贴' }));
      fireEvent.change(screen.getByLabelText('粘贴单词列表'), { target: { value: 'apple apple banana' } });
      await screen.findByText('识别到 3 个单词');
    } else {
      await csv();
    }
    fireEvent.click(await target('甲本'));
    await screen.findByRole('option', { name: '同名' });
    const create = vi.spyOn(books, 'createWordbook');
    const get = books.getWordbook;
    const lookup = vi.spyOn(books, 'getWordbook').mockImplementationOnce(get);
    if (failLoad) lookup.mockRejectedValueOnce(new Error('read destination'));
    const gate = deferred();
    const entered = deferred();
    const read = generation.getDataGeneration;
    const checks = vi.spyOn(generation, 'getDataGeneration');
    if (manual) checks.mockRejectedValueOnce(new Error('first read'));
    checks.mockImplementationOnce(read).mockImplementationOnce(async () => {
      const captured = await read();
      entered.resolve();
      await gate.promise;
      return captured;
    });
    fireEvent.change(screen.getByLabelText('新建单词本'), { target: { value: '同名' } });
    fireEvent.click(button('创建'));
    if (manual) {
      await screen.findByText(/无需重复创建/);
      retry();
    }
    await entered.promise;
    const b = await create.mock.results[0].value as typeof a;
    expect(lookup).toHaveBeenCalledWith(b.id);
    expect(checks).toHaveBeenCalledTimes(manual ? 3 : 2);
    expect(hasAppWrites()).toBe(!manual);
    expect(await snapshot()).toEqual({ ...baseline, tables: { ...baseline.tables,
      wordbooks: [a, b, c].sort((x, y) => x.id.localeCompare(y.id)) } });
    const release = async (waitForWrites = true) => {
      await act(async () => { gate.resolve(); });
      if (waitForWrites) await waitFor(() => expect(hasAppWrites()).toBe(false));
    };
    async function unchanged(after: Awaited<ReturnType<typeof snapshot>>) {
      expect(await snapshot()).toEqual(after);
      expect(create).toHaveBeenCalledOnce();
      expect(textImport).not.toHaveBeenCalled();
      expect(fileImport).not.toHaveBeenCalled();
    }
    return { a, b, c, pathA, pathC, path, go, release, unchanged, checks, fileImport, create };
  }

  it.each([false, true])('DR-1/2/3/11 最后核对期间删除，手动=%s，保留文件和 CSV 选项', async manual => {
    const t = await setup({ manual });
    await books.deleteWordbook(t.b.id);
    const deleted = await snapshot();
    await t.release();
    await screen.findByText('目标词本已不可用');
    expect(t.path()).toBe(t.pathA);
    recover();
    await target('甲本');
    expect(screen.getByText('proof.csv')).toBeTruthy();
    expect(screen.getByRole('cell', { name: 'banana' })).toBeTruthy();
    for (const name of ['分号', '首行是表头', '英文列']) {
      expect(screen.getByRole('radio', { name }).getAttribute('aria-checked')).toBe('true');
    }
    expect(await screen.findByText('可新增 1 个单词，目标已有 0 个')).toBeTruthy();
    expect((button('开始导入') as HTMLButtonElement).disabled).toBe(false);
    await t.unchanged(deleted);
  });

  it.each([false, true])('DR-4/5/6 粘贴草稿按真实成员重算，原本也被删=%s', async removeA => {
    const t = await setup({ paste: true });
    await books.deleteWordbook(t.b.id);
    if (removeA) await books.deleteWordbook(t.a.id);
    const deleted = await snapshot();
    await t.release();
    await screen.findByText('目标词本已不可用');
    recover();
    if (removeA) {
      await screen.findByText(/原目标也已不可用/);
      fireEvent.click(button('重新选择目标词本'));
      fireEvent.click(await screen.findByRole('option', { name: /同名/ }));
    }
    await target(removeA ? '同名' : '甲本');
    expect(t.path()).toBe(removeA ? t.pathC : t.pathA);
    expect(screen.getByDisplayValue('apple apple banana')).toBeTruthy();
    expect(await screen.findByText(removeA ? '可新增 1 个单词，目标已有 1 个' : '可新增 2 个单词，目标已有 0 个')).toBeTruthy();
    await t.unchanged(deleted);
  });

  it('DR-7 最后核对期间改名，沿用创建返回的 ID 和真实新名', async () => {
    const t = await setup();
    await books.renameWordbook(t.b.id, '改名后');
    const renamed = await snapshot();
    await t.release();
    await target('改名后');
    expect(t.path()).toBe(bookImportPath(t.b.id));
    expect(screen.getByText('proof.csv')).toBeTruthy();
    await t.unchanged(renamed);
  });

  it('DR-8 原代次已读出但未交付时静默恢复，相同 ID 也阻止旧导航', async () => {
    const t = await setup();
    const restore = await prepareSilentRestore();
    await restore();
    const restored = await snapshot();
    expect(restored.tables.wordbooks).toContainEqual(t.b);
    await t.release();
    await screen.findByText(/数据已恢复，先前创建/);
    expect(t.path()).toBe(t.pathA);
    expect(screen.queryByRole('button', { name: '重新核对并选择' })).toBeNull();
    await t.unchanged(restored);
  });

  it('DR-9/11 目标加载失败、代次暂不可用与真实缺失分开，只读重试', async () => {
    const t = await setup({ failLoad: true });
    const before = await snapshot();
    await t.release();
    await screen.findByText(/暂时无法选择该目标/);
    expect(screen.queryByText(/已不可用|已不存在|数据已恢复/)).toBeNull();
    t.checks.mockRejectedValueOnce(new generation.DataGenerationError('generation-unavailable'));
    retry();
    await screen.findByText(/代次暂不可用/);
    expect(screen.queryByText(/已不可用|已不存在|数据已恢复/)).toBeNull();
    retry();
    await target('同名');
    expect(t.path()).toBe(bookImportPath(t.b.id));
    expect(screen.getByText('proof.csv')).toBeTruthy();
    await t.unchanged(before);
  });

  it.each(['同址重入', 'A→B→A'])('DR-10 %s 后迟到操作不覆盖新文件或新选择器', async route => {
    const t = await setup();
    await books.deleteWordbook(t.b.id);
    const baseline = await snapshot();
    await t.go(route === '同址重入' ? '/search' : t.pathC);
    if (route === '同址重入') {
      const leaveDialog = await screen.findByRole('dialog', { name: '尚有未导入的内容' });
      fireEvent.click(within(leaveDialog).getByRole('button', { name: '放弃并离开' }));
    }
    if (route === 'A→B→A') await target('同名');
    await t.go(t.pathA);
    await target('甲本');
    await csv('next.csv', 'apple');
    fireEvent.click(await target('甲本'));
    fireEvent.change(screen.getByLabelText('新建单词本'), { target: { value: '新选择' } });
    await t.release();
    expect(t.path()).toBe(t.pathA);
    expect(screen.getByDisplayValue('新选择')).toBeTruthy();
    expect(screen.getByText('next.csv')).toBeTruthy();
    expect(screen.queryByText('目标词本已不可用')).toBeNull();
    await t.unchanged(baseline);
  });

  it('DR-10 迟到手动核对不能释放新文件导入锁或提交旧文件', async () => {
    const write = imports.importWordFile;
    const t = await setup({ manual: true });
    await books.deleteWordbook(t.b.id);
    const before = await snapshot();
    await t.go(t.pathC);
    await target('同名');
    await t.go(t.pathA);
    await target('甲本');
    const next = await csv('next.csv', 'apple');
    const lock = deferred();
    t.fileImport.mockImplementationOnce(async (...args) => {
      await lock.promise;
      return write(...args);
    });
    const submit = button('开始导入');
    fireEvent.click(submit);
    await t.release(false);
    expect(hasAppWrites()).toBe(true);
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    fireEvent.submit(submit.closest('form')!);
    expect(t.fileImport).toHaveBeenCalledOnce();
    expect(t.fileImport.mock.calls[0][0]).toBe(t.a.id);
    expect(t.fileImport.mock.calls[0][1]).toBe(next);
    expect(t.path()).toBe(t.pathA);
    expect(await snapshot()).toEqual(before);
    const originalMembers = await db.wordbookMembers.toArray();
    lock.resolve();
    await screen.findByText('导入结果');
    await waitFor(() => expect(hasAppWrites()).toBe(false));
    const members = [...originalMembers, { wordbookId: t.a.id, wordId: 'word:v1:apple', position: 0 }]
      .sort((a, b) => a.wordbookId.localeCompare(b.wordbookId));
    expect(await snapshot()).toEqual({ ...before, tables: { ...before.tables, wordbookMembers: members } });
  });

  it('DR-8 目标丢失后恢复，禁止继续旧代次选择', async () => {
    const t = await setup();
    await books.deleteWordbook(t.b.id);
    await t.release();
    await screen.findByText('目标词本已不可用');
    await (await prepareSilentRestore())();
    const restored = await snapshot();
    recover();
    await screen.findByText('数据已恢复');
    expect(screen.queryByRole('button', { name: '重新选择目标词本' })).toBeNull();
    expect(t.path()).toBe(t.pathA);
    await t.unchanged(restored);
  });

  it('DR-12 不存在的直接地址没有草稿恢复入口', async () => {
    const before = await snapshot();
    renderApp('/books/missing/import');
    await screen.findByText('找不到目标单词本');
    expect(screen.queryByText(/保留草稿/)).toBeNull();
    fireEvent.click(button('返回单词本列表'));
    await waitFor(() => expect(screen.queryByText('找不到目标单词本')).toBeNull());
    expect(await snapshot()).toEqual(before);
  });
});
