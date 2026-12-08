// Run with node scripts/smoke-fsrs.mjs after installing the Playwright WebKit browser.
import assert from 'node:assert/strict';
import { webkit } from '@playwright/test';
import { build } from 'vite';

const bundle = await build({
  configFile: false, logLevel: 'error',
  build: { write: false, lib: { entry: 'src/lib/fsrs.ts', formats: ['es'] },
    rolldownOptions: { output: { codeSplitting: false } } },
});
const adapterCode = bundle[0].output.find(chunk => chunk.type === 'chunk' && chunk.isEntry).code;
const browser = await webkit.launch();
try {
  const page = await browser.newPage();
  await page.addInitScript(() => Object.defineProperty(globalThis, 'Temporal', { value: undefined }));
  await page.route('http://wordflow.test/**', route => {
    const module = route.request().url().endsWith('adapter.js');
    return route.fulfill(module
      ? { contentType: 'text/javascript', body: adapterCode }
      : { contentType: 'text/html', body: '<title>FSRS smoke</title>' });
  });
  await page.goto('http://wordflow.test/');
  const result = await page.evaluate(async () => {
    const { createFsrsAdapter } = await import('/adapter.js');
    const adapter = await createFsrsAdapter();
    const at = new Date('2026-12-08T06:00:00Z');
    const word = 'word:v1:smoke';
    const card = adapter.newCard(word, at);
    const choices = adapter.preview(word, card, at);
    const review = adapter.review(word, card, 'Easy', at);
    const again = adapter.review(word, JSON.parse(JSON.stringify(review)), 'Again', new Date(review.dueAt));
    return { temporal: typeof globalThis.Temporal, ratings: choices.map(item => item.rating),
      review: review.state, again: again.state, recall: adapter.retrievability(review, new Date(review.dueAt)) };
  });
  assert.deepEqual(result.ratings, ['Again', 'Hard', 'Good', 'Easy']);
  assert.equal(result.temporal, 'undefined');
  assert.equal(result.review, 'review');
  assert.equal(result.again, 'relearning');
  assert.ok(result.recall > 0 && result.recall < 1);
  console.log('WebKit', browser.version(), result);
} finally {
  await browser.close();
}
