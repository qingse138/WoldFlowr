import { readFile } from 'node:fs/promises';
import { expect, type Locator, type Page } from '@playwright/test';
import { parseCsv } from '../src/lib/csv';
import type { BackupTables } from '../src/types/backup';
import type { LearningRecordsJsonDocument } from '../src/types/export';
import { buildRealDictFixture } from './dict-fixture';
import { test, type PagesFixture } from './pwa-server';
import { createBook, rateFirstWord, readLearningData, software } from './pwa-ui';

test.use({ actionTimeout: 15_000 });

const PHONE = { width: 390, height: 844 };
const WIDE = { width: 1180, height: 820 };
const AT = new Date('2028-02-15T14:00:00').getTime();

const go = (page: Page, pages: PagesFixture, path = '/') => page.goto(pages.url + '#' + path);
const button = (root: Page | Locator, name: string | RegExp) =>
  root.getByRole('button', { name, exact: typeof name === 'string' });

type State = Awaited<ReturnType<typeof readLearningData>>;

async function assertUnchanged(page: Page, before: State) {
  expect(Object.keys(before.stores)).toHaveLength(13);
  expect(await readLearningData(page)).toEqual(before);
}

const installShareController = () => {
  (window as unknown as { __shareMode: 'off' | 'cancel' | 'fail' }).__shareMode = 'off';
  Object.defineProperty(navigator, 'canShare', {
    configurable: true,
    value: () => (window as unknown as { __shareMode: string }).__shareMode !== 'off',
  });
  Object.defineProperty(navigator, 'share', {
    configurable: true,
    value: async () => {
      const mode = (window as unknown as { __shareMode: string }).__shareMode;
      if (mode === 'cancel') {
        throw new DOMException('Share cancelled by user', 'AbortError');
      }
      if (mode === 'fail') {
        throw new Error('Synthetic share failure');
      }
    },
  });
};

function isolateRestoreBroadcast() {
  const Native = window.BroadcastChannel;
  window.BroadcastChannel = class extends Native {
    constructor(name: string) {
      super(name === 'wordflow:data-restore' ? `${name}:isolated` : name);
    }
  };
}

async function captureDownload(
  page: Page,
  trigger: Locator,
): Promise<{ filename: string; bytes: Buffer; text: string }> {
  const [download] = await Promise.all([page.waitForEvent('download'), trigger.click()]);
  const filePath = await download.path();
  if (!filePath) throw new Error('Expected downloaded file path');
  const bytes = await readFile(filePath);
  return {
    filename: download.suggestedFilename(),
    bytes,
    text: bytes.toString('utf8'),
  };
}

async function setupBase(page: Page, pages: PagesFixture) {
  pages.dictionary = buildRealDictFixture();
  await page.addInitScript(installShareController);
  await page.setViewportSize(PHONE);
  await page.clock.setFixedTime(AT);
  await go(page, pages, '/settings?panel=about');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await go(page, pages);
  await createBook(page);
}

