import 'fake-indexeddb/auto';
import { expect, it } from 'vitest';
import { userStore, WordFlowDatabase } from '../db/database';
import { createWordId } from '../lib/word-identity';
import { createDictionaryService } from './dictionary';
import { createWordbookService } from './wordbooks';
import { createWordImportService } from './word-import';

it('matches, adds and imports identities without walking tens of thousands of review rows', async () => {
  const db = new WordFlowDatabase('word-identity-performance-test');
  let reviewKeyVisits = 0;
  db.use({
    stack: 'dbcore',
    name: 'count-review-keys',
    create(core) {
      return {
        ...core,
        table(name) {
          const table = core.table(name);
          if (name !== userStore('recallReviews') && name !== userStore('spellingReviews')) return table;
          return {
            ...table,
            openCursor(request) {
              return table.openCursor(request).then((cursor) => {
                if (!cursor) return null;
                return Object.create(cursor, {
                  start: { value: (onNext: () => void) => cursor.start(() => {
                    reviewKeyVisits++;
                    if (reviewKeyVisits > 128) throw new Error('Word matching walked too many review keys.');
                    onNext();
                  }) },
                });
              });
            },
          };
        },
      };
    },
  });

  try {
    const dictionary = createDictionaryService(db);
    const wordbooks = createWordbookService(db);
    const importer = createWordImportService(db);
    const source = await wordbooks.createWordbook('History fixture');
    const destination = await wordbooks.createWordbook('Destination');
    const reviewOnly = createWordId('ZooHistory');
    const ids = Array.from({ length: 4_000 }, (_, index) => createWordId(`History${index}`));
    await db.wordbookMembers.bulkAdd(ids.map((wordId, position) => ({ wordbookId: source.id, wordId, position })));

    const entries = [...ids, reviewOnly];
    for (let offset = 0; offset < 20_000; offset += 1000) {
      const rows = Array.from({ length: 1000 }, (_, index) => ({
        id: `review-${offset + index}`,
        wordId: entries[(offset + index) % entries.length],
        sessionId: 'fixture',
        studyDate: '2026-12-08' as const,
        reviewedAt: offset + index,
        rating: 'Good' as const,
      }));
      await db.recallReviews.bulkAdd(rows.map((row) => ({ ...row, task: 'review' })));
      await db.spellingReviews.bulkAdd(rows);
    }

    const direct = await dictionary.saveCustomWord({ word: 'bound', translation: 'fixture' });
    await expect(dictionary.lookupWord('zoohistory')).resolves.toMatchObject({ kind: 'matched', entry: { wordId: reviewOnly } });
    await expect(dictionary.lookupWord('unrecorded')).resolves.toEqual({ kind: 'missing' });
    await expect(dictionary.getWordDetails(reviewOnly)).resolves.toMatchObject({ wordId: reviewOnly });
    await expect(wordbooks.addWordbookWords(destination.id, [direct.id])).resolves.toEqual({ added: 1, duplicate: 0 });
    await expect(wordbooks.addWordbookWords(destination.id, [reviewOnly])).resolves.toEqual({ added: 1, duplicate: 0 });
    await expect(importer.importWords(destination.id, ['zoohistory', 'history0', 'unrecorded'])).resolves.toMatchObject({
      counts: { total: 3, added: 2, duplicate: 1, unmatched: 2 },
      items: [{ wordId: reviewOnly, status: 'duplicate' }, { wordId: ids[0] }, { input: 'unrecorded', status: 'unmatched' }],
    });
    expect(reviewKeyVisits).toBeGreaterThan(0);
    expect(reviewKeyVisits).toBeLessThanOrEqual(128);
    expect(await db.recallReviews.count()).toBe(20_000);
    expect(await db.spellingReviews.count()).toBe(20_000);
  } finally {
    await db.delete();
  }
}, 15_000);
