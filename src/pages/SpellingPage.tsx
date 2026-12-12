import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { InlineMessage } from '../components/InlineMessage';
import { NavBar } from '../components/NavBar';
import { ProgressBar } from '../components/ProgressBar';
import { TextField } from '../components/TextField';
import { WordbookPicker } from '../components/WordbookPicker';
import {
  describeSpellingError, promptLabels, reopenSpellingHome, selectionLabels, spellingRoundPath, type SpellingSetupLocation,
} from '../components/spelling-ui';
import practice from '../components/StudyPractice.module.css';
import { useDataGeneration } from '../hooks/useDataGeneration';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { useDictionaryStatus } from '../hooks/useDictionaryStatus';
import { useStudyRefresh } from '../hooks/useStudyRefresh';
import { useWordbooks } from '../hooks/useWordbooks';
import { DataGenerationError } from '../services/data-generation';
import { listLearningWords } from '../services/learning-word-list';
import {
  createSpellingRequestId, getSpellingCandidates, listResumableSpellingSessions, resumeSpellingSession,
  SpellingError, startSpellingSession, updateDailySpellingPlan, type SpellingCandidates,
} from '../services/spelling-sessions';
import { getWordbook } from '../services/wordbooks';
import type { WordbookId, WordId } from '../types';
import { spellingPrompts, spellingSelections, type SpellingPrompt, type SpellingSelection, type SpellingTrainingOptions } from '../types/spelling';
import styles from './SpellingPage.module.css';

