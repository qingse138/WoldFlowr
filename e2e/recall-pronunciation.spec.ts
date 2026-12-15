import { expect, type Page } from '@playwright/test';
import { buildRealDictFixture } from './dict-fixture';
import { test } from './pwa-server';
import { createBook, readLearningData, software } from './pwa-ui';
import { installSpeechEngine } from './speech-engine';

test.use({ actionTimeout: 15_000 });

const failure = (page: Page) => page.getByText('发音失败，请稍后重试。', { exact: true });
const voice = (page: Page, word: string, accent = '英') =>
  page.getByRole('button', { name: `${accent}音朗读 ${word}`, exact: true });

async function rate(page: Page, label: string) {
  await page.getByRole('button', { name: '显示释义' }).click();
  await page.getByRole('button', { name: new RegExp(`^${label}`) }).click();
}

async function deliver(page: Page, index: number, error?: SpeechSynthesisErrorCode) {
  await page.evaluate(async ({ index, error }) => {
    window.wordFlowTestSpeech.finish(index, error);
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  }, { index, error });
}

test('背诵 P3：题目推进、同词重现和离页均隔离迟到的发音回调', async ({ page, context, pages }) => {
  pages.dictionary = buildRealDictFixture();
  await installSpeechEngine(context);
  await page.goto(pages.url + '#/settings?panel=all');
  await expect(software(page).getByText('可完整离线使用')).toBeVisible();
  await page.goto(pages.url + '#/');
  await createBook(page);
  await page.goto(pages.url + '#/');
  await page.getByRole('button', { name: '开始背词' }).click();

  const first = voice(page, 'abandon');
  const second = voice(page, 'ability', '美');
  await first.click();
  await expect(first).toHaveAttribute('aria-pressed', 'true');
  await rate(page, '不认识');
  await expect(second).toBeVisible();
  const beforeCallbacks = await readLearningData(page);
  await deliver(page, 0, 'synthesis-failed');
  await expect(failure(page)).toHaveCount(0);
  await second.click();
  await deliver(page, 0);
  await expect(second).toHaveAttribute('aria-pressed', 'true');
  await deliver(page, 1, 'synthesis-failed');
  await expect(second).toHaveAttribute('aria-pressed', 'false');
  await expect(failure(page)).toBeVisible();
  expect(await readLearningData(page)).toEqual(beforeCallbacks);

  await rate(page, '熟练');
  await expect(first).toHaveAttribute('aria-pressed', 'false');
  await expect(failure(page)).toHaveCount(0);
  await first.click();
  await deliver(page, 0, 'synthesis-failed');
  await expect(first).toHaveAttribute('aria-pressed', 'true');
  await expect(failure(page)).toHaveCount(0);

  // Changing retention invalidates this operation while the displayed word stays abandon.
  const settings = await context.newPage();
  await settings.goto(pages.url + '#/settings?panel=all');
  await settings.getByLabel('FSRS 期望记忆保持率').selectOption('0.88');
  await expect(settings.getByText('期望记忆保持率已设为 88%')).toBeVisible();
  await settings.close();
  await page.bringToFront();
  const refreshedSettings = await readLearningData(page);
  await rate(page, '不认识');
  await expect(page.getByRole('button', { name: '显示释义' })).toBeVisible();
  await expect(first).toHaveAttribute('aria-pressed', 'false');
  await first.click();
  await deliver(page, 2, 'synthesis-failed');
  await expect(first).toHaveAttribute('aria-pressed', 'true');
  await expect(failure(page)).toHaveCount(0);
  expect(await readLearningData(page)).toEqual(refreshedSettings);

  // Only abandon remains. Again pauses the round before a new presentation of abandon.
  await rate(page, '不认识');
  await page.getByRole('button', { name: '继续巩固' }).click();
  await expect(first).toHaveAttribute('aria-pressed', 'false');
  await first.click();
  await deliver(page, 3);
  await expect(first).toHaveAttribute('aria-pressed', 'true');
  await voice(page, 'abandon', '美').click();
  await deliver(page, 4, 'synthesis-failed');
  await expect(voice(page, 'abandon', '美')).toHaveAttribute('aria-pressed', 'true');
  await expect(failure(page)).toHaveCount(0);

  const beforeLeave = await readLearningData(page);
  await page.getByRole('button', { name: '返回首页' }).click();
  await page.getByRole('button', { name: '继续背词' }).click();
  await page.getByRole('button', { name: '继续巩固' }).click();
  await first.click();
  await deliver(page, 5, 'synthesis-failed');
  const engineState = await page.evaluate(() => {
    const state = window.wordFlowTestSpeech;
    return { active: state.active?.lang, cancels: state.cancels, calls: state.calls.map(call => [call.text, call.lang]) };
  });
  expect(engineState).toEqual({
    active: 'en-GB', cancels: 7, calls: [
      ['abandon', 'en-GB'], ['ability', 'en-US'], ['abandon', 'en-GB'],
      ['abandon', 'en-GB'], ['abandon', 'en-GB'], ['abandon', 'en-US'], ['abandon', 'en-GB'],
    ],
  });
  await expect(first).toHaveAttribute('aria-pressed', 'true');
  await expect(failure(page)).toHaveCount(0);
  expect(await readLearningData(page)).toEqual(beforeLeave);
});
