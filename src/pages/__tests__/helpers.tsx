import { StrictMode } from 'react';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import App from '../../App';
import {
  activateDictionaryVersion,
  commitDictionaryShard,
  stageDictionaryVersion,
  type ShardEntry,
} from '../../db/dictionary-import';
import { db } from '../../db/instance';

let versionCounter = 0;

export async function resetDb(): Promise<void> {
  if (typeof window !== 'undefined') {
    window.scrollTo = () => {};
  }
  await Promise.all(db.tables.filter(table => table.name !== db.runtimeState.name).map(table => table.clear()));
}

export async function seedDictionary(
  words: Array<Partial<ShardEntry> & { word: string }>,
  version?: string,
): Promise<string> {
  const targetVersion = version ?? `test-dict-v${++versionCounter}`;
  const entries: ShardEntry[] = words.map((item) => ({
    word: item.word,
    phonetic: item.phonetic ?? '',
    translation: item.translation ?? `释义：${item.word}`,
    definition: item.definition ?? '',
    partOfSpeech: item.partOfSpeech ?? '',
    inflections: item.inflections ?? [],
    tags: item.tags ?? [],
    collins: item.collins ?? 0,
    oxford: item.oxford ?? false,
  }));

  const beforeFetch = await db.dictionaryImports.get('builtin');
  await stageDictionaryVersion(db, beforeFetch, targetVersion, [
    { id: 'shard-1', entryCount: entries.length },
  ]);
  await commitDictionaryShard(db, targetVersion, 'shard-1', entries);
  await activateDictionaryVersion(db, targetVersion);
  return targetVersion;
}

export function renderApp(initialPath = '/', options?: { strict?: boolean }) {
  const tree = (
    <MemoryRouter initialEntries={[initialPath]}>
      <App />
    </MemoryRouter>
  );
  return render(options?.strict ? <StrictMode>{tree}</StrictMode> : tree);
}