test('1. 导出指定非当前词本不改当前本，核验真实 TXT/CSV 字节、BOM、转义、公式安全与 13 表零写入', async ({
  page,
  pages,
}) => {
  await setupBase(page, pages);

  // Create a second non-active wordbook with custom formula-injection word, note, and real dictionary words.
  await go(page, pages, '/books');
  await page.getByRole('button', { name: '新建单词本' }).click();
  const createDialog = page.getByRole('dialog', { name: '新建单词本' });
  await createDialog.getByLabel('单词本名称').fill('非当前导出词本');
  await createDialog.getByRole('button', { name: '创建单词本' }).click();
  await expect(createDialog).toHaveCount(0);

  // Import words in a specific order into this non-active book.
  await button(page, '导入单词').click();
  await page.getByRole('radio', { name: '批量粘贴' }).click();
  await page.getByLabel('粘贴单词列表').fill('ability, abandon');
  await button(page, '开始导入').click();
  await expect(page.getByText('导入结果')).toBeVisible();

  // Add a custom word containing a formula trigger & comma/quotes, and add it to the non-active wordbook.
  await go(page, pages, '/custom/new');
  await page.getByLabel('单词', { exact: true }).fill('=SUM(A1:A2)');
  await page.getByLabel('中文释义（选填）').fill('+公式释义, "带引号"');
  await button(page, '选择其他单词本…').click();
  const picker = page.getByRole('dialog', { name: '选择目标单词本' });
  await picker.getByRole('option', { name: /非当前导出词本/ }).click();
  await button(page, '创建词条').click();
  await expect(page.getByRole('heading', { name: '=SUM(A1:A2)', exact: true })).toBeVisible();

  // Add a personal note with formula trigger & multiline text to 'ability'.
  await go(page, pages, '/word/word%3Av1%3Aability');
  await button(page, '添加笔记').click();
  await page.getByLabel('笔记', { exact: true }).fill('=cmd|" /C calc"!A0\n中文多行笔记');
  await button(page, '保存笔记').click();
  await expect(button(page, '删除笔记')).toBeVisible();

  // Navigate back to browse the non-active wordbook (active wordbook is still the first one created by createBook).
  await go(page, pages, '/books');
  await page.getByRole('button', { name: /切换浏览单词本/ }).click();
  const browserDialog = page.getByRole('dialog', { name: '选择浏览单词本' });
  await browserDialog.getByRole('option', { name: /非当前导出词本/ }).click();
  await expect(page.getByText(/仅浏览/)).toBeVisible();

  // Record exact 13-table snapshot before any export action.
  const before = await readLearningData(page);
  const activeBefore = (before.stores.settings as BackupTables['settings'])[0].activeWordbookId;
  const nonActiveBook = (before.stores.wordbooks as BackupTables['wordbooks']).find(
    (b) => b.name === '非当前导出词本',
  )!;
  expect(nonActiveBook.id).not.toBe(activeBefore);

  // Open wordbook management menu -> 导出单词本.
  await button(page, '单词本更多操作').click();
  await page.getByRole('button', { name: /导出单词本/ }).click();

  const dialog = page.getByRole('dialog', { name: '导出单词本' });
  await expect(dialog.getByText(/非当前导出词本/)).toBeVisible();
  await expect(dialog.getByText(/不会改变当前学习词本/)).toBeVisible();
  await expect(dialog.getByText(/不能替代完整备份/)).toBeVisible();

  // 1A. Download TXT and verify exact order & content (no BOM, no headers, original position order).
  await expect(dialog.getByLabel('TXT 导出预览')).toHaveText('ability\nabandon\n=SUM(A1:A2)');
  await button(dialog, '生成 TXT 文件').click();
  const txtDl = await captureDownload(page, button(dialog, '下载导出文件'));
  expect(txtDl.filename).toMatch(/^wordflow-wordbook-非当前导出词本-\d{8}-\d{6}\.txt$/);
  expect(txtDl.bytes[0]).not.toBe(0xef); // No UTF-8 BOM in TXT
  expect(txtDl.text).toBe('ability\nabandon\n=SUM(A1:A2)');

  // 1B. Switch to CSV -> check 个人笔记 -> verify privacy reminder -> download CSV and parse bytes!
  await dialog.getByRole('radio', { name: 'CSV 表格' }).click();
  await expect(dialog.getByRole('region', { name: '已生成的单词本导出文件' })).toHaveCount(0);
  const noteCheck = dialog.getByRole('checkbox', { name: '个人笔记' });
  await expect(noteCheck).not.toBeChecked();
  await noteCheck.check();
  await expect(dialog.getByText(/导出文件为本地明文/)).toBeVisible();

  await button(dialog, '生成 CSV 文件').click();
  const csvDl = await captureDownload(page, button(dialog, '下载导出文件'));
  expect(csvDl.filename).toMatch(/\.csv$/);
  // UTF-8 BOM (EF BB BF)
  expect([csvDl.bytes[0], csvDl.bytes[1], csvDl.bytes[2]]).toEqual([0xef, 0xbb, 0xbf]);
  const parsedCsv = [...parseCsv(csvDl.text)];
  expect(parsedCsv[0]).toEqual(['单词', '音标', '中文释义', '个人笔记']);
  expect(parsedCsv[1][0]).toBe('ability');
  expect(parsedCsv[1][3]).toBe('\'=cmd|" /C calc"!A0\n中文多行笔记');
  expect(parsedCsv[2][0]).toBe('abandon');
  expect(parsedCsv[3][0]).toBe("'=SUM(A1:A2)");
  expect(parsedCsv[3][2]).toBe('\'+公式释义, "带引号"');

  // Assert zero writes across all 13 user logical tables & generation, and activeWordbookId unchanged!
  await assertUnchanged(page, before);
});

