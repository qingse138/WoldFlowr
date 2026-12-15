import { useCallback, useEffect, useRef, useState } from 'react';
import { useDataGeneration } from '../hooks/useDataGeneration';
import { useStudyRefresh } from '../hooks/useStudyRefresh';
import { trackAppWrite } from '../lib/app-writes';
import { DailyRecallPlanError, getDailyRecallPlan, updateDailyRecallPlan, type DailyRecallPlan } from '../services/daily-recall-plan';
import { getDailySpellingPlan, updateDailySpellingPlan, SpellingError } from '../services/spelling-sessions';
import { DataGenerationError } from '../services/data-generation';
import { Button } from './Button';
import { describeError } from './format';
import { Sheet } from './Sheet';
import { TextField } from './TextField';
import styles from './DailyPlanEditor.module.css';

const labels = { newWordTarget: '今日新词目标', reviewTarget: '今日复习目标', spellingTarget: '每日拼写目标' };
export type PlanField = keyof typeof labels;

export function DailyPlanEditor({ initial, recall, onClose, onSaved }: {
  initial: PlanField;
  recall?: DailyRecallPlan;
  onClose: () => void;
  onSaved: () => void;
}) {
  const generation = useDataGeneration();
  const [field, setField] = useState(initial);
  const [plan, setPlan] = useState(recall);
  const [spelling, setSpelling] = useState<Awaited<ReturnType<typeof getDailySpellingPlan>>>();
  const [draft, setDraft] = useState<{ day: string; text: string } | null>(null);
  const [notice, setNotice] = useState('');
  const [readError, setReadError] = useState('');
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const sequence = useRef(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; sequence.current++; };
  }, []);
  const refresh = useCallback(async () => {
    const id = ++sequence.current;
    try {
      const [next, goal] = await Promise.all([getDailyRecallPlan(), getDailySpellingPlan()]);
      if (id !== sequence.current) return;
      if (goal.generation !== generation) throw new DataGenerationError('generation-changed');
      if (next.studyDate !== goal.studyDate) throw new Error('学习日已变化，请重新读取。');
      setPlan(next);
      setSpelling(goal);
      setReadError('');
      return next;
    } catch (error) {
      if (id === sequence.current) setReadError(describeError(error));
    }
  }, [generation]);
  useStudyRefresh(refresh);

  const target = (key: PlanField) => key === 'spellingTarget' ? spelling?.spellingTarget : plan?.targets[key];
  const completed = (key: PlanField) => key === 'spellingTarget' ? spelling?.completed :
    key === 'newWordTarget' ? plan?.completed.new : plan?.completed.review;
  const value = draft?.text ?? String(target(field) ?? '');
  const changed = draft && plan && draft.day !== plan.studyDate;
  const confirmDay = '已进入新的学习日，已刷新今日计划，请确认后再次保存。';
  const save = trackAppWrite(async () => {
    if (!plan || saving.current || readError) return;
    if (changed) {
      setDraft({ day: plan.studyDate, text: value });
      setNotice(confirmDay);
      return;
    }
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
      setNotice('请输入大于或等于 0 的整数');
      return;
    }
    saving.current = true;
    setBusy(true);
    setNotice('');
    try {
      if (field === 'spellingTarget') await updateDailySpellingPlan(Number(value), plan.studyDate, generation);
      else await updateDailyRecallPlan({ [field]: Number(value) }, plan.studyDate, generation);
      if (alive.current) onSaved();
    } catch (error) {
      if (!alive.current) return;
      if ((error instanceof DailyRecallPlanError || error instanceof SpellingError) && error.code === 'study-date-changed') {
        const next = await refresh();
        if (next) setDraft({ day: next.studyDate, text: value });
        setNotice(confirmDay);
      } else setNotice(describeError(error));
    } finally {
      saving.current = false;
      if (alive.current) setBusy(false);
    }
  });

  return <Sheet open title={`修改${labels[field]}`} onClose={() => { if (!saving.current) onClose(); }}>
    <form className={styles.editor} onSubmit={event => { event.preventDefault(); void save(); }}>
      {plan && <p>当前学习日：{plan.studyDate} · 各词本共用</p>}
      {readError && <div role="alert">{readError}<Button variant="plain" onClick={() => void refresh()}>重新读取</Button></div>}
      <div className={styles.fields}>
        {(Object.keys(labels) as PlanField[]).map(key => <button key={key} type="button" disabled={busy}
          aria-pressed={key === field} onClick={() => {
            if (key !== field) { setField(key); setDraft(null); setNotice(''); }
          }}>
          {key === 'reviewTarget' ? '复习上限' : key === 'newWordTarget' ? '新词' : '拼写'}
          <strong>{completed(key) ?? '…'} / {target(key) ?? '…'}</strong>
        </button>)}
      </div>
      <p>已完成 / 目标。每次只保存所选项，调低目标保留已完成记录。复习只安排到期词，主动选词拼写不限额。</p>
      {target(field) !== undefined && plan && <TextField label={labels[field]} inputMode="numeric" type="number" min={0} step={1}
        value={value} disabled={busy} onChange={event => {
          setDraft({ day: draft?.day ?? plan.studyDate, text: event.target.value });
          setNotice('');
        }} />}
      {changed && <p role="alert">编辑时的学习日为 {draft.day}。已进入新的学习日，请确认是否沿用草稿。</p>}
      {notice && <p role="alert">{notice}</p>}
      <Button type="submit" busy={busy} disabled={!value || !!readError}>{field === 'spellingTarget' ? '保存目标' : '保存计划'}</Button>
    </form>
  </Sheet>;
}
