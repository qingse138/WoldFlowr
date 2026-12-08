// Run with node scripts/smoke-fsrs.mjs after installing the Playwright WebKit browser.
import assert from 'node:assert/strict';
import { webkit } from '@playwright/test';
import { build } from 'vite';

const bundle = await build({
  configFile: false, logLevel: 'error',
  build: { write: false, lib: {
    entry: { adapter: 'src/lib/fsrs.ts', sessions: 'src/services/recall-sessions.ts', storage: 'src/db/instance.ts' },
    formats: ['es'], fileName: (_format, entry) => entry + '.js',
  } },
});
const modules = new Map(bundle[0].output.filter(chunk => chunk.type === 'chunk').map(chunk => ['/' + chunk.fileName, chunk.code]));
const browser = await webkit.launch();
try {
  const context = await browser.newContext();
  await context.addInitScript(() => Object.defineProperty(globalThis, 'Temporal', { value: undefined }));
  await context.route('http://localhost/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<title>FSRS smoke</title>' });
    const code = modules.get(path);
    return code ? route.fulfill({ contentType: 'text/javascript', body: code }) : route.fulfill({ status: 404 });
  });
  const page = await context.newPage();
  const tab = await context.newPage();
  await Promise.all([page.goto('http://localhost/'), tab.goto('http://localhost/')]);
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

  const input = await page.evaluate(async () => {
    const { db } = await import('/storage.js');
    const { startRecallSession } = await import('/sessions.js');
    await db.wordbooks.add({ id: 'book', name: 'Smoke', createdAt: 1 });
    await db.settings.put({ id: 'app', activeWordbookId: 'book' });
    await db.wordbookMembers.add({ wordId: 'word:v1:smoke', wordbookId: 'book', position: 0 });
    const view = await startRecallSession('book');
    return { sessionId: view.session.id, operationId: view.current.operationId, rating: 'Easy' };
  });
  const rate = async request => (await import('/sessions.js')).rateRecall(request);
  const [first, retry] = await Promise.all([page.evaluate(rate, input), tab.evaluate(rate, input)]);
  assert.deepEqual(first, retry);
  await tab.reload();
  const persisted = await tab.evaluate(async id => {
    const { db } = await import('/storage.js');
    const { getRecallSession } = await import('/sessions.js');
    const { state, session } = await getRecallSession(id);
    return { state, position: session.position, reviews: await db.recallReviews.count(),
      reps: (await db.recallCards.get('word:v1:smoke')).fsrs.reps };
  }, input.sessionId);
  assert.deepEqual(persisted, { state: 'completed', position: 1, reviews: 1, reps: 1 });
  console.log('Two tabs, IndexedDB after reload', persisted);
} finally {
  await browser.close();
}
