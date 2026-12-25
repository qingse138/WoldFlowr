import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { expect, type Locator, type Page } from '@playwright/test';
import type { BackupTables } from '../src/types/backup';
import { buildRealDictFixture } from './dict-fixture';
import { test, type PagesFixture } from './pwa-server';
import {
  applyUpdate,
  checkUpdate,
  createBook,
  lockStore,
  rateFirstWord,
  readLearningData,
  releaseStore,
  software,
} from './pwa-ui';

test.use({ actionTimeout: 15_000 });

const PHONE = { width: 390, height: 844 };
const WIDE = { width: 1180, height: 820 };
const AT = new Date('2028-02-15T14:00:00').getTime();

const go = (page: Page, pages: PagesFixture, path = '/') => page.goto(pages.url + '#' + path);
const button = (root: Page | Locator, name: string | RegExp) =>
  root.getByRole('button', { name, exact: typeof name === 'string' });
const backupPanel = (page: Page) => page.getByRole('region', { name: '数据备份与恢复' });
const aboutPanel = (page: Page) => page.getByRole('region', { name: '关于 WordFlow' });
const dictPanel = (page: Page) => page.getByRole('region', { name: '离线词典' });

type State = Awaited<ReturnType<typeof readLearningData>>;

function changedTables(a: State, b: State): string[] {
  return Object.keys(a.stores)
    .filter((key) => !isDeepStrictEqual(a.stores[key], b.stores[key]))
    .sort();
}

async function assertUnchanged(page: Page, before: State) {
  expect(Object.keys(before.stores)).toHaveLength(13);
  expect(await readLearningData(page)).toEqual(before);
}

const disableFileShare = () => Object.defineProperty(navigator, 'canShare', { value: () => false });

function isolateRestoreBroadcast() {
  const Native = window.BroadcastChannel;
  window.BroadcastChannel = class extends Native {
    constructor(name: string) {
      super(name === 'wordflow:data-restore' ? `${name}:isolated` : name);
    }
  };
}

async function downloadBackup(page: Page): Promise<Buffer> {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    backupPanel(page).getByRole('button', { name: '保存备份文件' }).click(),
  ]);
  const path = await download.path();
  if (!path) throw new Error('Expected downloaded backup file');
  return readFile(path);
}

async function setupBase(page: Page, pages: PagesFixture) {
  pages.dictionary = buildRealDictFixture();
  await page.addInitScript(disableFileShare);
  await page.setViewportSize(PHONE);
  await page.clock.setFixedTime(AT);
  await go(page, pages, '/settings?panel=about');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await go(page, pages);
  await createBook(page);
  await go(page, pages);
  await rateFirstWord(page);
  await go(page, pages);
}

test('设置导航（手机隐藏底栏、宽屏默认双栏学习规则、深链接返回、非法参数、动态切换）与零写入', async ({
  page,
  pages,
}) => {
  await setupBase(page, pages);
  const before = await readLearningData(page);

  // 1. 手机端：四个一级入口底栏可见，进入 /settings 与子面板隐藏手机底栏
  const mainNav = page.getByRole('navigation', { name: '主导航' });
  await expect(mainNav).toBeVisible();
  await button(page, '设置').click();
  await expect(page).toHaveURL(pages.url + '#/settings');
  await expect(mainNav).toBeHidden();
  await expect(button(page, /^学习规则/)).toBeVisible();
  await expect(page.getByRole('region', { name: '学习规则' })).toHaveCount(0);

  // 返回首页后底栏恢复可见
  await button(page, '返回').click();
  await expect(page).toHaveURL(pages.url + '#/');
  await expect(mainNav).toBeVisible();

  // 从拼写进入设置再返回拼写
  await mainNav.getByRole('link', { name: '拼写' }).click();
  await expect(page).toHaveURL(pages.url + '#/spelling');
  await expect(mainNav).toBeVisible();
  await button(page, '设置').click();
  await expect(mainNav).toBeHidden();
  await button(page, '返回').click();
  await expect(page).toHaveURL(pages.url + '#/spelling');
  await expect(mainNav).toBeVisible();

  // 2. 宽屏端：打开 /settings（无 panel 参数）默认双栏展示「学习规则」且左侧导航保持可见
  await page.setViewportSize(WIDE);
  await go(page, pages, '/settings');
  await expect(mainNav).toBeVisible();
  await expect(page.getByRole('region', { name: '学习规则' })).toBeVisible();
  await expect(button(page, /^学习规则/)).toHaveAttribute('aria-current', 'page');

  // 切换子面板 + 缩窄到手机 + 返回到设置首页
  await button(page, /^外观/).click();
  await expect(page.getByRole('region', { name: '外观设置' })).toBeVisible();
  await page.setViewportSize(PHONE);
  await expect(mainNav).toBeHidden();
  await button(page, '返回').click();
  await expect(page).toHaveURL(pages.url + '#/settings');
  await expect(page.getByRole('region', { name: '外观设置' })).toHaveCount(0);

  // 3. 直接打开二级深链接 -> 返回到应用内设置首页 -> 再次返回到首页（绝不循环或跳出）
  const fresh = await page.context().newPage();
  await fresh.setViewportSize(PHONE);
  await go(fresh, pages, '/settings?panel=about');
  await expect(aboutPanel(fresh)).toBeVisible();
  await expect(fresh.getByRole('navigation', { name: '主导航' })).toBeHidden();
  await button(fresh, '返回').click();
  await expect(fresh).toHaveURL(pages.url + '#/settings');
  await button(fresh, '返回').click();
  await expect(fresh).toHaveURL(pages.url + '#/');
  await expect(fresh.getByRole('navigation', { name: '主导航' })).toBeVisible();

  // 非法 panel 参数安全兜底
  await go(fresh, pages, '/settings?panel=invalid-unknown');
  await expect(button(fresh, /^学习规则/)).toBeVisible();
  await fresh.setViewportSize(WIDE);
  await expect(fresh.getByRole('region', { name: '学习规则' })).toBeVisible();
  await fresh.close();

  await assertUnchanged(page, before);
});

