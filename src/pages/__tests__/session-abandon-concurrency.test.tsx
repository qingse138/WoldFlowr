// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../components/Toast';
import { userStore, userTableNames } from '../../db/database';
import { db } from '../../db/instance';
import { DataGenerationProvider } from '../../hooks/useDataGeneration';
import { DictionaryProvider } from '../../hooks/useDictionaryStatus';
import { SettingsProvider } from '../../hooks/useSettings';
import { WordbooksProvider } from '../../hooks/useWordbooks';
import { hasAppWrites, trackAppWrite } from '../../lib/app-writes';
import { studyDateAt } from '../../lib/study-day';
import { createWordId } from '../../lib/word-identity';
import { exportBackup, prepareRestore, restoreBackup, validateBackup } from '../../services/backup';
import {
  rateConsolidation,
  startConsolidationSession,
} from '../../services/consolidation-sessions';
import * as dataGenerationService from '../../services/data-generation';
import { DataGenerationError, readDataGeneration } from '../../services/data-generation';
import { saveCustomWord } from '../../services/dictionary';
import { previewRecallReset, resetWordRecall } from '../../services/recall-reset';
import { rateRecall, startSelectedRecallSession } from '../../services/recall-sessions';
import * as sessionAbandonService from '../../services/session-abandon';
import {
  abandonSpellingSession,
  previewAbandonSession,
} from '../../services/session-abandon';
import {
  createSpellingRequestId,
  startSpellingSession,
  submitSpellingAnswer,
} from '../../services/spelling-sessions';
import { importWords } from '../../services/word-import';
import {
  addWordbookWords,
  createWordbook,
  removeWordbookWords,
} from '../../services/wordbooks';
import { ConsolidationPage } from '../ConsolidationPage';
import { ConsolidationRoundPage } from '../ConsolidationRoundPage';
import { SpellingPage } from '../SpellingPage';
import { SpellingRoundPage } from '../SpellingRoundPage';

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderApp(initialEntry: string) {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <ToastProvider>
        <DictionaryProvider>
          <DataGenerationProvider restored={false}>
            <SettingsProvider>
              <WordbooksProvider>
                <Routes>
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

async function resetDb() {
  await db.open();
  await db.transaction(
    'rw',
    [...userTableNames.map(name => db.table(userStore(name))), db.runtimeState],
    async () => {
      for (const name of userTableNames) {
        await db.table(userStore(name)).clear();
      }
      await db.runtimeState.put({ id: 'generation', value: 0 });
    },
  );
}

async function snapshotDb() {
  const generation = await readDataGeneration(db);
  const entries = await Promise.all(
    userTableNames.map(async name => [name, await db.table(userStore(name)).toArray()] as const),
  );
  return { generation, tables: Object.fromEntries(entries) as Record<string, unknown[]> };
}

describe('8C-2b Dangerous Confirmation Concurrency, Generation Isolation & Post-Commit Safety (CE-7..CE-21, CE-45)', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-25T10:00:00+08:00'));
    await resetDb();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('CE-7, CE-8, CE-18: preview failure with read-only retry, same-tick double-click single submit, and real submit failure rollback', async () => {
    const book = await createWordbook('重试回滚词本', 0);
    await saveCustomWord({ word: 'apple', translation: '苹果', definition: '', phonetic: '', partOfSpeech: '' }, undefined, 0);
    await importWords(book.id, ['apple'], undefined, 0);
    const apple = createWordId('apple');
    const today = studyDateAt(new Date('2026-12-25T10:00:00+08:00'));

    await startSpellingSession(
      { requestId: createSpellingRequestId(), wordbookId: book.id, studyDate: today, prompt: 'dictation', selection: 'manual', wordIds: [apple] },
      0,
    );
    const before = await snapshotDb();

    // CE-7: Preview fails first, then succeeds on read-only retry
    const realPreview = sessionAbandonService.previewAbandonSession;
    const previewSpy = vi.spyOn(sessionAbandonService, 'previewAbandonSession');
    previewSpy.mockRejectedValueOnce(new Error('模拟只读预览失败'));
    previewSpy.mockImplementation(realPreview);

    renderApp('/spelling');
    fireEvent.click(await screen.findByRole('button', { name: '管理未完成练习' }));
    const sheet = await screen.findByRole('dialog', { name: '管理未完成拼写练习' });
    fireEvent.click(await within(sheet).findByRole('button', { name: '放弃此轮' }));

    const confirmSheet = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    await within(confirmSheet).findByText(/无法读取该轮次的最新信息/);
    expect(within(confirmSheet).queryByRole('button', { name: '确认放弃' })).toBeNull();
    expect(await snapshotDb()).toEqual(before);

    fireEvent.click(within(confirmSheet).getByRole('button', { name: '重新读取轮次信息' }));
    const confirmBtn = await within(confirmSheet).findByRole('button', { name: '确认放弃' });
    await waitFor(() => expect((confirmBtn as HTMLButtonElement).disabled).toBe(false));

    // CE-18: Real submit fails -> clear "放弃未提交" message, zero partial DB mutation!
    const realAbandon = sessionAbandonService.abandonSpellingSession;
    const abandonSpy = vi.spyOn(sessionAbandonService, 'abandonSpellingSession');
    abandonSpy.mockRejectedValueOnce(new Error('模拟磁盘写入故障'));

    // CE-8: Rapid same-event-loop double click -> ONLY ONE call to abandonSpellingSession!
    act(() => {
      fireEvent.click(confirmBtn);
      fireEvent.click(confirmBtn);
    });
    await within(confirmSheet).findByText(/放弃未提交/);
    expect(abandonSpy).toHaveBeenCalledTimes(1);
    expect(await snapshotDb()).toEqual(before);

    // Re-read preview, then confirm once cleanly
    abandonSpy.mockImplementation(realAbandon);
    fireEvent.click(within(confirmSheet).getByRole('button', { name: '重新读取轮次信息' }));
    const confirmBtn2 = await within(confirmSheet).findByRole('button', { name: '确认放弃' });
    await waitFor(() => expect((confirmBtn2 as HTMLButtonElement).disabled).toBe(false));
    act(() => {
      fireEvent.click(confirmBtn2);
      fireEvent.click(confirmBtn2);
    });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '放弃这轮拼写练习？' })).toBeNull());
    expect(abandonSpy).toHaveBeenCalledTimes(2);
    await within(sheet).findByText('当前没有未完成的练习轮次');
  });

  it('CE-9, CE-10, CE-11, CE-45: cross-tab answer triggers preview-changed reconfirm (preserving scores/stats), cross-tab complete & already-abandoned converge cleanly', async () => {
    const book = await createWordbook('跨页状态词本', 0);
    await saveCustomWord({ word: 'apple', translation: '苹果', definition: '', phonetic: '', partOfSpeech: '' }, undefined, 0);
    await saveCustomWord({ word: 'banana', translation: '香蕉', definition: '', phonetic: '', partOfSpeech: '' }, undefined, 0);
    await importWords(book.id, ['apple', 'banana'], undefined, 0);
    const apple = createWordId('apple');
    const banana = createWordId('banana');
    const today = studyDateAt(new Date('2026-12-25T10:00:00+08:00'));

    vi.setSystemTime(new Date('2026-12-25T10:00:00+08:00'));
    const s1 = await startSpellingSession(
      { requestId: createSpellingRequestId(), wordbookId: book.id, studyDate: today, prompt: 'dictation', selection: 'manual', wordIds: [apple, banana] },
      0,
    );
    vi.setSystemTime(new Date('2026-12-25T10:01:00+08:00'));
    const s2 = await startSpellingSession(
      { requestId: createSpellingRequestId(), wordbookId: book.id, studyDate: today, prompt: 'dictation', selection: 'manual', wordIds: [apple] },
      0,
    );
    vi.setSystemTime(new Date('2026-12-25T10:02:00+08:00'));
    const s3 = await startSpellingSession(
      { requestId: createSpellingRequestId(), wordbookId: book.id, studyDate: today, prompt: 'dictation', selection: 'manual', wordIds: [banana] },
      0,
    );
    if (s1?.state !== 'ready' || s2?.state !== 'ready' || s3?.state !== 'ready') throw new Error('expected ready');

    renderApp('/spelling');
    fireEvent.click(await screen.findByRole('button', { name: '管理未完成练习' }));
    const sheet = await screen.findByRole('dialog', { name: '管理未完成拼写练习' });
    await within(sheet).findByText('共 3 轮未完成练习');

    // Find s1 row (the one with 剩余队列 2 题)
    const s1Row = within(sheet).getAllByRole('listitem').find(li => li.textContent?.includes('剩余队列 2 题'))!;
    fireEvent.click(within(s1Row).getByRole('button', { name: '放弃此轮' }));
    const dialog1 = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    await within(dialog1).findByRole('button', { name: '确认放弃' });

    // CE-9: Another tab answers 1 question on s1 AFTER preview
    await submitSpellingAnswer(
      { sessionId: s1.session.id, operationId: s1.current.operationId, answer: 'apple', activeDurationMs: 700 },
      0,
    );
    const beforeConflictConfirm = await snapshotDb();

    fireEvent.click(within(dialog1).getByRole('button', { name: '确认放弃' }));
    // Must NOT auto-resubmit; must show preview-changed warning and updated scoredCount=1!
    await within(dialog1).findByText(/旧确认已失效/);
    expect(within(dialog1).getByText('1 次')).toBeTruthy();
    expect(await snapshotDb()).toEqual(beforeConflictConfirm);

    // CE-45: User now explicitly confirms abandon -> submitted spellingReviews & card remain intact and non-duplicated!
    fireEvent.click(within(dialog1).getByRole('button', { name: '确认放弃' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '放弃这轮拼写练习？' })).toBeNull());
    const afterS1Abandon = await snapshotDb();
    expect(afterS1Abandon.tables.spellingReviews).toEqual(beforeConflictConfirm.tables.spellingReviews);
    expect(afterS1Abandon.tables.spellingCards).toEqual(beforeConflictConfirm.tables.spellingCards);

    // CE-10: Open s2, another tab naturally completes s2 before confirm -> already-completed
    await within(sheet).findByText('共 2 轮未完成练习');
    const abandonBtns = within(sheet).getAllByRole('button', { name: '放弃此轮' });
    // s3 has newer updatedAt (first), s2 is second
    fireEvent.click(abandonBtns[1]);
    const dialog2 = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    await within(dialog2).findByRole('button', { name: '确认放弃' });

    await submitSpellingAnswer(
      { sessionId: s2.session.id, operationId: s2.current.operationId, answer: 'apple', activeDurationMs: 500 },
      0,
    );
    const beforeS2Confirm = await snapshotDb();
    fireEvent.click(within(dialog2).getByRole('button', { name: '确认放弃' }));
    await within(dialog2).findByText(/该轮次已在其他页面自然完成/);
    expect(await snapshotDb()).toEqual(beforeS2Confirm);
    fireEvent.click(within(dialog2).getAllByRole('button', { name: '关闭' })[1]);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '放弃这轮拼写练习？' })).toBeNull());

    // CE-11: Open s3, another tab abandons s3 before confirm -> already-abandoned, preserves first abandonedAt
    await within(sheet).findByText('共 1 轮未完成练习');
    fireEvent.click(within(sheet).getByRole('button', { name: '放弃此轮' }));
    const dialog3 = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    await within(dialog3).findByRole('button', { name: '确认放弃' });

    const externalPrev = await previewAbandonSession({ kind: 'spelling', sessionId: s3.session.id, expectedGeneration: 0 });
    const firstAbandonResult = await abandonSpellingSession(
      { kind: 'spelling', sessionId: s3.session.id, confirmation: externalPrev.confirmation, confirmed: true },
      0,
    );
    vi.setSystemTime(new Date('2026-12-25T10:05:00+08:00'));
    const beforeS3Confirm = await snapshotDb();
    fireEvent.click(within(dialog3).getByRole('button', { name: '确认放弃' }));
    await within(dialog3).findByText(/该轮次已被放弃，未重复执行写入/);
    const afterS3Confirm = await snapshotDb();
    expect(afterS3Confirm).toEqual(beforeS3Confirm);
    const savedS3 = (afterS3Confirm.tables.learningSessions as Array<{ id: string; abandonedAt?: number }>).find(
      r => r.id === s3.session.id,
    );
    expect(savedS3?.abandonedAt).toBe(firstAbandonResult.abandonedAt);
  });

  it('CE-12, CE-13, CE-14: member remove/re-add, same-count different eligible targets, and consolidation recall-card reset all invalidate confirmation cleanly', async () => {
    const book = await createWordbook('资格变更词本', 0);
    await saveCustomWord({ word: 'apple', translation: '苹果', definition: '', phonetic: '', partOfSpeech: '' }, undefined, 0);
    await saveCustomWord({ word: 'banana', translation: '香蕉', definition: '', phonetic: '', partOfSpeech: '' }, undefined, 0);
    await importWords(book.id, ['apple', 'banana'], undefined, 0);
    const apple = createWordId('apple');
    const banana = createWordId('banana');
    const today = studyDateAt(new Date('2026-12-25T10:00:00+08:00'));

    // Start spelling session with [apple, banana]
    await startSpellingSession(
      { requestId: createSpellingRequestId(), wordbookId: book.id, studyDate: today, prompt: 'dictation', selection: 'manual', wordIds: [apple, banana] },
      0,
    );

    // CE-12 & CE-13: Remove apple (1 eligible: banana) -> preview -> re-add apple & remove banana (still 1 eligible: apple!) -> MUST reject as preview-changed!
    await removeWordbookWords(book.id, [apple], 0);
    const spRender = renderApp('/spelling');
    fireEvent.click(await screen.findByRole('button', { name: '管理未完成练习' }));
    const sheet = await screen.findByRole('dialog', { name: '管理未完成拼写练习' });
    fireEvent.click(await within(sheet).findByRole('button', { name: '放弃此轮' }));
    const dialog = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    await within(dialog).findByRole('button', { name: '确认放弃' });

    // Swap eligible member while keeping actionableRemainingCount === 1!
    await addWordbookWords(book.id, [apple], 0);
    await removeWordbookWords(book.id, [banana], 0);
    const beforeSwapConfirm = await snapshotDb();

    fireEvent.click(within(dialog).getByRole('button', { name: '确认放弃' }));
    await within(dialog).findByText(/旧确认已失效/);
    expect(await snapshotDb()).toEqual(beforeSwapConfirm);
    spRender.unmount();

    // CE-14: Consolidation recall card reset invalidates confirmation!
    await addWordbookWords(book.id, [banana], 0);
    const recall = await startSelectedRecallSession(book.id, [apple, banana], 0);
    if (recall?.state === 'ready') {
      await rateRecall({ sessionId: recall.session.id, operationId: recall.current.operationId, rating: 'Good' }, 0);
    }
    await startConsolidationSession({ wordbookId: book.id, studyDate: today }, 0);

    const csRender = renderApp('/consolidation');
    fireEvent.click(await screen.findByRole('button', { name: '管理未完成练习' }));
    const csSheet = await screen.findByRole('dialog', { name: '管理未完成今日巩固' });
    fireEvent.click(await within(csSheet).findByRole('button', { name: '放弃此轮' }));
    const csDialog = await screen.findByRole('dialog', { name: '放弃这轮今日巩固？' });
    await within(csDialog).findByRole('button', { name: '确认放弃' });

    // Reset recall card of apple -> consolidation eligibility changes!
    const rPrev = await previewRecallReset(book.id, [apple]);
    await resetWordRecall({ wordbookId: rPrev.wordbookId, wordIds: rPrev.wordIds, confirmation: rPrev.confirmation, confirmed: true }, 0);
    const beforeCsConfirm = await snapshotDb();

    fireEvent.click(within(csDialog).getByRole('button', { name: '确认放弃' }));
    await within(csDialog).findByText(/旧确认已失效/);
    expect(await snapshotDb()).toEqual(beforeCsConfirm);
    csRender.unmount();
  });

  it('CE-15, CE-16, CE-17: full restore G0->G1 blocks stale confirmation even with identical sessionId/data; generation-unavailable locks writes with read-only recheck', async () => {
    const book = await createWordbook('代次隔离词本', 0);
    await saveCustomWord({ word: 'apple', translation: '苹果', definition: '', phonetic: '', partOfSpeech: '' }, undefined, 0);
    await importWords(book.id, ['apple'], undefined, 0);
    const apple = createWordId('apple');
    const today = studyDateAt(new Date('2026-12-25T10:00:00+08:00'));

    await startSpellingSession(
      { requestId: createSpellingRequestId(), wordbookId: book.id, studyDate: today, prompt: 'dictation', selection: 'manual', wordIds: [apple] },
      0,
    );

    // Export identical backup BEFORE opening confirmation
    const backupFile = await exportBackup();

    // CE-17: generation-unavailable locks writes and never claims full restore happened
    const prevSpy = vi.spyOn(sessionAbandonService, 'previewAbandonSession');
    prevSpy.mockRejectedValueOnce(new DataGenerationError('generation-unavailable'));

    renderApp('/spelling');
    fireEvent.click(await screen.findByRole('button', { name: '管理未完成练习' }));
    const sheet = await screen.findByRole('dialog', { name: '管理未完成拼写练习' });
    fireEvent.click(await within(sheet).findByRole('button', { name: '放弃此轮' }));
    const dialog = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });

    await within(dialog).findByText(/当前无法确认本地数据状态/);
    expect(within(dialog).queryByText(/数据已恢复/)).toBeNull();
    expect(within(dialog).queryByRole('button', { name: '确认放弃' })).toBeNull();

    // Restore spy and click read-only recheck -> loads G0 preview
    prevSpy.mockRestore();
    fireEvent.click(within(dialog).getByRole('button', { name: '重新核对状态' }));
    const confirmBtn = await within(dialog).findByRole('button', { name: '确认放弃' });
    await waitFor(() => expect((confirmBtn as HTMLButtonElement).disabled).toBe(false));

    // CE-15 & CE-16: Full restore of identical backup advances generation 0 -> 1 with SAME sessionId & structure
    const prep = await prepareRestore(await validateBackup(backupFile.text));
    expect(await restoreBackup(prep, true)).toMatchObject({ status: 'restored' });
    const afterRestore = await snapshotDb();
    expect(afterRestore.generation).toBe(1);

    fireEvent.click(confirmBtn);
    await within(dialog).findByText(/数据已恢复，旧操作未执行/);
    expect(within(dialog).queryByRole('button', { name: '确认放弃' })).toBeNull();
    expect(await snapshotDb()).toEqual(afterRestore);
  });

  it('CE-19, CE-20, CE-21: post-commit reload failure offers strictly read-only recheck (0 repeat abandon writes), post-commit silent restore shows highest-priority terminal notice, and unmount preserves trackAppWrite in-flight commit', async () => {
    const book = await createWordbook('写后核对词本', 0);
    await saveCustomWord({ word: 'apple', translation: '苹果', definition: '', phonetic: '', partOfSpeech: '' }, undefined, 0);
    await saveCustomWord({ word: 'banana', translation: '香蕉', definition: '', phonetic: '', partOfSpeech: '' }, undefined, 0);
    await saveCustomWord({ word: 'cherry', translation: '樱桃', definition: '', phonetic: '', partOfSpeech: '' }, undefined, 0);
    await importWords(book.id, ['apple', 'banana', 'cherry'], undefined, 0);
    const apple = createWordId('apple');
    const banana = createWordId('banana');
    const cherry = createWordId('cherry');
    const today = studyDateAt(new Date('2026-12-25T10:00:00+08:00'));

    const s1 = await startSpellingSession(
      { requestId: createSpellingRequestId(), wordbookId: book.id, studyDate: today, prompt: 'dictation', selection: 'manual', wordIds: [apple] },
      0,
    );
    const s2 = await startSpellingSession(
      { requestId: createSpellingRequestId(), wordbookId: book.id, studyDate: today, prompt: 'dictation', selection: 'manual', wordIds: [banana] },
      0,
    );
    const s3 = await startSpellingSession(
      { requestId: createSpellingRequestId(), wordbookId: book.id, studyDate: today, prompt: 'dictation', selection: 'manual', wordIds: [cherry] },
      0,
    );
    if (s1?.state !== 'ready' || s2?.state !== 'ready' || s3?.state !== 'ready') throw new Error('expected ready');

    // CE-19: Commit succeeds, list reload fails -> "本轮已放弃，但当前状态暂时无法重新读取。" + read-only "重新核对状态" with ZERO repeat abandon calls!
    const realList = sessionAbandonService.listUnfinishedSpellingSessions;
    const realAbandon = sessionAbandonService.abandonSpellingSession;
    const abandonSpy = vi.spyOn(sessionAbandonService, 'abandonSpellingSession').mockImplementation(realAbandon);
    let listCallCount = 0;
    const listSpy = vi.spyOn(sessionAbandonService, 'listUnfinishedSpellingSessions').mockImplementation((gen) => {
      listCallCount += 1;
      if (listCallCount === 2) {
        return Promise.reject(new Error('模拟写后列表重读失败'));
      }
      return realList(gen);
    });

    const app1 = renderApp('/spelling');
    fireEvent.click(await screen.findByRole('button', { name: '管理未完成练习' }));
    const sheet = await screen.findByRole('dialog', { name: '管理未完成拼写练习' });
    await within(sheet).findByText('共 3 轮未完成练习');
    fireEvent.click(within(sheet).getAllByRole('button', { name: '放弃此轮' })[0]);

    const dialog = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    const confirmBtn = await within(dialog).findByRole('button', { name: '确认放弃' });
    await waitFor(() => expect((confirmBtn as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(confirmBtn);

    await within(dialog).findByText(/本轮已放弃，但当前状态暂时无法重新读取/);
    expect(within(dialog).queryByRole('button', { name: '确认放弃' })).toBeNull();
    expect(abandonSpy).toHaveBeenCalledTimes(1);

    // Click read-only recheck -> succeeds and closes dialog with ZERO extra abandon calls!
    fireEvent.click(within(dialog).getByRole('button', { name: '重新核对状态' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '放弃这轮拼写练习？' })).toBeNull());
    expect(abandonSpy).toHaveBeenCalledTimes(1);
    await within(sheet).findByText('共 2 轮未完成练习');

    listSpy.mockRestore();
    abandonSpy.mockRestore();

    // CE-20: Unmount immediately after confirm while write is in flight -> trackAppWrite stays active & DB commit completes!
    const gate = deferred<void>();
    const abandonSpy2 = vi.spyOn(sessionAbandonService, 'abandonSpellingSession').mockImplementation(
      trackAppWrite(async (input, gen) => {
        await gate.promise;
        return realAbandon(input, gen);
      }),
    );

    fireEvent.click(within(sheet).getAllByRole('button', { name: '放弃此轮' })[0]);
    const dialog2 = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    const confirmBtn2 = await within(dialog2).findByRole('button', { name: '确认放弃' });
    await waitFor(() => expect((confirmBtn2 as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(confirmBtn2);

    // Unmount immediately while abandon promise is pending -> trackAppWrite MUST still protect in-flight write!
    app1.unmount();
    expect(hasAppWrites()).toBe(true);
    gate.resolve();
    await waitFor(async () => {
      const remaining = await realList(0);
      expect(remaining.sessions).toHaveLength(1);
    });
    await waitFor(() => expect(hasAppWrites()).toBe(false));
    abandonSpy2.mockRestore();

    // CE-21: Post-commit silent restore (generation bumped between commit and reload) -> highest-priority terminal notice, NO success toast!
    const app2 = renderApp('/spelling');
    fireEvent.click(await screen.findByRole('button', { name: '管理未完成练习' }));
    const sheet2 = await screen.findByRole('dialog', { name: '管理未完成拼写练习' });
    await within(sheet2).findByText('共 1 轮未完成练习');
    fireEvent.click(within(sheet2).getByRole('button', { name: '放弃此轮' }));
    const dialog3 = await screen.findByRole('dialog', { name: '放弃这轮拼写练习？' });
    const confirmBtn3 = await within(dialog3).findByRole('button', { name: '确认放弃' });
    await waitFor(() => expect((confirmBtn3 as HTMLButtonElement).disabled).toBe(false));

    // Inject silent full restore (generation 0 -> 1) right when post-commit verification checks generation!
    const realGetGen = dataGenerationService.getDataGeneration;
    let bumped = false;
    const genSpy = vi.spyOn(dataGenerationService, 'getDataGeneration').mockImplementation(async () => {
      if (!bumped) {
        bumped = true;
        await db.runtimeState.put({ id: 'generation', value: 1 });
      }
      return realGetGen();
    });

    fireEvent.click(confirmBtn3);

    await within(dialog3).findByText(/数据已恢复，刚才提交的放弃操作可能已被恢复覆盖，请重新打开页面核对当前状态/);
    expect(screen.queryByText(/已放弃该拼写轮次/)).toBeNull();

    // Focus/refresh MUST NOT overwrite highest-priority committed-restored terminal state!
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });
    expect(
      within(dialog3).getByText(/数据已恢复，刚才提交的放弃操作可能已被恢复覆盖，请重新打开页面核对当前状态/),
    ).toBeTruthy();

    genSpy.mockRestore();
    app2.unmount();
  });
});
