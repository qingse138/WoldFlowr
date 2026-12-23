import type { WordFlowDatabase } from '../db/database';
import { db } from '../db/instance';
import { DataGenerationError, readDataGeneration, runDataWrite, type DataGeneration } from './data-generation';
import { now } from '../lib/clock';
import { createWordId, getWordSpelling } from '../lib/word-identity';
import type {
  RecallCard, SpellingCard, Timestamp, Wordbook, WordbookId, WordbookMember, WordId,
} from '../types';
import {
  readExactContentIds, readSavedWordIds, readWordDetails, wordContentTables, wordDetailTables, wordIdentityTables,
  type WordDetails,
} from './dictionary-data';
import { readAppSettings } from './settings';
import {
  appendWordbookMembers, orderedWordbookMembers, readWordbookRecallCards, requireWordbook, WordbookError, wordbookProgressTally,
} from './wordbook-data';

export { WordbookError } from './wordbook-data';

export interface WordbookWordItem {
  member: WordbookMember;
  detail: WordDetails;
  recall: RecallCard | null;
  spelling: SpellingCard | null;
}

export interface WordbookWordPage {
  total: number;
  items: WordbookWordItem[];
}

export interface WordbookStats {
  total: number;
  learned: number;
  unlearned: number;
  practiced: number;
  unpracticed: number;
}

export interface WordbookTransferResult {
  added: number;
  alreadyInDestination: number;
  missing: number;
  removed: number;
}

export interface WordWordbookMembership {
  wordbookId: WordbookId;
  name: string;
  createdAt: Timestamp;
  position: number;
  isActive: boolean;
}

export interface WordWordbookList {
  wordId: WordId;
  generation: DataGeneration;
  wordbooks: WordWordbookMembership[];
}

function cleanName(value: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new WordbookError('invalid-input', 'A wordbook name cannot be empty.');
  }
  return value.trim().normalize('NFC');
}

function newWordbook(name: string): Wordbook {
  return { id: crypto.randomUUID(), name: cleanName(name), createdAt: now().getTime() };
}

function compareBooks(a: Wordbook, b: Wordbook): number {
  return a.createdAt - b.createdAt || a.id.localeCompare(b.id);
}

