import { useCallback, useEffect, useRef, useState } from 'react';
import { useDataGeneration } from '../hooks/useDataGeneration';
import { useStudyRefresh } from '../hooks/useStudyRefresh';
import { trackAppWrite } from '../lib/app-writes';
import {
  DailyRecallPlanError,
  getDailyRecallPlan,
  updateDailyRecallPlan,
  type DailyRecallPlan,
} from '../services/daily-recall-plan';
import { DataGenerationError, getDataGeneration, type DataGeneration } from '../services/data-generation';
import {
  getDailySpellingPlan,
  SpellingError,
  updateDailySpellingPlan,
} from '../services/spelling-sessions';
import type { StudyDate } from '../types';
import { Button } from './Button';
import { describeError } from './format';
import { Sheet } from './Sheet';
import { TextField } from './TextField';
import styles from './DailyPlanEditor.module.css';

const FIELD_ORDER = ['newWordTarget', 'reviewTarget', 'spellingTarget'] as const;
export type PlanField = (typeof FIELD_ORDER)[number];

const FIELD_META: Record<PlanField, { label: string; targetLabel: string; hint: string }> = {
  newWordTarget: {
    label: '今日新词目标',
    targetLabel: '当前目标',
    hint: '调低目标不会删除今日已完成记录。',
  },
  reviewTarget: {
    label: '今日复习上限',
    targetLabel: '当前上限',
    hint: '仅限制每日复习上限，并非实际到期数量。',
  },
  spellingTarget: {
    label: '每日拼写目标',
    targetLabel: '当前目标',
    hint: '设为 0 表示未设每日目标；主动选词拼写不受此限制。',
  },
};

type PlanSnapshot = {
  studyDate: StudyDate;
  generation: DataGeneration;
  targets: Record<PlanField, number>;
  completed: Record<PlanField, number>;
};

type FieldDraft = {
  day: StudyDate;
  text: string;
};

type DraftMap = Partial<Record<PlanField, FieldDraft>>;

type SaveFeedback = {
  kind: 'info' | 'partial' | 'error';
  message: string;
  savedFields?: PlanField[];
  failedFields?: PlanField[];
};

function parseTarget(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) ? value : null;
}

function formatFieldNames(fields: readonly PlanField[]): string {
  return fields.map((field) => FIELD_META[field].label).join('、');
}

const GENERATION_BLOCKED_MSG =
  '数据已恢复，旧操作未执行。当前弹窗中的计划已过期，请关闭弹窗并重新打开以核对最新计划。';

