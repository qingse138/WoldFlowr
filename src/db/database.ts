import { Dexie, type EntityTable, type Table } from 'dexie';
import type {
  AppSettings,
  CustomWord,
  DailyPlan,
  DictionaryEntry,
  LearningSession,
  RecallCard,
  RecallReview,
  SpellingCard,
  SpellingReview,
  Wordbook,
  WordbookId,
  WordbookMember,
  WordId,
  WordNote,
} from '../types';
import type { DictionaryImportState } from './dictionary-import';

interface StoredDictionaryEntry extends DictionaryEntry {
  version: string;
}

const userSchema = {
  customWords: 'id, normalizedWord',
  wordNotes: 'wordId',
  wordbooks: 'id',
  wordbookMembers: '[wordbookId+wordId], [wordbookId+position], wordId',
  recallCards: 'wordId, fsrs.dueAt',
  recallReviews: 'id, [wordId+reviewedAt], [sessionId+reviewedAt], studyDate',
  spellingCards: 'wordId, fsrs.dueAt',
  spellingReviews: 'id, [wordId+reviewedAt], [sessionId+reviewedAt], studyDate',
  dailyPlans: 'studyDate',
  learningSessions: 'id, studyDate, [mode+scope+status+updatedAt], [wordbookId+mode+scope+status+updatedAt]',
  settings: 'id',
};

export type UserTableName = keyof typeof userSchema;
export const userTableNames = Object.keys(userSchema) as UserTableName[];
export const userStore = (name: UserTableName) => `user2_${name}`;
export const databaseVersion = 2;
const initialRuntimeState = { id: 'generation' as const, value: 0 };

export class WordFlowDatabase extends Dexie {
  declare dictionary: Table<StoredDictionaryEntry, [string, WordId]>;
  declare dictionaryImports: EntityTable<DictionaryImportState, 'id'>;
  declare runtimeState: EntityTable<{ id: 'generation'; value: number }, 'id'>;
  get customWords(): EntityTable<CustomWord, 'id'> { return this.table(userStore('customWords')); }
  get wordNotes(): EntityTable<WordNote, 'wordId'> { return this.table(userStore('wordNotes')); }
  get wordbooks(): EntityTable<Wordbook, 'id'> { return this.table(userStore('wordbooks')); }
  get wordbookMembers(): Table<WordbookMember, [WordbookId, WordId]> { return this.table(userStore('wordbookMembers')); }
  get recallCards(): EntityTable<RecallCard, 'wordId'> { return this.table(userStore('recallCards')); }
  get recallReviews(): EntityTable<RecallReview, 'id'> { return this.table(userStore('recallReviews')); }
  get spellingCards(): EntityTable<SpellingCard, 'wordId'> { return this.table(userStore('spellingCards')); }
  get spellingReviews(): EntityTable<SpellingReview, 'id'> { return this.table(userStore('spellingReviews')); }
  get dailyPlans(): EntityTable<DailyPlan, 'studyDate'> { return this.table(userStore('dailyPlans')); }
  get learningSessions(): EntityTable<LearningSession, 'id'> { return this.table(userStore('learningSessions')); }
  get settings(): EntityTable<AppSettings, 'id'> { return this.table(userStore('settings')); }

  constructor(name = 'WordFlow') {
    super(name);

    this.version(1).stores({
      dictionary: '[version+id], [version+normalizedWord]',
      dictionaryImports: 'id',
      ...userSchema,
    });
    this.version(2).stores({
      ...Object.fromEntries(userTableNames.map(name => [userStore(name), userSchema[name]])),
      runtimeState: 'id',
    }).upgrade(async tx => {
      // Older Dexie builds retry a VersionError without a version and can
      // reopen this database. Their original stores stay isolated.
      for (const name of userTableNames) {
        const legacy = tx.table(name);
        const rows = await legacy.toArray();
        if (rows.length) await tx.table(userStore(name)).bulkAdd(rows);
        await legacy.clear();
      }
      await tx.table('runtimeState').add(initialRuntimeState);
    });
    this.on('populate', tx => tx.table('runtimeState').add(initialRuntimeState));
  }
}
