import { bookImportPath } from '../components/format';
import { PageTools } from '../components/PageTools';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { Icon } from '../components/Icon';
import { InlineMessage } from '../components/InlineMessage';
import { DailyPlanEditor } from '../components/DailyPlanEditor';
import { LargeTitle } from '../components/LargeTitle';
import { ProgressBar } from '../components/ProgressBar';
import { TextField } from '../components/TextField';
import { UnfinishedSessionsSheet } from '../components/UnfinishedSessionsSheet';
import { WordbookPicker } from '../components/WordbookPicker';
import {
  describeSpellingError, promptLabels, reopenSpellingHome, selectionLabels, spellingRoundPath, type SpellingSetupLocation,
} from '../components/spelling-ui';
import practice from '../components/StudyPractice.module.css';
import { useDataGeneration } from '../hooks/useDataGeneration';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { useDictionaryStatus } from '../hooks/useDictionaryStatus';
import { useStudyRefresh, type StudyRefreshState } from '../hooks/useStudyRefresh';
import { useWordbooks } from '../hooks/useWordbooks';
import { DataGenerationError, type DataGeneration } from '../services/data-generation';
import { getActiveDictionaryVersion } from '../services/dictionary-init';
import { listLearningWords } from '../services/learning-word-list';
import {
  createSpellingRequestId, getSpellingCandidates, listResumableSpellingSessions, resumeSpellingSession,
  SpellingError, startSpellingSession, type SpellingCandidates,
} from '../services/spelling-sessions';
import { getWordbook } from '../services/wordbooks';
import type { StudyDate, WordbookId, WordId } from '../types';
import { spellingPrompts, spellingSelections, type SpellingPrompt, type SpellingSelection, type SpellingTrainingOptions } from '../types/spelling';
import styles from './SpellingPage.module.css';

const pickerPageSize = 30;
const noWords: WordId[] = [];

type ActionContext = {
  wordbookId: WordbookId;
  studyDate: StudyDate;
  generation: DataGeneration;
};

type PendingAction = {
  context: ActionContext;
  run: (isCurrent: () => boolean) => Promise<void>;
};

function sameActionContext(left: ActionContext | null, right: ActionContext | null): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.wordbookId === right.wordbookId &&
    left.studyDate === right.studyDate &&
    left.generation === right.generation
  );
}