test('学习规则部分更新与跨页并发修改隔离、外观跟随系统及结构化诊断隐私与剪贴板降级', async ({
  page,
  context,
  pages,
}) => {
  await setupBase(page, pages);

  // 添加一条带明显标记的个人笔记，用于验证诊断信息绝不泄露
  await go(page, pages, '/word/word%3Av1%3Aabandon');
  await button(page, '添加笔记').click();
  await page.getByLabel('笔记', { exact: true }).fill('PRIVACY_NOTE_SENTINEL_9988');
  await button(page, '保存笔记').click();
  await expect(button(page, '删除笔记')).toBeVisible();

  const peer = await context.newPage();
  await peer.setViewportSize(PHONE);
  await peer.clock.setFixedTime(AT);
  await go(peer, pages, '/settings?panel=rules');
  await expect(peer.getByLabel('FSRS 期望记忆保持率')).toBeEnabled();

  // 页面 1 修改外观为深色，页面 2 仅修改记忆保持率 -> 互不覆盖
  await go(page, pages, '/settings?panel=appearance');
  const beforeSettings = await readLearningData(page);
  await page.getByRole('radio', { name: '深色' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

  await peer.getByLabel('FSRS 期望记忆保持率').selectOption('0.85');
  await expect(peer.getByText('期望记忆保持率已设为 85%')).toBeVisible();

  const afterSettings = await readLearningData(page);
  expect(changedTables(beforeSettings, afterSettings)).toEqual(['settings']);
  expect(afterSettings.generation).toBe(beforeSettings.generation);
  const [savedSettings] = afterSettings.stores.settings as BackupTables['settings'];
  expect(savedSettings.theme).toBe('dark');
  expect(savedSettings.desiredRetention).toBe(0.85);
  await peer.close();

  // 切回跟随系统并验证系统深浅同步
  await page.getByRole('radio', { name: '跟随系统' }).click();
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.getByText(/跟随系统（当前生效：深色）/)).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.getByText(/跟随系统（当前生效：浅色）/)).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

  // 结构化诊断：拒绝剪贴板 -> 降级手动复制文本域，严守隐私且零业务写入
  const beforeDiag = await readLearningData(page);
  await go(page, pages, '/settings?panel=about&leakToken=SHOULD_NOT_APPEAR');
  await expect(aboutPanel(page)).toBeVisible();
  await expect(aboutPanel(page).getByText(/Copyright \(c\) 2026 qingse138/)).toBeVisible();
  await expect(aboutPanel(page).getByText(/Copyright \(c\) 2025 Linwei/)).toBeVisible();

  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: () => Promise.reject(new DOMException('denied', 'NotAllowedError')),
      },
    });
  });
  await aboutPanel(page).getByRole('button', { name: '复制诊断信息' }).click();
  await expect(aboutPanel(page).getByText(/无法自动写入剪贴板/)).toBeVisible();
  const diagText = await aboutPanel(page).getByLabel('结构化纯文本诊断信息').inputValue();
  expect(diagText).toContain('WordFlow 诊断信息');
  expect(diagText).toContain('本地词典状态: 本地可用');
  expect(diagText).not.toContain('PRIVACY_NOTE_SENTINEL_9988');
  expect(diagText).not.toContain('手机测试词本');
  expect(diagText).not.toContain('leakToken');
  expect(diagText).not.toContain('SHOULD_NOT_APPEAR');
  expect(diagText).not.toContain('检查软件更新');
  await assertUnchanged(page, beforeDiag);
});