export function DailyPlanEditor({
  initial,
  recall,
  onClose,
  onSaved,
  onPartialSaved,
}: {
  initial: PlanField;
  recall?: DailyRecallPlan;
  onClose: () => void;
  onSaved: () => void;
  onPartialSaved?: () => void;
}) {
  const generation = useDataGeneration();
  const capturedGenerationRef = useRef<DataGeneration>(generation);

  const [snapshot, setSnapshot] = useState<PlanSnapshot | null>(null);
  const [drafts, setDrafts] = useState<DraftMap>({});
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<PlanField, string>>>({});
  const [feedback, setFeedback] = useState<SaveFeedback | null>(null);
  const [dayChangeBanner, setDayChangeBanner] = useState<string | null>(null);
  const [readError, setReadError] = useState('');
  const [generationBlocked, setGenerationBlocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [recentlySaved, setRecentlySaved] = useState<PlanField[]>([]);

  const savingRef = useRef(false);
  const sequenceRef = useRef(0);
  const aliveRef = useRef(true);
  const hasPartialSavedRef = useRef(false);
  const focusedInitialRef = useRef(false);

  const newWordInputRef = useRef<HTMLInputElement>(null);
  const reviewInputRef = useRef<HTMLInputElement>(null);
  const spellingInputRef = useRef<HTMLInputElement>(null);
  const inputRefs: Record<PlanField, React.RefObject<HTMLInputElement | null>> = {
    newWordTarget: newWordInputRef,
    reviewTarget: reviewInputRef,
    spellingTarget: spellingInputRef,
  };

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      sequenceRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (generation !== capturedGenerationRef.current) {
      setGenerationBlocked(true);
      setReadError('');
      setFeedback({
        kind: 'error',
        message: GENERATION_BLOCKED_MSG,
      });
    }
  }, [generation]);

  const refresh = useCallback(
    async (options?: { allowDuringSave?: boolean }): Promise<PlanSnapshot | null> => {
      if (savingRef.current && !options?.allowDuringSave) return null;
      const expectedGeneration = capturedGenerationRef.current;
      if (generation !== expectedGeneration) {
        if (aliveRef.current) {
          setGenerationBlocked(true);
          setFeedback({
            kind: 'error',
            message: GENERATION_BLOCKED_MSG,
          });
        }
        return null;
      }

      const id = ++sequenceRef.current;
      try {
        const [nextRecall, nextSpelling, liveGeneration] = await Promise.all([
          getDailyRecallPlan(),
          getDailySpellingPlan(),
          getDataGeneration(),
        ]);
        if (!aliveRef.current || id !== sequenceRef.current) return null;
        if (nextSpelling.generation !== expectedGeneration || liveGeneration !== expectedGeneration) {
          throw new DataGenerationError('generation-changed');
        }
        if (nextRecall.studyDate !== nextSpelling.studyDate) {
          throw new Error('学习日已变化，请重新读取。');
        }
        const nextSnapshot: PlanSnapshot = {
          studyDate: nextRecall.studyDate,
          generation: expectedGeneration,
          targets: {
            newWordTarget: nextRecall.targets.newWordTarget,
            reviewTarget: nextRecall.targets.reviewTarget,
            spellingTarget: nextSpelling.spellingTarget,
          },
          completed: {
            newWordTarget: nextRecall.completed.new,
            reviewTarget: nextRecall.completed.review,
            spellingTarget: nextSpelling.completed,
          },
        };
        setSnapshot(nextSnapshot);
        setReadError('');
        return nextSnapshot;
      } catch (error) {
        if (!aliveRef.current || id !== sequenceRef.current) return null;
        if (error instanceof DataGenerationError) {
          setGenerationBlocked(true);
          setReadError('');
          setFeedback({
            kind: 'error',
            message: GENERATION_BLOCKED_MSG,
          });
          return null;
        }
        setReadError(describeError(error));
        return null;
      }
    },
    [generation],
  );

  useStudyRefresh(refresh);

  useEffect(() => {
    if (!snapshot || focusedInitialRef.current) return;
    const targetInput = inputRefs[initial].current;
    if (!targetInput) return;
    focusedInitialRef.current = true;
    const active = document.activeElement;
    if (!active || active === document.body || active.getAttribute('role') === 'dialog') {
      targetInput.focus();
    }
  }, [initial, snapshot]);

  const staleDayDrafts = snapshot
    ? FIELD_ORDER.filter((key) => {
        const draft = drafts[key];
        return draft !== undefined && draft.day !== snapshot.studyDate;
      })
    : [];
  const staleDayOrigin = staleDayDrafts.length > 0 ? drafts[staleDayDrafts[0]]?.day ?? null : null;

  const getFieldValue = (key: PlanField): string => {
    const draft = drafts[key];
    if (draft !== undefined) return draft.text;
    if (snapshot) return String(snapshot.targets[key]);
    if (recall && key !== 'spellingTarget') return String(recall.targets[key]);
    return '';
  };

  const getFieldCompleted = (key: PlanField): number | null => {
    if (snapshot) return snapshot.completed[key];
    if (recall) {
      if (key === 'newWordTarget') return recall.completed.new;
      if (key === 'reviewTarget') return recall.completed.review;
    }
    return null;
  };

  const getFieldPersistedTarget = (key: PlanField): number | null => {
    if (snapshot) return snapshot.targets[key];
    if (recall && key !== 'spellingTarget') return recall.targets[key];
    return null;
  };

  const handleFieldChange = (key: PlanField, nextText: string) => {
    if (!snapshot || generationBlocked || busy) return;
    setDrafts((previous) => ({
      ...previous,
      [key]: {
        day: previous[key]?.day ?? snapshot.studyDate,
        text: nextText,
      },
    }));
    setFieldErrors((previous) => {
      if (!previous[key]) return previous;
      const copy = { ...previous };
      delete copy[key];
      return copy;
    });
    setRecentlySaved((previous) => previous.filter((item) => item !== key));
    if (feedback?.kind === 'info') {
      setFeedback(null);
    }
  };

  const handleDiscardDrafts = () => {
    if (busy) return;
    setDrafts({});
    setFieldErrors({});
    setDayChangeBanner(null);
    setFeedback(null);
  };

  const handleClose = () => {
    if (savingRef.current) return;
    if (hasPartialSavedRef.current) {
      onPartialSaved?.();
    }
    onClose();
  };

  const save = trackAppWrite(async () => {
    if (!snapshot || savingRef.current || readError || generationBlocked) return;
    const expectedGeneration = capturedGenerationRef.current;
    if (generation !== expectedGeneration) {
      setGenerationBlocked(true);
      setFeedback({
        kind: 'error',
        message: GENERATION_BLOCKED_MSG,
      });
      return;
    }

    // 1. Validate all edited fields before checking day confirmation or writing.
    const nextErrors: Partial<Record<PlanField, string>> = {};
    const parsedDrafts: Partial<Record<PlanField, number>> = {};
    for (const key of FIELD_ORDER) {
      const draft = drafts[key];
      if (draft === undefined) continue;
      const parsed = parseTarget(draft.text);
      if (parsed === null) {
        nextErrors[key] = '请输入大于或等于 0 的整数';
      } else {
        parsedDrafts[key] = parsed;
      }
    }
    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      setFeedback({ kind: 'error', message: '请先修正标红的输入项后再保存。' });
      return;
    }

    // 2. If drafts were created on an older study date (e.g. background rollover),
    // require explicit user confirmation on the new study date before writing.
    if (staleDayDrafts.length > 0) {
      const updatedDrafts: DraftMap = {};
      for (const key of FIELD_ORDER) {
        const draft = drafts[key];
        if (draft) {
          updatedDrafts[key] = { day: snapshot.studyDate, text: draft.text };
        }
      }
      setDrafts(updatedDrafts);
      setDayChangeBanner(
        `已进入新的学习日（${snapshot.studyDate}），已刷新今日实际计划。请核对后再次点击「保存计划」沿用未保存草稿，或点击「放弃草稿」。`,
      );
      setFeedback(null);
      return;
    }

    // 3. Determine actual modified fields (never submit unmodified fields).
    const recallPatch: Partial<Pick<Record<PlanField, number>, 'newWordTarget' | 'reviewTarget'>> = {};
    const recallFieldsToSave: PlanField[] = [];
    if (
      parsedDrafts.newWordTarget !== undefined &&
      parsedDrafts.newWordTarget !== snapshot.targets.newWordTarget
    ) {
      recallPatch.newWordTarget = parsedDrafts.newWordTarget;
      recallFieldsToSave.push('newWordTarget');
    }
    if (
      parsedDrafts.reviewTarget !== undefined &&
      parsedDrafts.reviewTarget !== snapshot.targets.reviewTarget
    ) {
      recallPatch.reviewTarget = parsedDrafts.reviewTarget;
      recallFieldsToSave.push('reviewTarget');
    }

    const spellingToSave =
      parsedDrafts.spellingTarget !== undefined &&
      parsedDrafts.spellingTarget !== snapshot.targets.spellingTarget
        ? parsedDrafts.spellingTarget
        : null;

    if (recallFieldsToSave.length === 0 && spellingToSave === null) {
      setDrafts({});
      setFieldErrors({});
      setDayChangeBanner(null);
      setFeedback({ kind: 'info', message: '当前目标没有变化，无需保存。' });
      return;
    }

    savingRef.current = true;
    setBusy(true);
    setFieldErrors({});
    setFeedback(null);
    setDayChangeBanner(null);

    const expectedStudyDate = snapshot.studyDate;
    const savedInThisAttempt: PlanField[] = [];
    const failedFields: PlanField[] = [];
    let failureError: unknown = null;

    try {
      // Deterministic order: 1) recall patch (if any), 2) spelling target (if any).
      if (recallFieldsToSave.length > 0) {
        try {
          await updateDailyRecallPlan(recallPatch, expectedStudyDate, expectedGeneration);
          savedInThisAttempt.push(...recallFieldsToSave);
        } catch (error) {
          failureError = error;
          failedFields.push(...recallFieldsToSave);
          if (spellingToSave !== null) {
            failedFields.push('spellingTarget');
          }
        }
      }

      if (failureError === null && spellingToSave !== null) {
        try {
          await updateDailySpellingPlan(spellingToSave, expectedStudyDate, expectedGeneration);
          savedInThisAttempt.push('spellingTarget');
        } catch (error) {
          failureError = error;
          failedFields.push('spellingTarget');
        }
      }

      if (!aliveRef.current) return;

      if (failureError === null) {
        setDrafts({});
        setRecentlySaved([]);
        onSaved();
        return;
      }

      // Remove only successfully persisted drafts; preserve failed drafts for accurate retry.
      const remainingDrafts: DraftMap = {};
      for (const key of failedFields) {
        const draft = drafts[key];
        if (draft) {
          remainingDrafts[key] = draft;
        }
      }

      if (savedInThisAttempt.length > 0) {
        hasPartialSavedRef.current = true;
        setRecentlySaved((previous) => Array.from(new Set([...previous, ...savedInThisAttempt])));
        onPartialSaved?.();
      }

      if (failureError instanceof DataGenerationError) {
        setDrafts(remainingDrafts);
        setGenerationBlocked(true);
        setFeedback({
          kind: savedInThisAttempt.length > 0 ? 'partial' : 'error',
          savedFields: savedInThisAttempt.length > 0 ? savedInThisAttempt : undefined,
          failedFields,
          message:
            savedInThisAttempt.length > 0
              ? `已保存：${formatFieldNames(savedInThisAttempt)}（已持久化，不会回滚）。未保存：${formatFieldNames(failedFields)}（数据已恢复，请关闭弹窗并重新打开以核对最新计划）。`
              : GENERATION_BLOCKED_MSG,
        });
        return;
      }

      const isStudyDateChanged =
        (failureError instanceof DailyRecallPlanError || failureError instanceof SpellingError) &&
        failureError.code === 'study-date-changed';

      const refreshed = await refresh({ allowDuringSave: true });
      if (!aliveRef.current) return;

      if (isStudyDateChanged) {
        const nextDay = refreshed?.studyDate;
        const confirmedDrafts: DraftMap = {};
        for (const key of failedFields) {
          const draft = remainingDrafts[key];
          if (draft) {
            confirmedDrafts[key] = {
              day: nextDay ?? draft.day,
              text: draft.text,
            };
          }
        }
        setDrafts(confirmedDrafts);
        setDayChangeBanner(
          nextDay
            ? `已进入新的学习日（${nextDay}），已刷新今日实际计划。请核对后再次点击「保存计划」沿用未保存草稿，或点击「放弃草稿」。`
            : '已进入新的学习日，请重新读取后确认是否沿用未保存草稿。',
        );
        if (savedInThisAttempt.length > 0) {
          setFeedback({
            kind: 'partial',
            savedFields: savedInThisAttempt,
            failedFields,
            message: `已在 ${expectedStudyDate} 保存：${formatFieldNames(savedInThisAttempt)}（已生效，不会回滚）。跨学习日后尚未保存：${formatFieldNames(failedFields)}。`,
          });
        }
        return;
      }

      setDrafts(remainingDrafts);
      const reason = describeError(failureError);
      if (savedInThisAttempt.length > 0) {
        setFeedback({
          kind: 'partial',
          savedFields: savedInThisAttempt,
          failedFields,
          message: `已保存：${formatFieldNames(savedInThisAttempt)}（已生效，不会回滚）。未保存：${formatFieldNames(failedFields)}（${reason}）。可重试仅保存未成功项目。`,
        });
      } else {
        setFeedback({
          kind: 'error',
          failedFields,
          message: `保存失败（未保存：${formatFieldNames(failedFields)}）：${reason}`,
        });
      }
    } finally {
      savingRef.current = false;
      if (aliveRef.current) setBusy(false);
    }
  });

  const studyDateLabel = snapshot?.studyDate ?? recall?.studyDate ?? null;
  const hasDrafts = Object.keys(drafts).length > 0;
  const submitDisabled = !snapshot || Boolean(readError) || generationBlocked || busy;

  return (
    <Sheet
      open
      title="每日计划"
      busy={busy}
      initialFocus={inputRefs[initial]}
      onClose={handleClose}
    >
      <form
        className={styles.editor}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <p className={styles.meta}>
          {studyDateLabel ? `当前学习日：${studyDateLabel} · 各词本共用` : '正在读取今日计划 · 各词本共用'}
        </p>

        {readError && (
          <div className={styles.alertBox} role="alert">
            <span>{readError}</span>
            <Button variant="plain" compact disabled={busy} onClick={() => void refresh()}>
              重新读取
            </Button>
          </div>
        )}

        {staleDayOrigin && snapshot && (
          <div className={styles.alertBox} role="alert">
            <span>
              编辑时的学习日为 {staleDayOrigin}，现已进入新的学习日（{snapshot.studyDate}
              ），上方与下方均已刷新新学习日实际计划。请确认是否沿用未保存草稿。
            </span>
          </div>
        )}

        {dayChangeBanner && (
          <div className={styles.alertBox} role="alert">
            <span>{dayChangeBanner}</span>
          </div>
        )}

        {feedback && (
          <div
            className={
              feedback.kind === 'info'
                ? styles.infoBox
                : feedback.kind === 'partial'
                  ? styles.partialBox
                  : styles.alertBox
            }
            role={feedback.kind === 'info' ? 'status' : 'alert'}
          >
            <span>{feedback.message}</span>
          </div>
        )}

        <div className={styles.fieldList}>
          {FIELD_ORDER.map((key) => {
            const meta = FIELD_META[key];
            const completed = getFieldCompleted(key);
            const persistedTarget = getFieldPersistedTarget(key);
            const isSaved = recentlySaved.includes(key);
            const isPendingDraft =
              drafts[key] !== undefined &&
              snapshot !== null &&
              parseTarget(drafts[key]!.text) !== snapshot.targets[key];
            return (
              <div
                key={key}
                className={[
                  styles.fieldCard,
                  key === initial ? styles.fieldFocused : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                <div className={styles.fieldHeader}>
                  <span className={styles.fieldStats}>
                    已完成 {completed ?? '…'} · {meta.targetLabel} {persistedTarget ?? '…'}
                  </span>
                  {isSaved && <span className={styles.savedTag}>已保存</span>}
                  {!isSaved && isPendingDraft && <span className={styles.draftTag}>待保存</span>}
                </div>
                <TextField
                  inputRef={inputRefs[key]}
                  label={meta.label}
                  inputMode="numeric"
                  type="number"
                  min={0}
                  step={1}
                  value={getFieldValue(key)}
                  hint={meta.hint}
                  error={fieldErrors[key]}
                  disabled={busy || !snapshot || generationBlocked}
                  onChange={(event) => handleFieldChange(key, event.target.value)}
                />
              </div>
            );
          })}
        </div>

        <p className={styles.footnote}>
          仅提交实际修改的项目；背诵计划与拼写目标分别保存，互不影响既有学习记录。
        </p>

        <div className={styles.actions}>
          {hasDrafts && !generationBlocked && (
            <Button variant="secondary" type="button" disabled={busy} onClick={handleDiscardDrafts}>
              放弃草稿
            </Button>
          )}
          <Button type="submit" fullWidth busy={busy} disabled={submitDisabled}>
            {feedback?.kind === 'partial' ? '重试未保存项' : '保存计划'}
          </Button>
        </div>
      </form>
    </Sheet>
  );
}