const pickerPageSize = 30;
const noWords: WordId[] = [];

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
  const [goalEdit, setGoalEdit] = useState<{ snapshot: SpellingCandidates; text: string } | null>(null);
  const [data, setData] = useState<{
    options: SpellingTrainingOptions;
    candidates: SpellingCandidates;
    bookName: string | null;
    sessions: Awaited<ReturnType<typeof listResumableSpellingSessions>>['sessions'];
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [readError, setReadError] = useState<string | null>(null);
  const [readAfterSave, setReadAfterSave] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState<(() => Promise<void>) | null>(null);
  const [expired, setExpired] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const running = useRef(false);
  const alive = useRef(true);
  const sequence = useRef(0);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; sequence.current++; };
  }, []);

  const manualIds = manual?.ids ?? noWords;
  const options = useMemo<SpellingTrainingOptions>(() => selection === 'manual'
    ? { prompt, selection, wordIds: manualIds, limit }
    : { prompt, selection, limit }, [prompt, selection, manualIds, limit]);

  const refresh = useCallback(async () => {
    const id = ++sequence.current;
    setLoading(true);
    try {
      const [candidates, list] = await Promise.all([getSpellingCandidates(options), listResumableSpellingSessions()]);
      if (candidates.generation !== generation || list.generation !== generation) throw new DataGenerationError('generation-changed');
      const book = candidates.wordbookId ? await getWordbook(candidates.wordbookId) : null;
      if (id !== sequence.current) return;
      setData({ options, candidates, bookName: book?.name ?? null,
        sessions: list.sessions.filter(session => session.wordbookId === book?.id) });
      setReadError(null);
      setReadAfterSave(false);
    } catch (error) {
      if (id !== sequence.current) return;
      if (error instanceof DataGenerationError && error.code === 'generation-changed') setExpired(true);
      setReadError(describeSpellingError(error));
    } finally {
      if (id === sequence.current) setLoading(false);
    }
  }, [generation, options, dictionary.activeVersion]);

  useStudyRefresh(refresh);
  const bookId = data?.candidates.wordbookId ?? null;
  const ids = manual?.bookId === bookId ? manual.ids : noWords;
  const mismatched = selection === 'manual' && manual !== null && manual.bookId !== bookId;
  const plan = data?.candidates.plan;
  const disabled = busy || retry !== null || expired;
  const ready = data?.options === options && !loading && !readError;

  async function run(action: () => Promise<void>) {
    if (running.current || expired) return;
    running.current = true;
    setBusy(true);
    setActionError(null);
    try {
      await action();
      if (alive.current) setRetry(null);
    } catch (error) {
      if (!alive.current) return;
      setActionError(error instanceof SpellingError || error instanceof DataGenerationError
        ? describeSpellingError(error) : `保存失败，可重试。 ${describeSpellingError(error)}`);
      if (error instanceof DataGenerationError && error.code === 'generation-changed') {
        setExpired(true);
        setRetry(null);
      } else if (error instanceof SpellingError && error.code !== 'settings-changed') {
        setRetry(null);
        if (error.code === 'study-date-changed') setGoalEdit(null);
        void refresh();
      } else {
        setRetry(() => action);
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
    const request = { ...data.options, requestId: createSpellingRequestId(), wordbookId: bookId, studyDate: snapshot.plan.studyDate };
    void run(async () => {
      const view = await startSpellingSession(request, snapshot.generation);
      if (!alive.current) return;
      if (view) void navigate(spellingRoundPath(view.session.id), { replace: true, state: { entry } });
      else {
        setActionError('所选范围当前没有可练习的单词。');
        void refresh();
      }
    });
  }

  return (
    <>
      <NavBar title="单词拼写" onBack={() => {
        if (entry?.from === 'home' || entry?.from === 'wordbook') void navigate(-1);
        else void navigate('/', { replace: true });
      }} />
      <div className={practice.page}>
        {readError && <InlineMessage tone="error">
          {readAfterSave ? `操作已保存，拼写计划读取失败。 ${readError}` : readError}
        </InlineMessage>}
        {expired ? <Button onClick={reopenSpellingHome}>重新打开首页</Button> : readError &&
          <Button variant="secondary" busy={loading} onClick={() => void refresh()}>重新读取</Button>}
        {actionError && <InlineMessage tone="error">{actionError}</InlineMessage>}
        {retry && <div className={styles.actions}>
          <Button variant="secondary" busy={busy} disabled={expired} onClick={() => void run(retry)}>重试保存</Button>
          <Button variant="plain" disabled={busy} onClick={() => { setRetry(null); setActionError(null); void refresh(); }}>取消重试</Button>
        </div>}
        {!data && loading && <p role="status" className={practice.loadingWrap}>正在读取拼写计划和断点…</p>}
        {data && <Card className={styles.stack}>
          <h2 className={styles.heading}>每日拼写进度</h2>
          <div className={styles.session}>
            <p>{data.bookName ? `当前词本：${data.bookName}` : <>请在<Link to="/books">单词本</Link>创建或选择词本。</>}</p>
            <Button variant="secondary" compact disabled={disabled || !ready} onClick={() => setPickerOpen(true)}>切换词本</Button>
          </div>
          {plan && <p>{plan.studyDate} · 已完成 {plan.completed} / {plan.spellingTarget} 词</p>}
          {plan && plan.spellingTarget > 0 && <ProgressBar value={plan.completed} max={plan.spellingTarget} label="每日拼写进度" />}
          {goalEdit ? <form className={styles.actions} onSubmit={event => {
            event.preventDefault();
            const target = Number(goalEdit.text);
            const { generation, plan } = goalEdit.snapshot;
            if (disabled || !goalEdit.text || !Number.isSafeInteger(target) || target < 0) return;
            void run(async () => {
              await updateDailySpellingPlan(target, plan.studyDate, generation);
              if (alive.current) { setGoalEdit(null); setReadAfterSave(true); void refresh(); }
            });
          }}>
            <TextField label="每日拼写目标" type="number" min={0} step={1} required disabled={disabled}
              value={goalEdit.text} onChange={event => setGoalEdit({ ...goalEdit, text: event.target.value })} />
            <Button type="submit" disabled={disabled}>保存目标</Button>
            <Button variant="plain" disabled={disabled} onClick={() => setGoalEdit(null)}>取消</Button>
          </form> : <Button variant="secondary" disabled={disabled || !ready} onClick={() => setGoalEdit({
            snapshot: data.candidates, text: String(data.candidates.plan.spellingTarget),
          })}>编辑每日拼写目标</Button>}
        </Card>}

        {data && data.sessions.length > 0 && <Card className={styles.stack}>
          <h2 className={styles.heading}>拼写断点</h2>
          {data.sessions.map((session, i) => {
            const request = session.spelling?.request;
            return <div className={styles.session} key={session.id}>
              <span>{session.studyDate} · {promptLabels[request?.prompt ?? (session.spellingMode === 'dictation' ? 'dictation' : 'translation')]}
                {request && ` · ${selectionLabels[request.selection]}`} · 进度 {session.position} / {session.queue.length}</span>
              <Button variant="secondary" compact disabled={disabled || !ready} aria-label={`继续拼写 第 ${i + 1} 轮`} onClick={() => {
                const snapshot = data.candidates;
                void run(async () => {
                  const view = await resumeSpellingSession(session.id, snapshot.generation);
                  if (alive.current) void navigate(spellingRoundPath(view.session.id), { replace: true, state: { entry } });
                });
              }}>继续拼写</Button>
            </div>;
          })}
        </Card>}

        {data?.bookName && <Card className={styles.stack}>
          <h2 className={styles.heading}>开始拼写</h2>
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
          <form className={styles.stack} noValidate onSubmit={start}>
            <TextField label="练习数量上限" name="spellingLimit" type="number" min={1} step={1}
              max={Number.MAX_SAFE_INTEGER} placeholder="不限" defaultValue={limit ?? ''}
              error={validLimit ? undefined : '请输入正整数，或留空使用全部可用候选。'}
              disabled={disabled} onInput={event => {
                const value = readPracticeLimit(event.currentTarget);
                setValidLimit(value !== null);
                if (value !== null) setLimit(value);
              }} />
            {!ready && !readError && <p role="status">正在读取可练习单词…</p>}
            {ready && <div aria-live="polite">
              <p>可练习 {mismatched ? 0 : data.candidates.wordIds.length} 词</p>
              {!mismatched && data.candidates.unavailableWordIds.length > 0 &&
                <p>{data.candidates.unavailableWordIds.length} 词缺少中文释义，可切换为英文听写。</p>}
              {selection === 'daily' && plan?.remaining === 0 && <p>今日拼写额度已用完或目标为 0，可调整目标或选择其他范围。</p>}
              {!mismatched && !data.candidates.wordIds.length && <p>所选范围当前没有可练习的单词。</p>}
            </div>}
            <Button type="submit" disabled={disabled || !ready || !validLimit || mismatched || !data.candidates.wordIds.length}>开始练习</Button>
          </form>
          {selection === 'manual' && bookId && <>
            {mismatched && <InlineMessage tone="warning">所选单词来自另一个词本。请切回原词本，或在当前词本重新选择。</InlineMessage>}
            <ManualWordPicker key={bookId} bookId={bookId} ids={ids} disabled={disabled}
              onChange={ids => setManual({ bookId, ids })} />
          </>}
        </Card>}
      </div>
      <WordbookPicker open={pickerOpen && !expired} title="切换当前单词本" selectedId={bookId} allowCreate={false}
        emptyHint="请先在单词本页面创建词本。" onClose={() => setPickerOpen(false)} onSelect={async book => {
          await selectActive(book.id);
          if (alive.current) void refresh();
        }} />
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