export function createWordbookService(database: WordFlowDatabase) {
  const { wordbooks, wordbookMembers, settings, recallCards, spellingCards } = database;

  function listWordbooks(): Promise<Wordbook[]> {
    return wordbooks.toArray().then((books) => books.sort(compareBooks));
  }

  async function selectFirstBookIfNeeded(book: Wordbook): Promise<void> {
    const saved = await readAppSettings(database);
    if (saved.activeWordbookId === null || !await wordbooks.get(saved.activeWordbookId)) {
      await settings.put({ ...saved, activeWordbookId: book.id });
    }
  }

  async function createWordbook(name: string, generation: DataGeneration = 0): Promise<Wordbook> {
    const book = newWordbook(name);
    return runDataWrite(database, generation, [wordbooks, settings], async () => {
      await wordbooks.add(book);
      await selectFirstBookIfNeeded(book);
      return book;
    });
  }

  async function getWordbook(id: WordbookId): Promise<Wordbook | null> {
    return await wordbooks.get(id) ?? null;
  }

  async function getActiveWordbook(): Promise<Wordbook | null> {
    return database.transaction('r', settings, wordbooks, async () => {
      const saved = await readAppSettings(database);
      return saved.activeWordbookId ? getWordbook(saved.activeWordbookId) : null;
    });
  }

  async function setActiveWordbook(id: WordbookId, generation: DataGeneration = 0): Promise<Wordbook> {
    return runDataWrite(database, generation, [settings, wordbooks], async () => {
      const book = await requireWordbook(database, id);
      const saved = await readAppSettings(database);
      await settings.put({ ...saved, activeWordbookId: id });
      return book;
    });
  }

  async function renameWordbook(id: WordbookId, name: string, generation: DataGeneration = 0): Promise<Wordbook> {
    const trimmed = cleanName(name);
    return runDataWrite(database, generation, [wordbooks], async () => {
      const book = await requireWordbook(database, id);
      const updated = { ...book, name: trimmed };
      await wordbooks.put(updated);
      return updated;
    });
  }

  async function copyWordbook(id: WordbookId, name?: string, generation: DataGeneration = 0): Promise<Wordbook> {
    return runDataWrite(database, generation, [wordbooks, wordbookMembers, settings], async () => {
      const source = await requireWordbook(database, id);
      const copy = newWordbook(name ?? source.name + '（副本）');
      const memberKeys = await orderedWordbookMembers(database, id).primaryKeys();
      await wordbooks.add(copy);
      await appendWordbookMembers(database, copy.id, memberKeys.map(([, wordId]) => wordId));
      await selectFirstBookIfNeeded(copy);
      return copy;
    });
  }

  async function deleteWordbook(id: WordbookId, generation: DataGeneration = 0): Promise<{ removed: number; activeWordbookId: WordbookId | null }> {
    return runDataWrite(database, generation, [wordbooks, wordbookMembers, settings], async () => {
      await requireWordbook(database, id);
      const removed = await orderedWordbookMembers(database, id).delete();
      await wordbooks.delete(id);

      const saved = await readAppSettings(database);
      if (saved.activeWordbookId === id) {
        const activeWordbookId = (await listWordbooks())[0]?.id ?? null;
        await settings.put({ ...saved, activeWordbookId });
        return { removed, activeWordbookId };
      }
      return { removed, activeWordbookId: saved.activeWordbookId };
    });
  }

  async function listWordbookWords(
    id: WordbookId,
    options: { offset?: number; limit?: number } = {},
  ): Promise<WordbookWordPage> {
    const { offset = 0, limit = 100 } = options;
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
      throw new WordbookError('invalid-input', 'Use an offset of at least zero and a limit between 1 and 500.');
    }

    return database.transaction(
      'r', [wordbooks, wordbookMembers, recallCards, spellingCards, ...wordDetailTables(database)], async () => {
        await requireWordbook(database, id);
        const [total, members] = await Promise.all([
          orderedWordbookMembers(database, id).count(),
          orderedWordbookMembers(database, id).offset(offset).limit(limit).toArray(),
        ]);
        const ids = members.map(({ wordId }) => wordId);
        const [details, recall, spelling] = await Promise.all([
          readWordDetails(database, ids), recallCards.bulkGet(ids), spellingCards.bulkGet(ids),
        ]);
        return {
          total,
          items: members.map((member, index) => ({
            member, detail: details[index], recall: recall[index] ?? null, spelling: spelling[index] ?? null,
          })),
        };
      },
    );
  }

  async function getWordbookStats(id: WordbookId): Promise<WordbookStats> {
    return database.transaction('r', [wordbooks, wordbookMembers, recallCards, spellingCards], async () => {
      await requireWordbook(database, id);
      const { wordIds, cards } = await readWordbookRecallCards(database, id);
      const spelling = await spellingCards.bulkGet(wordIds);
      const progress = wordbookProgressTally();
      cards.forEach((card, index) => progress.add(card, spelling[index]));
      const { total, learned, unlearned, practiced, unpracticed } = progress.totals();
      return { total, learned, unlearned, practiced, unpracticed };
    });
  }

  async function addWordbookWords(id: WordbookId, wordIds: readonly WordId[], generation: DataGeneration = 0): Promise<{ added: number; duplicate: number }> {
    const ids = [...new Set(wordIds)];
    for (const wordId of ids) {
      const spelling = typeof wordId === 'string' ? getWordSpelling(wordId) : '';
      if (!spelling.trim() || createWordId(spelling) !== wordId) {
        throw new WordbookError('invalid-input', 'Each word must have a valid WordId.');
      }
    }
    async function addMembers(checkHistory: boolean) {
      await requireWordbook(database, id);
      const [existing, known] = await Promise.all([
        wordbookMembers.bulkGet(ids.map((wordId) => [id, wordId])),
        readExactContentIds(database, ids),
      ]);
      const added = ids.filter((_, index) => !existing[index]);
      const unresolved = added.filter((wordId) => !known.has(wordId));
      if (unresolved.length) {
        if (!checkHistory) return null;
        const saved = await readSavedWordIds(database, unresolved);
        if (saved.size !== unresolved.length) {
          throw new WordbookError('word-not-found', 'A selected word is no longer available.');
        }
      }
      await appendWordbookMembers(database, id, added);
      return { added: added.length, duplicate: wordIds.length - added.length };
    }

    const direct = await runDataWrite(database, generation, [wordbooks, wordbookMembers, ...wordContentTables(database)], async () => addMembers(false),
    );
    return direct ?? (await runDataWrite(database, generation, [wordbooks, ...wordIdentityTables(database)], async () => addMembers(true)))!;
  }

  async function removeWordbookWords(id: WordbookId, wordIds: readonly WordId[], generation: DataGeneration = 0): Promise<{ removed: number }> {
    return runDataWrite(database, generation, [wordbooks, wordbookMembers], async () => {
      await requireWordbook(database, id);
      const found = await wordbookMembers.bulkGet([...new Set(wordIds)].map((wordId) => [id, wordId]));
      const keys: [WordbookId, WordId][] = found.flatMap((member) => member ? [[id, member.wordId]] : []);
      await wordbookMembers.bulkDelete(keys);
      return { removed: keys.length };
    });
  }

  async function transferWordbookWords(
    sourceId: WordbookId,
    destinationId: WordbookId,
    wordIds: readonly WordId[],
    move: boolean,
    generation: DataGeneration = 0,
  ): Promise<WordbookTransferResult> {
    if (sourceId === destinationId) {
      throw new WordbookError('invalid-input', 'Choose a different destination wordbook.');
    }

    return runDataWrite(database, generation, [wordbooks, wordbookMembers], async () => {
      await requireWordbook(database, sourceId);
      await requireWordbook(database, destinationId);
      const ids = [...new Set(wordIds)];
      const from = await wordbookMembers.bulkGet(ids.map((wordId) => [sourceId, wordId]));
      const present = ids.filter((_, index) => !!from[index]);
      const destination = await wordbookMembers.bulkGet(present.map((wordId) => [destinationId, wordId]));
      const added = present.filter((_, index) => !destination[index]);

      await appendWordbookMembers(database, destinationId, added);
      if (move) {
        await wordbookMembers.bulkDelete(present.map((wordId) => [sourceId, wordId]));
      }

      return {
        added: added.length,
        alreadyInDestination: present.length - added.length,
        missing: ids.length - present.length,
        removed: move ? present.length : 0,
      };
    });
  }

  function copyWordbookWords(sourceId: WordbookId, destinationId: WordbookId, wordIds: readonly WordId[], generation: DataGeneration = 0) {
    return transferWordbookWords(sourceId, destinationId, wordIds, false, generation);
  }

  function moveWordbookWords(sourceId: WordbookId, destinationId: WordbookId, wordIds: readonly WordId[], generation: DataGeneration = 0) {
    return transferWordbookWords(sourceId, destinationId, wordIds, true, generation);
  }

  async function listWordbooksForWord(
    wordId: WordId,
    expectedGeneration?: DataGeneration,
  ): Promise<WordWordbookList> {
    const spelling = typeof wordId === 'string' ? getWordSpelling(wordId) : '';
    if (!spelling.trim() || createWordId(spelling) !== wordId) {
      throw new WordbookError('invalid-input', 'Each word must have a valid WordId.');
    }
    return database.transaction('r', [database.runtimeState, settings, wordbooks, wordbookMembers], async () => {
      const generation = await readDataGeneration(database);
      if (expectedGeneration !== undefined && generation !== expectedGeneration) {
        throw new DataGenerationError('generation-changed');
      }
      const [savedSettings, members] = await Promise.all([
        readAppSettings(database),
        wordbookMembers.where('wordId').equals(wordId).toArray(),
      ]);
      if (members.length === 0) {
        return { wordId, generation, wordbooks: [] };
      }
      const bookIds = members.map((member) => member.wordbookId);
      const books = await wordbooks.bulkGet(bookIds);
      const list: WordWordbookMembership[] = [];
      members.forEach((member, index) => {
        const book = books[index];
        if (!book) return;
        list.push({
          wordbookId: book.id,
          name: book.name,
          createdAt: book.createdAt,
          position: member.position,
          isActive: savedSettings.activeWordbookId === book.id,
        });
      });
      list.sort((left, right) => {
        if (left.isActive !== right.isActive) return left.isActive ? -1 : 1;
        return left.createdAt - right.createdAt || left.wordbookId.localeCompare(right.wordbookId);
      });
      return { wordId, generation, wordbooks: list };
    });
  }

  return {
    createWordbook, getWordbook, listWordbooks, listWordbooksForWord, renameWordbook, copyWordbook, deleteWordbook, getActiveWordbook,
    setActiveWordbook, listWordbookWords, getWordbookStats, addWordbookWords, removeWordbookWords,
    copyWordbookWords, moveWordbookWords,
  };
}

export const {
  createWordbook, getWordbook, listWordbooks, listWordbooksForWord, renameWordbook, copyWordbook, deleteWordbook, getActiveWordbook,
  setActiveWordbook, listWordbookWords, getWordbookStats, addWordbookWords, removeWordbookWords,
  copyWordbookWords, moveWordbookWords,
} = createWordbookService(db);