function readPracticeLimit(input: HTMLInputElement): number | undefined | null {
  if (!input.validity.valid) return null;
  if (input.value === '') return undefined;
  const value = input.valueAsNumber;
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

export function SpellingPage() {
  const generation = useDataGeneration();
  const { state } = useLocation();
  const location = state as SpellingSetupLocation | null;
  const entry = location?.entry;
  const training = location?.training?.generation === generation ? location.training : null;
  const initialWords = training?.request.selection === 'manual' ? { bookId: training.wordbookId, ids: training.request.wordIds }
    : entry?.from === 'wordbook' && entry.generation === generation ? { bookId: entry.wordbookId, ids: entry.wordIds } : null;
  const navigate = useNavigate();
  const { selectActive } = useWordbooks();
  const { view: dictionary } = useDictionaryStatus();
  const [prompt, setPrompt] = useState<SpellingPrompt>(training?.request.prompt ?? 'translation');
  const [selection, setSelection] = useState<SpellingSelection>(training?.request.selection ?? (initialWords ? 'manual' : 'daily'));
  const [manual, setManual] = useState(initialWords);
  const [limit, setLimit] = useState(training?.request.limit ?? undefined);
  const [validLimit, setValidLimit] = useState(true);
  const [goalEdit, setGoalEdit] = useState(false);
  const [expanded, setExpanded] = useState(Boolean(initialWords));
  const [data, setData] = useState<{
    options: SpellingTrainingOptions;
    candidates: SpellingCandidates;
    bookName: string | null;
    sessions: Awaited<ReturnType<typeof listResumableSpellingSessions>>['sessions'];
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [readError, setReadError] = useState<string | null>(null);
  const [readAfterSave, setReadAfterSave] = useState(false);
  const [sessionsInvalidated, setSessionsInvalidated] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState<PendingAction | null>(null);
  const [expired, setExpired] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const running = useRef(false);
  const alive = useRef(true);
  const sequence = useRef(0);
  const actionEpochRef = useRef(0);
  const retryRef = useRef<PendingAction | null>(null);
  const lastContextRef = useRef<ActionContext | null | undefined>(undefined);
  const loadingRef = useRef(true);
  const readErrorRef = useRef<string | null>(null);
  const expiredModeRef = useRef<'pre-commit' | 'post-commit' | null>(null);
  const [loadedDictVersion, setLoadedDictVersion] = useState<string | null | undefined>(undefined);
  const handledDictVersionRef = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      sequence.current++;
      actionEpochRef.current++;
    };
  }, []);

  const manualIds = manual?.ids ?? noWords;
  const options = useMemo<SpellingTrainingOptions>(() => selection === 'manual'
    ? { prompt, selection, wordIds: manualIds, limit }
    : { prompt, selection, limit }, [prompt, selection, manualIds, limit]);

  const readExpiredMode = useCallback(
    (): 'pre-commit' | 'post-commit' | null => expiredModeRef.current,
    [],
  );

  const refresh = useCallback(async () => {
    if (readExpiredMode() !== null) return;
    const id = ++sequence.current;
    loadingRef.current = true;
    setLoading(true);
    let dictVersionAtStart: string | null = null;
    try {
      dictVersionAtStart = await getActiveDictionaryVersion().catch(() => null);
      const [candidates, list] = await Promise.all([getSpellingCandidates(options), listResumableSpellingSessions()]);
      if (candidates.generation !== generation || list.generation !== generation) throw new DataGenerationError('generation-changed');
      const book = candidates.wordbookId ? await getWordbook(candidates.wordbookId) : null;
      if (id !== sequence.current || readExpiredMode() !== null) return;
      const nextContext: ActionContext | null =
        book && candidates.wordbookId === book.id
          ? {
              wordbookId: book.id,
              studyDate: candidates.plan.studyDate,
              generation: candidates.generation,
            }
          : null;
      const prevContext = lastContextRef.current;
      lastContextRef.current = nextContext;
      if (
        (prevContext !== undefined && !sameActionContext(prevContext, nextContext)) ||
        (retryRef.current && !sameActionContext(retryRef.current.context, nextContext))
      ) {
        actionEpochRef.current++;
        retryRef.current = null;
        setRetry(null);
        setActionError(null);
      }
      setLoadedDictVersion(dictVersionAtStart);
      setData({ options, candidates, bookName: book?.name ?? null,
        sessions: list.sessions.filter(session => session.wordbookId === book?.id) });
      setSessionsInvalidated(false);
      readErrorRef.current = null;
      setReadError(null);
      setReadAfterSave(false);
    } catch (error) {
      if (id !== sequence.current) return;
      if (error instanceof DataGenerationError && error.code === 'generation-changed') {
        if (readExpiredMode() === null) {
          expiredModeRef.current = 'pre-commit';
        }
        actionEpochRef.current++;
        retryRef.current = null;
        setRetry(null);
        setActionError(null);
        setReadAfterSave(false);
        setSessionsInvalidated(true);
        setData(null);
        setExpired(true);
      }
      setLoadedDictVersion(prev => (prev === undefined ? dictVersionAtStart : prev));
      if (readExpiredMode() !== 'post-commit') {
        const message = describeSpellingError(error);
        readErrorRef.current = message;
        setReadError(message);
      }
    } finally {
      if (id === sequence.current) {
        loadingRef.current = false;
        setLoading(false);
      }
    }
  }, [generation, options, readExpiredMode]);

  const refreshState: StudyRefreshState = data
    ? data.candidates.wordbookId === null || data.bookName !== null
      ? { status: 'ready', wordbookId: data.candidates.wordbookId, studyDate: data.candidates.plan.studyDate }
      : { status: 'unmatched' }
    : readError
      ? { status: 'unmatched' }
      : { status: 'loading' };
  useStudyRefresh(refresh, refreshState);

  useEffect(() => {
    if (dictionary.checking || expired) return;
    if (loadedDictVersion === undefined) return;
    if (loadedDictVersion === dictionary.activeVersion) {
      handledDictVersionRef.current = dictionary.activeVersion;
      return;
    }
    if (handledDictVersionRef.current === dictionary.activeVersion) return;
    handledDictVersionRef.current = dictionary.activeVersion;
    void refresh();
  }, [dictionary.checking, dictionary.activeVersion, loadedDictVersion, expired, refresh]);
  const bookId = data?.candidates.wordbookId ?? null;
  const ids = manual?.bookId === bookId ? manual.ids : noWords;
  const mismatched = selection === 'manual' && manual !== null && manual.bookId !== bookId;
  const visibleSessions = !expired && !sessionsInvalidated ? (data?.sessions ?? []) : [];
  const previous = visibleSessions.find(session => session.spelling?.request)?.spelling?.request;
  const [limitRevision, setLimitRevision] = useState(0);
  const plan = data?.candidates.plan;
  const disabled = busy || retry !== null || expired;
  const ready = data?.options === options && !loading && !readError;

  async function run(action: PendingAction) {
    if (
      running.current ||
      expired ||
      loadingRef.current ||
      readErrorRef.current !== null ||
      !sameActionContext(action.context, lastContextRef.current ?? null)
    ) {
      return;
    }
    running.current = true;
    const myEpoch = actionEpochRef.current;
    const isCurrent = () => alive.current && myEpoch === actionEpochRef.current;
    setBusy(true);
    setActionError(null);
    try {
      await action.run(isCurrent);
      if (isCurrent()) {
        retryRef.current = null;
        setRetry(null);
      }
    } catch (error) {
      if (!isCurrent()) return;
      setActionError(error instanceof SpellingError || error instanceof DataGenerationError
        ? describeSpellingError(error) : `保存失败，可重试。 ${describeSpellingError(error)}`);
      if (error instanceof DataGenerationError && error.code === 'generation-changed') {
        if (expiredModeRef.current === null) {
          expiredModeRef.current = 'pre-commit';
        }
        setReadAfterSave(false);
        setSessionsInvalidated(true);
        setData(null);
        setExpired(true);
        retryRef.current = null;
        setRetry(null);
      } else if (error instanceof SpellingError && error.code !== 'settings-changed') {
        retryRef.current = null;
        setRetry(null);
        void refresh();
      } else {
        retryRef.current = action;
        setRetry(action);
      }
    } finally {
      running.current = false;
      if (alive.current) setBusy(false);
    }
  }

  function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = event.currentTarget.elements.namedItem('spellingLimit');
    if (!(input instanceof HTMLInputElement)) return;
    const requestedLimit = readPracticeLimit(input);
    setValidLimit(requestedLimit !== null);
    if (requestedLimit === null || !ready || !data || requestedLimit !== data.options.limit ||
        !bookId || mismatched || disabled || !data.candidates.wordIds.length) return;
    const snapshot = data.candidates;
    const context: ActionContext = {
      wordbookId: bookId,
      studyDate: snapshot.plan.studyDate,
      generation: snapshot.generation,
    };
    const request = { ...data.options, requestId: createSpellingRequestId(), wordbookId: bookId, studyDate: snapshot.plan.studyDate };
    void run({
      context,
      run: async (isCurrent) => {
        const view = await startSpellingSession(request, snapshot.generation);
        if (!isCurrent()) return;
        if (view) void navigate(spellingRoundPath(view.session.id), { replace: true, state: { entry } });
        else {
          setActionError('所选范围当前没有可练习的单词。');
          void refresh();
        }
      },
    });
  }

  return (
    <>
      <div className={practice.page}>
        <LargeTitle title="单词拼写" trailing={<PageTools />} />
        <div className={styles.session}>
          {entry?.from === 'wordbook' ? (
            <Button variant="plain" aria-label="返回" onClick={() => void navigate(-1)}>返回词表</Button>
          ) : (
            <span />
          )}
          <Button
            variant="secondary"
            compact
            disabled={expired || busy}
            onClick={(event) => {
              event.currentTarget.focus({ preventScroll: true });
              setManageOpen(true);
            }}
          >
            管理未完成练习
          </Button>
        </div>
        {readError && <InlineMessage tone="error">
          {expired
            ? readError
            : readAfterSave
              ? `操作已保存，拼写计划读取失败。 ${readError}`
              : sessionsInvalidated
                ? `未完成轮次状态已变更，当前未能重新读取最新拼写断点，请点击「重新读取」核对最新状态。 ${readError}`
                : readError}
        </InlineMessage>}
        {expired ? <Button onClick={reopenSpellingHome}>重新打开首页</Button> : readError &&
          <Button variant="secondary" busy={loading} onClick={() => void refresh()}>重新读取</Button>}
        {actionError && <InlineMessage tone="error">{actionError}</InlineMessage>}
        {retry && <div className={styles.actions}>
          <Button variant="secondary" busy={busy} disabled={expired || loading || Boolean(readError)} onClick={() => void run(retry)}>重试保存</Button>
          <Button variant="plain" disabled={busy} onClick={() => { retryRef.current = null; setRetry(null); setActionError(null); void refresh(); }}>取消重试</Button>
        </div>}
        {!data && loading && <p role="status" className={practice.loadingWrap}>正在读取拼写计划和断点…</p>}
        {data && <section className={styles.stack}>
          <div className={styles.session}>
            {data.bookName ? (
              <button
                type="button"
                className={styles.bookSwitcher}
                disabled={disabled || !ready}
                aria-label="切换词本"
                onClick={() => setPickerOpen(true)}
              >
                <span>{data.bookName}</span>
                <Icon name="chevronDown" size={18} />
              </button>
            ) : (
              <>
                <p>请在<Link to="/books">单词本</Link>创建或选择词本。</p>
                <Button variant="secondary" compact disabled={disabled || !ready} onClick={() => setPickerOpen(true)}>切换词本</Button>
              </>
            )}
            <Button variant="plain" compact disabled={disabled || !data || Boolean(readError)} aria-label="编辑每日拼写目标"
              onClick={() => setGoalEdit(true)}>调整计划</Button>
          </div>
          {plan && (
            <div className={styles.goalSummary}>
              <p>
                {plan.spellingTarget === 0
                  ? plan.completed > 0
                    ? `未设每日目标（今日已拼写 ${plan.completed} 词）`
                    : '未设每日目标'
                  : plan.remaining === 0
                    ? `每日目标已完成 · 今日已完成 ${plan.completed} / ${plan.spellingTarget} 词`
                    : `今日已完成 ${plan.completed} / ${plan.spellingTarget} 词`}
              </p>
              {plan.spellingTarget > 0 && <ProgressBar value={plan.completed} max={plan.spellingTarget} label="每日拼写进度" />}
            </div>
          )}
        </section>}
        {goalEdit && <DailyPlanEditor initial="spellingTarget" onClose={() => setGoalEdit(false)}
          onPartialSaved={() => { void refresh(); }}
          onSaved={() => { setGoalEdit(false); setReadAfterSave(true); void refresh(); }} />}

        {data && visibleSessions.length > 0 && <Card className={styles.stack}>
          <h2 className={styles.heading}>未完成的练习</h2>
          {visibleSessions.map((session, i) => {
            const request = session.spelling?.request;
            return <div className={styles.session} key={session.id}>
              <div className={styles.sessionMeta}>
                <time>{session.studyDate}</time><span>进度 {session.position} / {session.queue.length}</span>
              </div>
              <span>{promptLabels[request?.prompt ?? (session.spellingMode === 'dictation' ? 'dictation' : 'translation')]}
                {request ? ` · ${selectionLabels[request.selection]}` : ' · 原轮次未记录范围'}</span>
              <Button variant={i ? "secondary" : "primary"} fullWidth disabled={disabled || !ready} aria-label={`继续拼写 第 ${i + 1} 轮`} onClick={() => {
                const snapshot = data.candidates;
                if (!snapshot.wordbookId) return;
                const context: ActionContext = {
                  wordbookId: snapshot.wordbookId,
                  studyDate: snapshot.plan.studyDate,
                  generation: snapshot.generation,
                };
                void run({
                  context,
                  run: async (isCurrent) => {
                    const view = await resumeSpellingSession(session.id, snapshot.generation);
                    if (isCurrent()) void navigate(spellingRoundPath(view.session.id), { replace: true, state: { entry } });
                  },
                });
              }}>继续拼写</Button>
            </div>;
          })}
        </Card>}

        {data?.bookName && <section className={styles.stack}>
          <div className={styles.session}>
            <h2 className={styles.heading}>新练习</h2>
            <Button variant="plain" compact aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
              {expanded ? '收起选项' : '调整选项'}
            </Button>
          </div>
          {!expanded && <p>{promptLabels[prompt]} · {selectionLabels[selection]} · {validLimit
            ? limit ? `最多 ${limit} 词` : selection === 'daily' ? '按今日计划' : '不限数量' : '请修正数量上限'}</p>}
          <div hidden={!expanded}>
          {previous && bookId && <Button variant="plain" compact disabled={disabled || !ready} onClick={() => {
            setPrompt(previous.prompt);
            setSelection(previous.selection);
            setLimit(previous.limit ?? undefined);
            setValidLimit(true);
            setLimitRevision(value => value + 1);
            if (previous.selection === 'manual') setManual({ bookId, ids: previous.wordIds });
          }}>沿用最近未完成轮次的选项</Button>}
          <label className={styles.field}>出题方式
            <select disabled={disabled} value={prompt} onChange={event => setPrompt(event.target.value as SpellingPrompt)}>
              {spellingPrompts.map(value => <option key={value} value={value}>{promptLabels[value]}</option>)}
            </select>
          </label>
          <label className={styles.field}>选词范围
            <select disabled={disabled} value={selection} onChange={event => setSelection(event.target.value as SpellingSelection)}>
              {spellingSelections.map(value => <option key={value} value={value}>{selectionLabels[value]}</option>)}
            </select>
          </label>
          </div>
          <form className={styles.stack} noValidate onSubmit={start}>
            <div hidden={!expanded}>
            <TextField key={limitRevision} label="练习数量上限" name="spellingLimit" type="number" min={1} step={1}
              max={Number.MAX_SAFE_INTEGER} placeholder="不限" defaultValue={limit ?? ''}
              error={validLimit ? undefined : '请输入正整数，或留空使用全部可用候选。'}
              disabled={disabled} onInput={event => {
                const value = readPracticeLimit(event.currentTarget);
                setValidLimit(value !== null);
                if (value !== null) setLimit(value);
              }} />
            </div>
            {!ready && !readError && <p role="status">正在读取可练习单词…</p>}
            {ready && <div aria-live="polite">
              {mismatched ? null : selection === 'daily' && plan?.remaining === 0
                ? <p>{plan.spellingTarget ? '每日目标已完成（今日拼写额度已用完）' : '当前每日拼写目标为 0'}，可调整计划或更换选词范围。</p>
                : <>
                  {data.candidates.wordIds.length > 0 && <p>可练习 {data.candidates.wordIds.length} 词</p>}
                  {data.candidates.unavailableWordIds.length > 0 &&
                    <p>{data.candidates.unavailableWordIds.length} 词缺少中文释义，可切换为英文听写。</p>}
                  {!data.candidates.wordIds.length && !data.candidates.unavailableWordIds.length &&
                    <p>{selection === 'manual' && !ids.length ? '请在选项中指定单词。' : <>
                      范围内暂无可练习的词，请调整选项{bookId && <>或<Link to={bookImportPath(bookId)}>导入单词</Link></>}。
                    </>}</p>}
                </>}
            </div>}
            <Button type="submit" variant={visibleSessions.length ? "secondary" : "primary"} disabled={disabled || !ready || !validLimit || mismatched || !data.candidates.wordIds.length}>开始练习</Button>
          </form>
          {expanded && selection === 'manual' && bookId && <>
            {mismatched && <InlineMessage tone="warning">所选单词来自另一个词本。请切回原词本，或在当前词本重新选择。</InlineMessage>}
            <ManualWordPicker key={bookId} bookId={bookId} ids={ids} disabled={disabled}
              onChange={ids => setManual({ bookId, ids })} />
          </>}
        </section>}
      </div>
      <WordbookPicker open={pickerOpen && !expired} title="切换当前单词本" selectedId={bookId} allowCreate={false}
        emptyHint="请先在单词本页面创建词本。" onClose={() => setPickerOpen(false)} onSelect={async book => {
          await selectActive(book.id);
          if (alive.current) void refresh();
        }} />
      <UnfinishedSessionsSheet
        open={manageOpen}
        kind="spelling"
        expectedGeneration={generation}
        onResumeSpelling={async (item) => {
          const view = await resumeSpellingSession(item.sessionId, generation);
          if (!alive.current) return;
          if (view.state === 'ready') {
            setManageOpen(false);
            void navigate(spellingRoundPath(view.session.id), { replace: true, state: { entry } });
            return;
          }
          void refresh();
          if (view.state === 'abandoned') {
            throw new Error('该拼写轮次已在其他页面放弃，列表已刷新。');
          }
          if (view.state === 'completed') {
            throw new Error('该拼写轮次已自然完成或已无可继续单词，列表已刷新。');
          }
          if (view.state === 'quota-reached') {
            throw new Error('今日拼写额度已用完，当前无法继续此轮。');
          }
          if (view.state === 'book-changed') {
            throw new Error('当前单词本已变化，请先核对后再继续。');
          }
          throw new Error('原单词本已删除，无法继续原轮次。');
        }}
        onSwitchWordbook={async (wordbookId) => {
          await selectActive(wordbookId);
          if (alive.current) {
            setSessionsInvalidated(true);
            void refresh();
          }
        }}
        onChanged={() => {
          if (!alive.current) return;
          setSessionsInvalidated(true);
          return refresh();
        }}
        onGenerationChanged={(mode) => {
          if (expiredModeRef.current !== 'post-commit') {
            expiredModeRef.current = mode;
          }
          actionEpochRef.current++;
          retryRef.current = null;
          setRetry(null);
          setActionError(null);
          setReadAfterSave(false);
          setSessionsInvalidated(true);
          setData(null);
          setExpired(true);
          const message =
            expiredModeRef.current === 'post-commit'
              ? '数据已恢复，刚才提交的放弃操作可能已被恢复覆盖，请重新打开页面核对当前状态。'
              : new DataGenerationError('generation-changed').message;
          readErrorRef.current = message;
          setReadError(message);
        }}
        onClose={() => setManageOpen(false)}
      />
    </>
  );
}

