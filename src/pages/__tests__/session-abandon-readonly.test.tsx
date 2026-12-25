// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { userStore, userTableNames } from '../../db/database';
import { db } from '../../db/instance';
import { createWordId } from '../../lib/word-identity';
import { studyDateAt } from '../../lib/study-day';
import { DataGenerationProvider } from '../../hooks/useDataGeneration';
import { DictionaryProvider } from '../../hooks/useDictionaryStatus';
import { SettingsProvider } from '../../hooks/useSettings';
import { WordbooksProvider } from '../../hooks/useWordbooks';
import { ToastProvider } from '../../components/Toast';
import { exportBackup, prepareRestore, restoreBackup, validateBackup } from '../../services/backup';
import {
  rateConsolidation,
  startConsolidationSession,
} from '../../services/consolidation-sessions';
import { readDataGeneration } from '../../services/data-generation';
import { rateRecall, startSelectedRecallSession } from '../../services/recall-sessions';
import {
  abandonConsolidationSession,
  abandonSpellingSession,
  previewAbandonSession,
} from '../../services/session-abandon';
import {
  createSpellingRequestId,
  startSpellingSession,
  submitSpellingAnswer,
} from '../../services/spelling-sessions';
import { importWords } from '../../services/word-import';
import { createWordbook } from '../../services/wordbooks';
import { ConsolidationPage } from '../ConsolidationPage';
import { ConsolidationRoundPage } from '../ConsolidationRoundPage';
import { HomePage } from '../HomePage';
import { SpellingPage } from '../SpellingPage';
import { SpellingRoundPage } from '../SpellingRoundPage';

function renderRoute(initialEntry: string) {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <ToastProvider>
        <DictionaryProvider>
          <DataGenerationProvider restored={false}>
            <SettingsProvider>
              <WordbooksProvider>
                <Routes>
                  <Route path="/" element={<HomePage />} />
                  <Route path="/spelling" element={<SpellingPage />} />
                  <Route path="/spelling/:sessionId" element={<SpellingRoundPage />} />
                  <Route path="/consolidation" element={<ConsolidationPage />} />
                  <Route path="/consolidation/:sessionId" element={<ConsolidationRoundPage />} />
                </Routes>
              </WordbooksProvider>
            </SettingsProvider>
          </DataGenerationProvider>
        </DictionaryProvider>
      </ToastProvider>
    </MemoryRouter>,
  );
}

async function snapshotDb() {
  const generation = await readDataGeneration(db);
  const entries = await Promise.all(
    userTableNames.map(async name => [name, await db.table(userStore(name)).toArray()] as const),
  );
  return { generation, tables: Object.fromEntries(entries) };
}

describe('CE-38: existing pages safely handle restored v5 backups with abandoned sessions without crashing or resuming', () => {
  beforeEach(async () => {
    await db.open();
    await db.transaction('rw', [...userTableNames.map(name => db.table(userStore(name))), db.runtimeState], async () => {
      for (const name of userTableNames) await db.table(userStore(name)).clear();
      await db.runtimeState.put({ id: 'generation', value: 0 });
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('renders HomePage, SpellingPage, ConsolidationPage, and abandoned deep links cleanly with zero writes', async () => {
    const book = await createWordbook('安全兜底词本', 0);
    await importWords(book.id, ['apple', 'banana'], undefined, 0);
    const apple = createWordId('apple');
    const banana = createWordId('banana');
    const today = studyDateAt(new Date());

    // Learn apple for consolidation eligibility
    const r = await startSelectedRecallSession(book.id, [apple, banana], 0);
    if (r?.state === 'ready') {
      await rateRecall({ sessionId: r.session.id, operationId: r.current.operationId, rating: 'Good' }, 0);
    }

    // Create + score 1 item + abandon spelling session
    const sp = await startSpellingSession(
      { requestId: createSpellingRequestId(), wordbookId: book.id, studyDate: today, prompt: 'dictation', selection: 'manual', wordIds: [apple, banana] },
      0,
    );
    if (sp?.state !== 'ready') throw new Error('expected spelling ready');
    await submitSpellingAnswer({ sessionId: sp.session.id, operationId: sp.current.operationId, answer: 'apple', activeDurationMs: 600 }, 0);
    const spPrev = await previewAbandonSession({ kind: 'spelling', sessionId: sp.session.id });
    await abandonSpellingSession({ kind: 'spelling', sessionId: sp.session.id, confirmation: spPrev.confirmation, confirmed: true }, 0);

    // Create + rate 1 item + abandon consolidation session
    const cs = await startConsolidationSession({ wordbookId: book.id, studyDate: today }, 0);
    if (cs?.state !== 'ready') throw new Error('expected consolidation ready');
    await rateConsolidation({ sessionId: cs.session.id, operationId: cs.current.operationId, rating: 'Again', activeDurationMs: 400 }, 0);
    const csPrev = await previewAbandonSession({ kind: 'consolidation', sessionId: cs.session.id });
    await abandonConsolidationSession({ kind: 'consolidation', sessionId: cs.session.id, confirmation: csPrev.confirmation, confirmed: true }, 0);

    // Export v5 backup and restore (advancing generation to 1)
    const file = await exportBackup();
    const prep = await prepareRestore(await validateBackup(file.text));
    expect(await restoreBackup(prep, true)).toMatchObject({ status: 'restored' });
    const afterRestore = await snapshotDb();
    expect(afterRestore.generation).toBe(1);

    // 1. SpellingPage does NOT list abandoned round
    const spPage = renderRoute('/spelling');
    await waitFor(() => expect(screen.getByText('单词拼写')).toBeTruthy());
    await waitFor(() => expect(screen.getByText('安全兜底词本')).toBeTruthy());
    expect(screen.queryByText('未完成的练习')).toBeNull();
    spPage.unmount();

    // 2. ConsolidationPage does NOT list abandoned round
    const csPage = renderRoute('/consolidation');
    await waitFor(() => expect(screen.getByText('今日巩固')).toBeTruthy());
    await waitFor(() => expect(screen.getByText('安全兜底词本')).toBeTruthy());
    expect(screen.queryByText('未完成的练习')).toBeNull();
    csPage.unmount();

    // 3. Abandoned spelling deep link shows read-only abandoned card (no input, no normal summary)
    const spRound = renderRoute(`/spelling/${encodeURIComponent(sp.session.id)}`);
    await waitFor(() => expect(screen.getByText('本轮拼写已放弃')).toBeTruthy());
    expect(screen.getByText(/已真实评分 1 题/)).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByText('开始新一轮')).toBeNull();
    spRound.unmount();

    // 4. Abandoned consolidation deep link shows read-only abandoned card (no rating buttons, no startNewConsolidationRound)
    const csRound = renderRoute(`/consolidation/${encodeURIComponent(cs.session.id)}`);
    await waitFor(() => expect(screen.getByText('本轮巩固已放弃')).toBeTruthy());
    expect(screen.queryByText('显示释义')).toBeNull();
    expect(screen.queryByText('开始新一轮')).toBeNull();
    csRound.unmount();

    // 5. HomePage loads cleanly without reporting abandoned consolidation as unfinished
    const home = renderRoute('/');
    await waitFor(() => expect(screen.getByText('安全兜底词本')).toBeTruthy());
    expect(screen.queryByText(/有未完成的巩固轮次/)).toBeNull();
    home.unmount();

    // Zero writes across all 13 tables during all 5 page renders!
    expect(await snapshotDb()).toEqual(afterRestore);
  });
});