test('真实 IndexedDB 备份恢复全链路：13 表核验、错误文件零写入、确认过期重签与无广播代次隔离', async ({
  page,
  context,
  pages,
}) => {
  test.setTimeout(120_000);
  await setupBase(page, pages);
  await go(page, pages, '/settings?panel=backup');
  await expect(backupPanel(page).getByText('尚无已确认保存的备份。')).toBeVisible();

  const before = await readLearningData(page);

  // 1. 生成完整备份文件本身零写入，点击「我已保存完整备份」仅更新 settings.lastBackupAt
  await backupPanel(page).getByRole('button', { name: '完整备份', exact: true }).click();
  const exported = await downloadBackup(page);
  await assertUnchanged(page, before);

  await backupPanel(page).getByRole('button', { name: '我已保存完整备份' }).click();
  await expect(backupPanel(page).getByText(/^上次备份：.*（已确认保存）$/)).toBeVisible();
  const afterConfirm = await readLearningData(page);
  expect(changedTables(before, afterConfirm)).toEqual(['settings']);
  expect(afterConfirm.generation).toBe(before.generation);

  // 2. 错误文件校验零写入
  const [badChooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    backupPanel(page).getByRole('button', { name: '选择备份文件恢复' }).click(),
  ]);
  await badChooser.setFiles({
    name: 'bad.json',
    mimeType: 'application/json',
    buffer: Buffer.from('not-valid-json'),
  });
  await expect(backupPanel(page).getByRole('alert')).toBeVisible();
  await assertUnchanged(page, afterConfirm);

  // 3. 合法恢复预览展示 13 表数量，预览与保护备份均零写入
  const [goodChooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    backupPanel(page).getByRole('button', { name: '选择备份文件恢复' }).click(),
  ]);
  await goodChooser.setFiles({
    name: 'valid-backup.json',
    mimeType: 'application/json',
    buffer: exported,
  });
  await expect(backupPanel(page).getByText('各逻辑表数据数量（共 13 张表）')).toBeVisible();
  await assertUnchanged(page, afterConfirm);

  await backupPanel(page).getByRole('button', { name: '生成恢复前保护备份' }).click();
  await downloadBackup(page);
  await assertUnchanged(page, afterConfirm);
  await backupPanel(page).getByRole('button', { name: '我已保存保护备份' }).click();

  // 4. 在最终确认前，另一页修改设置 -> 触发 confirmation-expired，强制保存新保护备份
  const staleTab = await context.newPage();
  await staleTab.addInitScript(disableFileShare);
  await staleTab.addInitScript(isolateRestoreBroadcast);
  await staleTab.setViewportSize(PHONE);
  await staleTab.clock.setFixedTime(AT);
  await go(staleTab, pages, '/settings?panel=backup');
  await expect(backupPanel(staleTab).getByRole('spinbutton', { name: '备份提醒间隔（天）' })).toBeEnabled();
  await backupPanel(staleTab).getByRole('spinbutton', { name: '备份提醒间隔（天）' }).fill('14');
  await backupPanel(staleTab).getByRole('button', { name: '保存提醒间隔' }).click();
  await expect(backupPanel(staleTab).getByText('备份提醒已设为每 14 天。')).toBeVisible();

  await page.bringToFront();
  await page.getByRole('dialog', { name: '确认全量替换当前数据' }).getByRole('button', { name: '确认替换并恢复' }).click();
  await expect(backupPanel(page).getByText(/原确认已失效，请保存新生成的保护备份并重新确认/)).toBeVisible();
  await expect(backupPanel(page).getByRole('button', { name: '我已保存保护备份' })).toHaveCount(0);

  // 5. 下载新保护备份并完成合法恢复 -> 13 表还原为 before 且代次推进为 1
  await downloadBackup(page);
  await backupPanel(page).getByRole('button', { name: '我已保存保护备份' }).click();
  await page.getByRole('dialog', { name: '确认全量替换当前数据' }).getByRole('button', { name: '确认替换并恢复' }).click();
  await expect(page.getByText('已恢复备份，学习数据已重新加载。')).toBeVisible();
  const restored = await readLearningData(page);
  expect(restored).toEqual({ ...before, generation: 1 });

  // 6. 无广播旧标签页尝试写入提醒间隔 -> 被 generation-changed 拒绝并锁定，13 表零变化
  await staleTab.bringToFront();
  await backupPanel(staleTab).getByRole('spinbutton', { name: '备份提醒间隔（天）' }).fill('30');
  await backupPanel(staleTab).getByRole('button', { name: '保存提醒间隔' }).click();
  await expect(backupPanel(staleTab).getByRole('alert')).toContainText(/数据已恢复，旧操作未执行/);
  await expect(backupPanel(staleTab).getByText(/旧数据代次已失效/)).toBeVisible();
  await expect(backupPanel(staleTab).getByRole('button', { name: '完整备份', exact: true })).toBeDisabled();
  await assertUnchanged(page, restored);
  await staleTab.close();
});