function ManualWordPicker({ bookId, ids, disabled, onChange }: {
  bookId: WordbookId; ids: WordId[]; disabled: boolean; onChange: (ids: WordId[]) => void;
}) {
  const [search, setSearch] = useState('');
  const term = useDebouncedValue(search, 200);
  const [offset, setOffset] = useState(0);
  const [result, setResult] = useState<{
    term: string; offset: number; page: Awaited<ReturnType<typeof listLearningWords>>;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const refresh = useCallback(() => setAttempt(value => value + 1), []);
  useStudyRefresh(refresh);
  const page = term === search && result?.term === term && result.offset === offset ? result.page : null;

  useEffect(() => {
    let active = true;
    void listLearningWords(bookId, { search: term, offset, limit: pickerPageSize }).then(page => {
      if (active) { setResult({ term, offset, page }); setError(null); }
    }, reason => { if (active) setError(describeSpellingError(reason)); });
    return () => { active = false; };
  }, [bookId, term, offset, attempt]);

  return <fieldset className={styles.stack} disabled={disabled}>
    <legend>手动选词</legend>
    <TextField label="搜索词本单词" type="search" value={search} onChange={event => {
      setSearch(event.target.value);
      setOffset(0);
    }} />
    <div className={styles.actions}>
      <span>已选 {ids.length} 词</span>
      {ids.length > 0 && <Button variant="plain" compact onClick={() => onChange([])}>清空所选</Button>}
    </div>
    {error ? <>
      <InlineMessage tone="error">{error}</InlineMessage>
      <Button variant="secondary" onClick={() => { setError(null); setResult(null); refresh(); }}>重新读取词表</Button>
    </> : !page ? <p role="status">正在读取词表…</p> : <>
      {page.items.length === 0 && <p>没有匹配的词本成员。</p>}
      <div className={styles.words}>
        {page.items.map(word => <label key={word.wordId} className={styles.wordOption}>
          <input type="checkbox" checked={ids.includes(word.wordId)} onChange={event =>
            onChange(event.target.checked ? [...ids, word.wordId] : ids.filter(id => id !== word.wordId))} />
          <span>{word.word}{word.translation && ` · ${word.translation}`}</span>
        </label>)}
      </div>
      {(offset > 0 || offset + page.items.length < page.total) && <div className={styles.actions}>
        <Button variant="secondary" compact disabled={offset === 0} onClick={() => setOffset(offset - pickerPageSize)}>上一页</Button>
        <Button variant="secondary" compact disabled={offset + page.items.length >= page.total}
          onClick={() => setOffset(offset + pickerPageSize)}>下一页</Button>
      </div>}
    </>}
  </fieldset>;
}