test('2. 学习记录导出（CSV/JSON 真实文件核验、统计快捷入口、分享取消/失败降级、独立 JSON 被完整恢复拒绝且零写入）', async ({
  page,
  pages,
}) => {
  await setupBase(page, pages);

  // Create real recall rating + real spelling submission + real consolidation rating.
  await go(page, pages);
  await rateFirstWord(page);

  // Real spelling round with a distinctive typed answer that MUST NOT appear in exported learning records.
  await go(page, pages, '/spelling');
  await button(page, '编辑每日拼写目标').click();
  await page.getByRole('spinbutton', { name: '每日拼写目标' }).fill('2');
  await button(page, '保存计划').click();
  await expect(page.getByText(/已完成 \d+ \/ 2 词/)).toBeVisible();
  await button(page, '开始练习').click();
  await page.getByRole('textbox', { name: '拼写答案' }).fill('abandon');
  await button(page, '提交答案').click();
  await expect(page.getByLabel('答案反馈')).toBeVisible();

  // Real consolidation round.
  await go(page, pages, '/consolidation');
  await button(page, '开始练习').click();
  await button(page, '显示释义').click();
  await button(page, '认识').click();
  await expect(page.getByText(/巩固完成|本轮总结|开始新一轮/)).toBeVisible();

  const before = await readLearningData(page);
  expect((before.stores.settings as BackupTables['settings'])[0].lastBackupAt).toBeNull();

  // 2A. Open via Statistics lightweight shortcut -> /export/records.
  await go(page, pages, '/statistics');
  await page.getByRole('button', { name: /导出学习记录/ }).click();
  await expect(page).toHaveURL(/#\/export\/records/);

  const mainExport = page.getByRole('main', { name: '导出学习记录' });
  await expect(mainExport.getByText(/共 3 条记录/)).toBeVisible();

  // Download CSV and verify real parsed contents.
  await button(mainExport, '生成 CSV 文件').click();
  const csvDl = await captureDownload(page, button(mainExport, '下载导出文件'));
  expect([csvDl.bytes[0], csvDl.bytes[1], csvDl.bytes[2]]).toEqual([0xef, 0xbb, 0xbf]);
  const rows = [...parseCsv(csvDl.text)];
  expect(rows).toHaveLength(4); // header + 3 real records (recall + spelling + consolidation)
  expect(rows[0]).toEqual([
    '学习日',
    '记录时间',
    '学习模块',
    '单词',
    '任务或练习类型',
    '原始评分',
    '评分说明',
    '所属词本',
    '答题结果',
    '答题用时（毫秒）',
  ]);
  expect(rows.some((r) => r[2] === '背诵' && r[8] === '' && r[9] === '')).toBe(true);
  expect(rows.some((r) => r[2] === '拼写' && /^\d+$/.test(r[9]))).toBe(true);
  expect(rows.some((r) => r[2] === '今日巩固' && /^\d+$/.test(r[9]))).toBe(true);

  // 2B. Test system share cancel & fail -> preserve file -> fallback download JSON!
  await page.evaluate(() => {
    (window as unknown as { __shareMode: string }).__shareMode = 'cancel';
  });
  await mainExport.getByRole('radio', { name: 'JSON 结构化记录' }).click();
  await expect(mainExport.getByLabel('学习记录 JSON 预览')).toBeVisible();
  await button(mainExport, '生成 JSON 文件').click();

  await button(mainExport, '分享或保存文件').click();
  await expect(mainExport.getByText(/已取消系统分享。文件仍保留在当前页面/)).toBeVisible();

  // Share failure keeps file & allows download fallback.
  await page.evaluate(() => {
    (window as unknown as { __shareMode: string }).__shareMode = 'fail';
  });
  await button(mainExport, '分享或保存文件').click();
  await expect(mainExport.getByText(/未能打开系统分享，已保留生成的文件/)).toBeVisible();

  const jsonDl = await captureDownload(page, button(mainExport, '改用下载'));
  expect(jsonDl.filename).toMatch(/^wordflow-learning-records-all-.*\.json$/);
  const doc = JSON.parse(jsonDl.text) as LearningRecordsJsonDocument;
  expect(doc.format).toBe('wordflow-learning-records');
  expect(doc.formatVersion).toBe(1);
  expect(doc.summary.totalRecords).toBe(3);
  expect(doc.summary.counts).toEqual({ recall: 1, spelling: 1, consolidation: 1 });
  expect('tables' in doc).toBe(false);
  expect('answer' in doc.records.spelling[0]).toBe(false);

  // 2C. Feed the downloaded independent JSON into Settings -> Full Backup Restore -> MUST be rejected!
  await go(page, pages, '/settings?panel=backup');
  const backupRegion = page.getByRole('region', { name: '数据备份与恢复' });
  await backupRegion.locator('input[type="file"]').setInputFiles({
    name: jsonDl.filename,
    mimeType: 'application/json',
    buffer: jsonDl.bytes,
  });
  await expect(backupRegion.getByText('这不是 WordFlow 完整备份。')).toBeVisible();
  await expect(backupRegion.getByText('恢复预览', { exact: true })).toHaveCount(0);
  await expect(backupRegion.getByRole('button', { name: '生成恢复前保护备份' })).toHaveCount(0);

  // Independent export must NEVER change lastBackupAt or any of the 13 user logical tables or generation!
  await assertUnchanged(page, before);
});

test('3. 无广播完整恢复后旧导出预览与文件立即失效锁定，且 5 视口与深色模式零横向溢出', async ({
  page,
  context,
  pages,
}) => {
  await setupBase(page, pages);
  await go(page, pages);
  await rateFirstWord(page);

  // Generate a real full backup in page 1 so we can perform a real full restore later.
  await go(page, pages, '/settings?panel=backup');
  const backupRegion = page.getByRole('region', { name: '数据备份与恢复' });
  await button(backupRegion, '完整备份').click();
  const fullBackup = await captureDownload(page, button(backupRegion, '保存备份文件'));

  // Open an isolated peer tab on /settings?panel=export (no BroadcastChannel restore notification).
  const peer = await context.newPage();
  await peer.addInitScript(installShareController);
  await peer.addInitScript(isolateRestoreBroadcast);
  await peer.setViewportSize(PHONE);
  await peer.clock.setFixedTime(AT);
  await go(peer, pages, '/settings?panel=export');
  const peerExport = peer.getByRole('region', { name: '导出学习记录' });
  await expect(peerExport.getByRole('table', { name: '学习记录 CSV 预览' })).toBeVisible();
  await button(peerExport, '生成 CSV 文件').click();
  await expect(peerExport.getByRole('region', { name: '已生成的学习记录导出文件' })).toBeVisible();

  // Perform a real full restore in page 1 (advances persisted generation 0 -> 1).
  await backupRegion.locator('input[type="file"]').setInputFiles({
    name: fullBackup.filename,
    mimeType: 'application/json',
    buffer: fullBackup.bytes,
  });
  await button(backupRegion, '生成恢复前保护备份').click();
  await captureDownload(page, button(backupRegion, '保存备份文件'));
  await button(backupRegion, '我已保存保护备份').click();
  const confirmDialog = page.getByRole('dialog', { name: '确认全量替换当前数据' });
  await button(confirmDialog, '确认替换并恢复').click();
  await expect(page.getByText(/已恢复备份|备份已恢复/)).toBeVisible();

  // Bring peer tab back to foreground -> must immediately detect generation change, lock UI, and drop stale file!
  await peer.bringToFront();
  await peer.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(peerExport.getByText(/数据已发生完整恢复，旧预览与旧导出文件已失效/)).toBeVisible();
  await expect(peerExport.getByRole('region', { name: '已生成的学习记录导出文件' })).toHaveCount(0);
  await peer.close();

  // Check zero horizontal overflow across 320x568, 390x844, 820x1180, 1180x820, 1440x900 + dark mode.
  await go(page, pages, '/settings?panel=export');
  const viewports = [
    { width: 320, height: 568 },
    PHONE,
    { width: 820, height: 1180 },
    WIDE,
    { width: 1440, height: 900 },
  ];
  for (const vp of viewports) {
    await page.setViewportSize(vp);
    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(scrollWidth, `overflow at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(vp.width);
  }
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize(PHONE);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(PHONE.width);
});

test('4. PR #24 真实浏览器核验：100 词本第 80 词笔记更新使旧文件失效、关闭重开私人字段恢复默认零泄漏且 13 表零写入', async ({
  page,
  pages,
}) => {
  await setupBase(page, pages);

  // Seed a 100-word book with custom words and existing notes N1-1..N1-100.
  await page.evaluate(async (at) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('WordFlow');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(
          ['user4_wordbooks', 'user4_wordbookMembers', 'user4_customWords', 'user4_wordNotes'],
          'readwrite',
        );
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
        tx.objectStore('user4_wordbooks').add({ id: 'wb-100-e2e', name: '百词复核本', createdAt: at });
        const members = tx.objectStore('user4_wordbookMembers');
        const custom = tx.objectStore('user4_customWords');
        const notes = tx.objectStore('user4_wordNotes');
        for (let i = 0; i < 100; i++) {
          const idx = String(i + 1).padStart(3, '0');
          const word = `e2eword${idx}`;
          const wordId = `word:v1:${word}`;
          members.add({ wordbookId: 'wb-100-e2e', wordId, position: i });
          custom.add({
            id: wordId,
            word,
            normalizedWord: word,
            phonetic: `ph${idx}`,
            translation: `释义${idx}`,
            definition: '',
            partOfSpeech: 'n',
          });
          notes.add({
            wordId,
            text: `笔记N1-${i + 1}`,
            examples: [`例句E1-${i + 1}`],
            updatedAt: at,
          });
        }
      });
    } finally {
      db.close();
    }
  }, AT);

  const baseline1 = await readLearningData(page);
  await go(page, pages, '/books/wb-100-e2e');
  await page.getByRole('button', { name: '单词本更多操作' }).click();
  await page.getByRole('button', { name: /导出单词本/ }).click();

  const dialog = page.getByRole('dialog', { name: '导出单词本' });
  await expect(dialog.getByLabel('TXT 导出预览')).toBeVisible();
  await dialog.getByRole('radio', { name: 'CSV 表格' }).click();
  await dialog.getByRole('checkbox', { name: '个人笔记' }).click();
  await expect(dialog.getByRole('table', { name: 'CSV 导出预览' })).toBeVisible();

  await button(dialog, '生成 CSV 文件').click();
  const resultRegion = dialog.getByRole('region', { name: '已生成的单词本导出文件' });
  await expect(resultRegion).toBeVisible();
  const dlA = await captureDownload(page, button(resultRegion, '下载导出文件'));
  expect(dlA.bytes[0]).toBe(0xef);
  expect(dlA.bytes[1]).toBe(0xbb);
  expect(dlA.bytes[2]).toBe(0xbf);
  const rowsA = [...parseCsv(dlA.text.slice(1))];
  expect(rowsA).toHaveLength(101);
  expect(rowsA[80][0]).toBe('e2eword080');
  expect(rowsA[80][3]).toBe('笔记N1-80');
  await assertUnchanged(page, baseline1);

  // Legitimate peer mutation: update 80th word's existing note N1-80 -> N2-80 (counts & first 5 unchanged).
  await page.evaluate(async (at) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('WordFlow');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['user4_wordNotes'], 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
        tx.objectStore('user4_wordNotes').put({
          wordId: 'word:v1:e2eword080',
          text: '笔记N2-80',
          examples: ['例句E1-80'],
          updatedAt: at + 1000,
        });
      });
    } finally {
      db.close();
    }
  }, AT);
  const baseline2 = await readLearningData(page);

  // Foreground return MUST invalidate stale file A!
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(dialog.getByText(/本地数据已更新，旧导出文件已失效/)).toBeVisible();
  await expect(resultRegion).toHaveCount(0);

  // Regenerate file B and verify actual CSV bytes now contain N2-80.
  await button(dialog, '生成 CSV 文件').click();
  await expect(resultRegion).toBeVisible();
  const dlB = await captureDownload(page, button(resultRegion, '下载导出文件'));
  const rowsB = [...parseCsv(dlB.text.slice(1))];
  expect(rowsB).toHaveLength(101);
  expect(rowsB[80][3]).toBe('笔记N2-80');
  expect(dlB.text).not.toContain('笔记N1-80');

  // Close & reopen same wordbook -> MUST reset to TXT & default CSV fields with ZERO private data leakage!
  await dialog.getByRole('button', { name: '关闭' }).last().click();
  await expect(dialog).toHaveCount(0);

  await page.getByRole('button', { name: '单词本更多操作' }).click();
  await page.getByRole('button', { name: /导出单词本/ }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('radio', { name: 'TXT 纯单词' })).toHaveAttribute('aria-checked', 'true');

  await dialog.getByRole('radio', { name: 'CSV 表格' }).click();
  await expect(dialog.getByRole('checkbox', { name: '个人笔记' })).not.toBeChecked();
  await expect(dialog.getByRole('checkbox', { name: '个人例句' })).not.toBeChecked();
  await expect(dialog.getByRole('checkbox', { name: '背诵学习状态' })).not.toBeChecked();
  await expect(dialog.getByText(/导出文件为本地明文/)).toHaveCount(0);

  await button(dialog, '生成 CSV 文件').click();
  await expect(resultRegion).toBeVisible();
  const dlDefault = await captureDownload(page, button(resultRegion, '下载导出文件'));
  const rowsDefault = [...parseCsv(dlDefault.text.slice(1))];
  expect(rowsDefault).toHaveLength(101);
  expect(rowsDefault[0]).toEqual(['单词', '音标', '中文释义']);
  expect(dlDefault.text).not.toContain('笔记N2-80');
  expect(dlDefault.text).not.toContain('例句E1-80');

  await assertUnchanged(page, baseline2);
});

test('5. PR #24 真实浏览器核验：部分导出缺失成员变更需重新授权，无广播恢复前台复核阻断旧词本文件交付', async ({
  page,
  context,
  pages,
}) => {
  await setupBase(page, pages);

  // Seed 4-word book with 3 resolvable custom words + 1 unresolvable wordId.
  await page.evaluate(async (at) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('WordFlow');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(
          ['user4_wordbooks', 'user4_wordbookMembers', 'user4_customWords'],
          'readwrite',
        );
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
        tx.objectStore('user4_wordbooks').add({ id: 'wb-part-e2e', name: '缺失授权本', createdAt: at });
        const members = tx.objectStore('user4_wordbookMembers');
        const custom = tx.objectStore('user4_customWords');
        for (const [idx, w] of ['keepone', 'keeptwo', 'keepthree'].entries()) {
          const id = `word:v1:${w}`;
          custom.add({
            id,
            word: w,
            normalizedWord: w,
            phonetic: '',
            translation: `译-${w}`,
            definition: '',
            partOfSpeech: 'n',
          });
          members.add({ wordbookId: 'wb-part-e2e', wordId: id, position: idx });
        }
        members.add({ wordbookId: 'wb-part-e2e', wordId: 'word:v1:missingalpha', position: 3 });
      });
    } finally {
      db.close();
    }
  }, AT);

  const baseline1 = await readLearningData(page);
  await go(page, pages, '/books/wb-part-e2e');
  await page.getByRole('button', { name: '单词本更多操作' }).click();
  await page.getByRole('button', { name: /导出单词本/ }).click();

  const dialog = page.getByRole('dialog', { name: '导出单词本' });
  await expect(dialog.getByText(/无法解析 1 词/)).toBeVisible();
  const optIn1 = dialog.getByRole('checkbox', { name: /仅导出可解析的 3 个词条（跳过 1 个无法解析词条）/ });
  await expect(optIn1).not.toBeChecked();
  await optIn1.click();
  await button(dialog, '生成 TXT 文件').click();
  const resultRegion = dialog.getByRole('region', { name: '已生成的单词本导出文件' });
  const dl3 = await captureDownload(page, button(resultRegion, '下载导出文件'));
  expect(dl3.text.split('\n')).toEqual(['keepone', 'keeptwo', 'keepthree']);
  await assertUnchanged(page, baseline1);

  // Peer causes 2 more members to become unresolvable (1 missing -> 3 missing).
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('WordFlow');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['user4_customWords'], 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
        tx.objectStore('user4_customWords').delete('word:v1:keeptwo');
        tx.objectStore('user4_customWords').delete('word:v1:keepthree');
      });
    } finally {
      db.close();
    }
  });
  const baseline2 = await readLearningData(page);

  // Foreground return MUST invalidate old partial authorization & old file!
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const optIn3 = dialog.getByRole('checkbox', { name: /仅导出可解析的 1 个词条（跳过 3 个无法解析词条）/ });
  await expect(optIn3).toBeVisible();
  await expect(optIn3).not.toBeChecked();
  await expect(button(dialog, '生成 TXT 文件')).toBeDisabled();
  await expect(resultRegion).toHaveCount(0);

  // Re-authorize explicitly and verify actual downloaded TXT contains only 'keepone'.
  await optIn3.click();
  await button(dialog, '生成 TXT 文件').click();
  const dl1 = await captureDownload(page, button(resultRegion, '下载导出文件'));
  expect(dl1.text).toBe('keepone');
  await assertUnchanged(page, baseline2);

  // Silent (no-broadcast) full restore while peer tab has a generated wordbook export file:
  // generate backup on page 1, open isolated peer tab with generated file, restore on page 1,
  // then dispatch focus + same-event-loop click on peer download button -> ZERO download triggered!
  await go(page, pages, '/settings?panel=backup');
  const backupRegion = page.getByRole('region', { name: '数据备份与恢复' });
  await button(backupRegion, '完整备份').click();
  const fullBackup = await captureDownload(page, button(backupRegion, '保存备份文件'));

  const peer = await context.newPage();
  await peer.addInitScript(installShareController);
  await peer.addInitScript(isolateRestoreBroadcast);
  await peer.setViewportSize(PHONE);
  await peer.clock.setFixedTime(AT);
  await go(peer, pages, '/books/wb-part-e2e');
  await peer.getByRole('button', { name: '单词本更多操作' }).click();
  await peer.getByRole('button', { name: /导出单词本/ }).click();
  const peerDialog = peer.getByRole('dialog', { name: '导出单词本' });
  await peerDialog.getByRole('checkbox', { name: /仅导出可解析的 1 个词条/ }).click();
  await button(peerDialog, '生成 TXT 文件').click();
  const peerResult = peerDialog.getByRole('region', { name: '已生成的单词本导出文件' });
  await expect(peerResult).toBeVisible();

  // Track URL.createObjectURL calls on peer to guarantee zero stale blob delivery!
  await peer.evaluate(() => {
    (window as unknown as { __blobUrls: number }).__blobUrls = 0;
    const orig = URL.createObjectURL.bind(URL);
    URL.createObjectURL = ((obj: Blob | MediaSource) => {
      (window as unknown as { __blobUrls: number }).__blobUrls += 1;
      return orig(obj);
    }) as typeof URL.createObjectURL;
  });

  // Restore on page 1 -> advances generation 0 -> 1.
  await backupRegion.locator('input[type="file"]').setInputFiles({
    name: fullBackup.filename,
    mimeType: 'application/json',
    buffer: fullBackup.bytes,
  });
  await button(backupRegion, '生成恢复前保护备份').click();
  await captureDownload(page, button(backupRegion, '保存备份文件'));
  await button(backupRegion, '我已保存保护备份').click();
  const confirmDialog = page.getByRole('dialog', { name: '确认全量替换当前数据' });
  await button(confirmDialog, '确认替换并恢复').click();
  await expect(page.getByText(/已恢复备份|备份已恢复/)).toBeVisible();

  const afterRestoreBaseline = await readLearningData(page);
  expect(afterRestoreBaseline.generation).toBe(1);

  // Same-event-loop focus + download click on peer MUST NOT deliver the stale file!
  await peer.bringToFront();
  await peer.evaluate(() => {
    const btn = Array.from(document.querySelectorAll('button')).find((el) =>
      el.textContent?.includes('下载导出文件'),
    );
    window.dispatchEvent(new Event('focus'));
    btn?.click();
  });
  await expect(peerDialog.getByText(/数据已发生完整恢复，旧预览与旧导出文件已失效/)).toBeVisible();
  await expect(peerResult).toHaveCount(0);
  expect(await peer.evaluate(() => (window as unknown as { __blobUrls: number }).__blobUrls)).toBe(0);

  await peer.close();
  await assertUnchanged(page, afterRestoreBaseline);
});