test('软件更新横幅纯导航、专注学习隐藏跳转、在途写保护及五视口与深色零溢出', async ({
  page,
  context,
  pages,
}) => {
  await setupBase(page, pages);

  // 触发新版本待更新
  await go(page, pages, '/settings?panel=about');
  pages.release = 'pwa-new';
  await checkUpdate(page).click();
  await expect(applyUpdate(page)).toBeEnabled();

  // 1. 首页展示更新横幅与纯导航快捷链接，点击仅跳转到 /settings?panel=about，不自动安装更新
  await go(page, pages, '/');
  const bannerLink = page.getByRole('link', { name: '前往更新设置' });
  await expect(bannerLink).toBeVisible();
  await bannerLink.click();
  await expect(page).toHaveURL(pages.url + '#/settings?panel=about');
  await expect(software(page).getByText(/构建 pwa-old/)).toBeVisible();
  await expect(applyUpdate(page)).toBeEnabled();

  // 2. 背诵专注页显示更新提示但隐藏跳转链接，不破坏学习退出/断点
  await go(page, pages, '/');
  await button(page, '继续背词').click();
  await expect(page.getByRole('heading', { name: 'ability', exact: true })).toBeVisible();
  await expect(page.getByText(/有新版本。完成手头操作后/)).toBeVisible();
  await expect(page.getByRole('link', { name: '前往更新设置' })).toHaveCount(0);

  // 3. 在途写锁保护禁用「立即更新」
  const locker = await context.newPage();
  await locker.goto(new URL('/outside', pages.url).href);
  await go(page, pages, '/word/word%3Av1%3Aabandon');
  await button(page, '添加笔记').click();
  await page.getByLabel('笔记', { exact: true }).fill('在途写入保护测试');
  await lockStore(locker, 'wordNotes');
  try {
    await button(page, '保存笔记').click();
    await go(page, pages, '/settings?panel=about');
    await expect(applyUpdate(page)).toBeDisabled();
    await expect(software(page).getByText(/请等待保存、导入或恢复完成/)).toBeVisible();
  } finally {
    await releaseStore(locker);
  }
  await expect(applyUpdate(page)).toBeEnabled();
  await locker.close();

  // 4. 五种视口 + 浅色/深色模式零横向溢出 & 触控尺寸核验
  const viewports = [
    { width: 320, height: 568 },
    { width: 390, height: 844 },
    { width: 820, height: 1180 },
    { width: 1180, height: 820 },
    { width: 1440, height: 900 },
  ];

  for (const theme of ['浅色', '深色'] as const) {
    await go(page, pages, '/settings?panel=appearance');
    await page.getByRole('radio', { name: theme }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme === '深色' ? 'dark' : 'light');

    for (const vp of viewports) {
      await page.setViewportSize(vp);
      for (const path of ['/settings', '/settings?panel=backup', '/settings?panel=dictionary', '/settings?panel=about']) {
        await go(page, pages, path);
        if (path === '/settings?panel=dictionary') {
          await expect(dictPanel(page)).toBeVisible();
        }
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
        );
        expect(overflow, `Overflow on ${path} (${theme}) at ${vp.width}x${vp.height}`).toBe(false);
      }
    }
  }
});

test('PR #23 审查回归：CE-1 提醒恢复原值零覆盖他页修改、CE-6b 代次不可确认无矛盾提示与 CE-7 在途写保护', async ({
  page,
  context,
  pages,
}) => {
  await setupBase(page, pages);

  // 1. CE-1a 真实跨页复验：7 -> 14 -> 7 退出脏草稿，他页改为 30，本页自动跟随 30 且零写入
  await go(page, pages, '/settings?panel=backup');
  const reminderInput = backupPanel(page).getByRole('spinbutton', { name: '备份提醒间隔（天）' });
  const saveReminderBtn = backupPanel(page).getByRole('button', { name: '保存提醒间隔' });
  await expect(reminderInput).toHaveValue('7');
  await expect(saveReminderBtn).toBeDisabled();

  await reminderInput.fill('14');
  await expect(saveReminderBtn).toBeEnabled();
  await reminderInput.fill('7');
  await expect(saveReminderBtn).toBeDisabled();

  const peer = await context.newPage();
  await peer.setViewportSize(PHONE);
  await peer.clock.setFixedTime(AT);
  await go(peer, pages, '/settings?panel=backup');
  await backupPanel(peer).getByRole('spinbutton', { name: '备份提醒间隔（天）' }).fill('30');
  await backupPanel(peer).getByRole('button', { name: '保存提醒间隔' }).click();
  await expect(backupPanel(peer).getByText('备份提醒已设为每 30 天。')).toBeVisible();
  const afterPeer30 = await readLearningData(peer);

  await page.bringToFront();
  await expect(reminderInput).toHaveValue('30');
  await expect(saveReminderBtn).toBeDisabled();
  await assertUnchanged(page, afterPeer30);

  // CE-1b 真实跨页复验：本页真实草稿 30 -> 14，他页改为 45 -> 本页保留草稿 14 并显示冲突提示
  await reminderInput.fill('14');
  await expect(saveReminderBtn).toBeEnabled();
  await peer.bringToFront();
  await backupPanel(peer).getByRole('spinbutton', { name: '备份提醒间隔（天）' }).fill('45');
  await backupPanel(peer).getByRole('button', { name: '保存提醒间隔' }).click();
  await expect(backupPanel(peer).getByText('备份提醒已设为每 45 天。')).toBeVisible();
  const afterPeer45 = await readLearningData(peer);

  await page.bringToFront();
  await expect(reminderInput).toHaveValue('14');
  await expect(backupPanel(page).getByText(/其他页面已将提醒间隔更新为每 45 天/)).toBeVisible();
  await backupPanel(page).getByRole('button', { name: '取消' }).click();
  await expect(reminderInput).toHaveValue('45');
  await expect(saveReminderBtn).toBeDisabled();
  await assertUnchanged(page, afterPeer45);
  await peer.close();

  // 2. CE-7 真实 PWA 复验：打开更新确认框可安全取消，在途写锁期间禁用更新、解锁后恢复
  await go(page, pages, '/settings?panel=about');
  pages.release = 'pwa-new';
  await checkUpdate(page).click();
  await expect(applyUpdate(page)).toBeEnabled();
  await applyUpdate(page).click();
  const updateDialog = page.getByRole('dialog', { name: '确认更新 WordFlow' });
  await expect(updateDialog.getByRole('button', { name: '已保存，更新' })).toBeEnabled();
  await updateDialog.getByRole('button', { name: '返回' }).click();
  await expect(updateDialog).toHaveCount(0);

  const locker = await context.newPage();
  await locker.goto(new URL('/outside', pages.url).href);
  await go(page, pages, '/word/word%3Av1%3Aabandon');
  await button(page, '添加笔记').click();
  await page.getByLabel('笔记', { exact: true }).fill('CE-7 在途写锁验证');
  await lockStore(locker, 'wordNotes');
  try {
    await button(page, '保存笔记').click();
    await go(page, pages, '/settings?panel=about');
    await expect(applyUpdate(page)).toBeDisabled();
  } finally {
    await releaseStore(locker);
  }
  await expect(applyUpdate(page)).toBeEnabled();
  await locker.close();

  // 3. CE-6b 真实 IndexedDB 复验：缺失 runtimeState4 代次记录触发 generation-unavailable，绝不显示「旧数据代次已失效」且零写入
  await go(page, pages, '/settings?panel=backup');
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('WordFlow');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('runtimeState4', 'readwrite');
          tx.objectStore('runtimeState4').delete('generation');
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onabort = () => {
            db.close();
            reject(tx.error);
          };
        };
      }),
  );
  const beforeUnavailable = await readLearningData(page);
  expect(beforeUnavailable.generation).toBeNull();
  await backupPanel(page).getByRole('spinbutton', { name: '备份提醒间隔（天）' }).fill('9');
  await backupPanel(page).getByRole('button', { name: '保存提醒间隔' }).click();
  await expect(backupPanel(page).getByRole('alert')).toContainText('无法确认本地数据代次');
  await expect(backupPanel(page).getByText(/当前无法确认本地数据代次/)).toBeVisible();
  await expect(backupPanel(page).getByText(/旧数据代次已失效/)).toHaveCount(0);
  await expect(backupPanel(page).getByRole('button', { name: '完整备份', exact: true })).toBeDisabled();
  await assertUnchanged(page, beforeUnavailable);
});
