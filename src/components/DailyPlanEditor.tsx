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
  /** True when updated from a committed transaction after a post-write refresh failed. */
  unverified?: boolean;
};

type FieldDraft = {
  day: StudyDate;
  text: string;
};

type DraftMap = Partial<Record<PlanField, FieldDraft>>;

type SaveFeedback = { kind: 'info'; verified: CommittedPlan } | {
  kind: 'info' | 'partial' | 'error';
  message: string;
  savedFields?: PlanField[];
  failedFields?: PlanField[];
};

type DayChangeNotice = {
  targetDay: StudyDate;
  message: string;
};

type SavedBadge = {
  studyDate: StudyDate;
  value: number;
};

type SavedBadgeMap = Partial<Record<PlanField, SavedBadge>>;

type CommittedPlan = {
  studyDate: StudyDate;
  values: Partial<Record<PlanField, number>>;
};

function verificationMessage(commit: CommittedPlan, latest: PlanSnapshot): string {
  if (commit.studyDate !== latest.studyDate) {
    return `${commit.studyDate} 的提交已完成。当前已进入新学习日（${latest.studyDate}），显示的是新学习日的计划（未重复提交）。`;
  }
  const submitted = FIELD_ORDER.filter(key => commit.values[key] !== undefined);
  const changed = submitted.filter(key => commit.values[key] !== latest.targets[key]);
  if (!changed.length) return '已重新核对最新计划，刚才提交的修改已生效（未重复提交）。';
  const scope = changed.length === submitted.length ? '全部' : '部分';
  return `此前提交已完成。${scope}提交项（${formatFieldNames(changed)}）已变更，当前显示最新计划（未重复提交）。`;
}

type RefreshResult =
  | { status: 'ok'; snapshot: PlanSnapshot }
  | { status: 'generation-changed' }
  | { status: 'error'; message: string }
  | { status: 'stale' };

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

const GENERATION_BLOCKED_AFTER_COMMIT_MSG =
  '数据已恢复，旧操作未执行或已失效。先前提交的修改可能已被恢复覆盖，请关闭弹窗并重新打开以核对最新计划。';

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
  const [dayChangeNotice, setDayChangeNotice] = useState<DayChangeNotice | null>(null);
  const [readError, setReadError] = useState('');
  const [generationBlocked, setGenerationBlocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [recentlySaved, setRecentlySaved] = useState<SavedBadgeMap>({});
  const [pendingPostCommitVerify, setPendingPostCommitVerify] = useState(false);

  const savingRef = useRef(false);
  const sequenceRef = useRef(0);
  const aliveRef = useRef(true);
  const hasPartialSavedRef = useRef(false);
  const generationBlockedRef = useRef(false);
  const pendingPostCommitVerifyRef = useRef<CommittedPlan | null>(null);
  const onPartialSavedRef = useRef(onPartialSaved);
  onPartialSavedRef.current = onPartialSaved;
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

  // Highest-priority terminal state once generation drift is detected.
  const enterGenerationBlocked = useCallback((hadPriorCommit: boolean) => {
    generationBlockedRef.current = true;
    pendingPostCommitVerifyRef.current = null;
    if (!aliveRef.current) return;
    setGenerationBlocked(true);
    setPendingPostCommitVerify(false);
    setSnapshot(null);
    setRecentlySaved({});
    setReadError('');
    setDayChangeNotice(null);
    setFeedback({
      kind: 'error',
      message: hadPriorCommit ? GENERATION_BLOCKED_AFTER_COMMIT_MSG : GENERATION_BLOCKED_MSG,
    });
  }, []);

  useEffect(() => {
    if (generation !== capturedGenerationRef.current) {
      enterGenerationBlocked(hasPartialSavedRef.current);
    }
  }, [generation, enterGenerationBlocked]);

  const refresh = useCallback(
    async (options?: { allowDuringSave?: boolean }): Promise<RefreshResult> => {
      if (savingRef.current && !options?.allowDuringSave) return { status: 'stale' };
      const expectedGeneration = capturedGenerationRef.current;
      if (generation !== expectedGeneration || generationBlockedRef.current) {
        enterGenerationBlocked(hasPartialSavedRef.current);
        return { status: 'generation-changed' };
      }

      const id = ++sequenceRef.current;
      try {
        const [nextRecall, nextSpelling] = await Promise.all([
          getDailyRecallPlan(),
          getDailySpellingPlan(),
        ]);
        if (nextSpelling.generation !== expectedGeneration) {
          throw new DataGenerationError('generation-changed');
        }
        const liveGeneration = await getDataGeneration();
        if (!aliveRef.current || id !== sequenceRef.current) return { status: 'stale' };
        if (
          generationBlockedRef.current ||
          liveGeneration !== expectedGeneration
        ) {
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
          unverified: false,
        };
        setSnapshot(nextSnapshot);
        setReadError('');
        setDayChangeNotice((previous) =>
          previous && previous.targetDay !== nextSnapshot.studyDate ? null : previous,
        );
        // Prune saved badges that no longer match the current study date or persisted target value (NEW-P2-1).
        setRecentlySaved((previous) => {
          let changed = false;
          const next: SavedBadgeMap = {};
          for (const key of FIELD_ORDER) {
            const badge = previous[key];
            if (!badge) continue;
            if (badge.studyDate === nextSnapshot.studyDate && badge.value === nextSnapshot.targets[key]) {
              next[key] = badge;
            } else {
              changed = true;
            }
          }
          return changed ? next : previous;
        });
        // If we were waiting to verify an already-committed save after a transient generation-read error (NEW-P3-1),
        // confirm the latest read-only snapshot without re-submitting any writes.
        const pending = pendingPostCommitVerifyRef.current;
        if (pending) {
          pendingPostCommitVerifyRef.current = null;
          setPendingPostCommitVerify(false);
          onPartialSavedRef.current?.();
          setFeedback({ kind: 'info', verified: pending });
        }
        return { status: 'ok', snapshot: nextSnapshot };
      } catch (error) {
        if (!aliveRef.current || id !== sequenceRef.current) return { status: 'stale' };
        if ((error instanceof DataGenerationError && error.code === 'generation-changed') || generationBlockedRef.current) {
          enterGenerationBlocked(hasPartialSavedRef.current);
          return { status: 'generation-changed' };
        }
        const message = describeError(error);
        setReadError(message);
        return { status: 'error', message };
      }
    },
    [generation, enterGenerationBlocked],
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

  // Clear outdated dayChangeNotice when a newer rollover produces staleDayOrigin.
  const activeDayChangeNotice =
    !staleDayOrigin && dayChangeNotice && snapshot && dayChangeNotice.targetDay === snapshot.studyDate
      ? dayChangeNotice
      : null;

  const getFieldValue = (key: PlanField): string => {
    const draft = drafts[key];
    if (draft !== undefined) return draft.text;
    if (snapshot) return String(snapshot.targets[key]);
    if (!generationBlocked && recall && key !== 'spellingTarget') return String(recall.targets[key]);
    return '';
  };

  const getFieldCompleted = (key: PlanField): number | null => {
    if (snapshot) return snapshot.completed[key];
    if (!generationBlocked && recall) {
      if (key === 'newWordTarget') return recall.completed.new;
      if (key === 'reviewTarget') return recall.completed.review;
    }
    return null;
  };

  const getFieldPersistedTarget = (key: PlanField): number | null => {
    if (snapshot) return snapshot.targets[key];
    if (!generationBlocked && recall && key !== 'spellingTarget') return recall.targets[key];
    return null;
  };

  const handleFieldChange = (key: PlanField, nextText: string) => {
    if (!snapshot || generationBlocked || busy) return;
    setDrafts((previous) => {
      const existing = previous[key];
      const draftDay = existing?.day ?? snapshot.studyDate;
      const parsed = parseTarget(nextText);
      // Same study date & reverted back to current persisted snapshot value:
      // exit dirty draft set so future refreshes follow external updates cleanly.
      // Cross-day drafts are NOT auto-cleared by equality to preserve explicit rollover confirmation.
      if (draftDay === snapshot.studyDate && parsed !== null && parsed === snapshot.targets[key]) {
        if (!existing) return previous;
        const next = { ...previous };
        delete next[key];
        return next;
      }
      return {
        ...previous,
        [key]: {
          day: draftDay,
          text: nextText,
        },
      };
    });
    setFieldErrors((previous) => {
      if (!previous[key]) return previous;
      const copy = { ...previous };
      delete copy[key];
      return copy;
    });
    setRecentlySaved((previous) => {
      if (!previous[key]) return previous;
      const copy = { ...previous };
      delete copy[key];
      return copy;
    });
    if (feedback?.kind === 'info') {
      setFeedback(null);
    }
  };

  const handleDiscardDrafts = () => {
    if (busy) return;
    setDrafts({});
    setFieldErrors({});
    setDayChangeNotice(null);
    setFeedback(null);
  };

  const handleClose = () => {
    if (savingRef.current) return;
    if (hasPartialSavedRef.current && !generationBlockedRef.current) {
      onPartialSaved?.();
    }
    onClose();
  };

  const save = trackAppWrite(async () => {
    if (!snapshot || savingRef.current || readError || generationBlocked || generationBlockedRef.current) return;
    const expectedGeneration = capturedGenerationRef.current;
    if (generation !== expectedGeneration) {
      enterGenerationBlocked(hasPartialSavedRef.current);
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
      setDayChangeNotice({
        targetDay: snapshot.studyDate,
        message: `已进入新的学习日（${snapshot.studyDate}），已刷新今日实际计划。请核对后再次点击「保存计划」沿用未保存草稿，或点击「放弃草稿」。`,
      });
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
      setDayChangeNotice(null);
      setFeedback({ kind: 'info', message: '当前目标没有变化，无需保存。' });
      return;
    }

    savingRef.current = true;
    setBusy(true);
    setFieldErrors({});
    setFeedback(null);
    setDayChangeNotice(null);

    const expectedStudyDate = snapshot.studyDate;
    const savedInThisAttempt: PlanField[] = [];
    const committedValues: CommittedPlan['values'] = {};
    let committedDay = expectedStudyDate;
    const failedFields: PlanField[] = [];
    let committedRecallResult: DailyRecallPlan | null = null;
    let failureError: unknown = null;

    try {
      // Deterministic order: 1) recall patch (if any), 2) spelling target (if any).
      if (recallFieldsToSave.length > 0) {
        try {
          committedRecallResult = await updateDailyRecallPlan(
            recallPatch,
            expectedStudyDate,
            expectedGeneration,
          );
          savedInThisAttempt.push(...recallFieldsToSave);
          committedDay = committedRecallResult.studyDate;
          for (const key of recallFieldsToSave) {
            committedValues[key] =
              key === 'newWordTarget'
                ? committedRecallResult.targets.newWordTarget
                : committedRecallResult.targets.reviewTarget;
          }
          hasPartialSavedRef.current = true;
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
          const result = await updateDailySpellingPlan(spellingToSave, expectedStudyDate, expectedGeneration);
          committedDay = result.studyDate;
          savedInThisAttempt.push('spellingTarget');
          committedValues.spellingTarget = result.spellingTarget;
          hasPartialSavedRef.current = true;
        } catch (error) {
          failureError = error;
          failedFields.push('spellingTarget');
        }
      }

      if (!aliveRef.current) return;

      if (failureError === null) {
        // Post-commit generation check in case a silent restore happened before UI feedback (NEW-P3-1).
        try {
          const liveGen = await getDataGeneration();
          if (!aliveRef.current) return;
          if (generationBlockedRef.current || liveGen !== expectedGeneration) {
            enterGenerationBlocked(true);
            return;
          }
        } catch (verifyError) {
          if (!aliveRef.current) return;
          if (generationBlockedRef.current || (verifyError instanceof DataGenerationError && verifyError.code === 'generation-changed')) {
            enterGenerationBlocked(true);
            return;
          }
          // Do NOT call onSaved() with unverified status; clear committed drafts to prevent re-submitting writes.
          pendingPostCommitVerifyRef.current = { studyDate: committedDay, values: committedValues };
          setPendingPostCommitVerify(true);
          setDrafts({});
          setRecentlySaved({});
          setReadError(describeError(verifyError));
          setFeedback({
            kind: 'error',
            message:
              '计划修改已提交，但核对最新数据代次失败，尚无法确认当前状态。请点击「重新读取」核对最新计划（仅只读核对，不会重复提交）。',
          });
          return;
        }
        setDrafts({});
        setRecentlySaved({});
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

      // Generation drift detected directly during write -> highest priority terminal state (P1-2A).
      if (failureError instanceof DataGenerationError || generationBlockedRef.current) {
        setDrafts(remainingDrafts);
        enterGenerationBlocked(savedInThisAttempt.length > 0 || hasPartialSavedRef.current);
        return;
      }

      if (savedInThisAttempt.length > 0) {
        onPartialSaved?.();
      }

      const isStudyDateChanged =
        (failureError instanceof DailyRecallPlanError || failureError instanceof SpellingError) &&
        failureError.code === 'study-date-changed';

      const refreshed = await refresh({ allowDuringSave: true });
      if (!aliveRef.current) return;

      // Generation drift detected during post-failure refresh -> highest priority (P1-2B).
      if (refreshed.status === 'generation-changed' || generationBlockedRef.current) {
        setDrafts(remainingDrafts);
        enterGenerationBlocked(savedInThisAttempt.length > 0 || hasPartialSavedRef.current);
        return;
      }

      if (isStudyDateChanged) {
        const nextDay = refreshed.status === 'ok' ? refreshed.snapshot.studyDate : null;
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
        // Never carry old-day saved badges onto a new study date snapshot.
        setRecentlySaved({});
        setDayChangeNotice(
          nextDay
            ? {
                targetDay: nextDay,
                message: `已进入新的学习日（${nextDay}），已刷新今日实际计划。请核对后再次点击「保存计划」沿用未保存草稿，或点击「放弃草稿」。`,
              }
            : null,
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
        if (refreshed.status === 'ok') {
          const nextSnap = refreshed.snapshot;
          const matchingSaved: SavedBadgeMap = {};
          const externallyUpdatedFields: PlanField[] = [];
          if (nextSnap.studyDate === expectedStudyDate) {
            for (const key of savedInThisAttempt) {
              const committedVal = committedValues[key];
              if (committedVal !== undefined && nextSnap.targets[key] === committedVal) {
                matchingSaved[key] = { studyDate: expectedStudyDate, value: committedVal };
              } else {
                externallyUpdatedFields.push(key);
              }
            }
          }
          setRecentlySaved((previous) => {
            const merged: SavedBadgeMap = {};
            for (const key of FIELD_ORDER) {
              const candidate = matchingSaved[key] ?? previous[key];
              if (
                candidate &&
                candidate.studyDate === nextSnap.studyDate &&
                candidate.value === nextSnap.targets[key]
              ) {
                merged[key] = candidate;
              }
            }
            return merged;
          });
          const extraNote =
            nextSnap.studyDate !== expectedStudyDate
              ? `当前已进入新学习日（${nextSnap.studyDate}），上方展示为新学习日实际目标。`
              : externallyUpdatedFields.length > 0
                ? `${formatFieldNames(externallyUpdatedFields)}随后已有外部更新，上方展示为最新实际目标。`
                : '';
          setFeedback({
            kind: 'partial',
            savedFields: savedInThisAttempt,
            failedFields,
            message: `已保存：${formatFieldNames(savedInThisAttempt)}（已生效，不会回滚）。${extraNote}未保存：${formatFieldNames(failedFields)}（${reason}）。可重试仅保存未成功项目。`,
          });
        } else {
          // P2-1: Recall committed, spelling failed, and post-write refresh also failed.
          // Apply the genuine committed recall transaction result for the same day/generation
          // and mark snapshot as unverified until refresh succeeds (never show stale old value with saved badge).
          if (
            committedRecallResult &&
            committedRecallResult.studyDate === expectedStudyDate &&
            snapshot.studyDate === expectedStudyDate &&
            snapshot.generation === expectedGeneration
          ) {
            const applied = committedRecallResult;
            setSnapshot((previous) =>
              previous &&
              previous.studyDate === expectedStudyDate &&
              previous.generation === expectedGeneration
                ? {
                    ...previous,
                    targets: {
                      ...previous.targets,
                      newWordTarget: applied.targets.newWordTarget,
                      reviewTarget: applied.targets.reviewTarget,
                    },
                    completed: {
                      ...previous.completed,
                      newWordTarget: applied.completed.new,
                      reviewTarget: applied.completed.review,
                    },
                    unverified: true,
                  }
                : previous,
            );
          }
          setRecentlySaved({});
          setFeedback({
            kind: 'partial',
            savedFields: savedInThisAttempt,
            failedFields,
            message: `已提交：${formatFieldNames(savedInThisAttempt)}（已生效，不会回滚）；未保存：${formatFieldNames(failedFields)}（${reason}）。重新读取最新计划失败，当前展示为最后一次确认值，请点击「重新读取」核实后再重试未保存项目。`,
          });
        }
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

  const studyDateLabel = generationBlocked ? null : (snapshot?.studyDate ?? recall?.studyDate ?? null);
  // Foreground refresh can replace the snapshot again while this dialog remains open.
  const feedbackText = feedback && 'verified' in feedback
    ? snapshot && !readError ? verificationMessage(feedback.verified, snapshot) : null
    : feedback?.message;
  const hasDrafts = Object.keys(drafts).length > 0;
  const submitDisabled = !snapshot || Boolean(readError) || generationBlocked || pendingPostCommitVerify || busy;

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
          {generationBlocked
            ? '当前弹窗计划已过期 · 请关闭后重新打开'
            : studyDateLabel
              ? `当前学习日：${studyDateLabel} · 各词本共用`
              : '正在读取今日计划 · 各词本共用'}
        </p>

        {readError && !generationBlocked && (
          <div className={styles.alertBox} role="alert">
            <span>{readError}</span>
            <Button variant="plain" compact disabled={busy} onClick={() => void refresh()}>
              重新读取
            </Button>
          </div>
        )}

        {!generationBlocked && staleDayOrigin && snapshot && (
          <div className={styles.alertBox} role="alert">
            <span>
              编辑时的学习日为 {staleDayOrigin}，现已进入新的学习日（{snapshot.studyDate}
              ），上方与下方均已刷新新学习日实际计划。请确认是否沿用未保存草稿。
            </span>
          </div>
        )}

        {!generationBlocked && activeDayChangeNotice && (
          <div className={styles.alertBox} role="alert">
            <span>{activeDayChangeNotice.message}</span>
          </div>
        )}

        {feedback && feedbackText && (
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
            <span>{feedbackText}</span>
          </div>
        )}

        <div className={styles.fieldList}>
          {FIELD_ORDER.map((key) => {
            const meta = FIELD_META[key];
            const completed = getFieldCompleted(key);
            const persistedTarget = getFieldPersistedTarget(key);
            const badge = recentlySaved[key];
            const isSaved =
              !generationBlocked &&
              !snapshot?.unverified &&
              snapshot !== null &&
              badge !== undefined &&
              badge.studyDate === snapshot.studyDate &&
              badge.value === snapshot.targets[key];
            const isPendingDraft =
              !generationBlocked &&
              drafts[key] !== undefined &&
              snapshot !== null &&
              (drafts[key]!.day !== snapshot.studyDate ||
                parseTarget(drafts[key]!.text) !== snapshot.targets[key]);
            const targetCaption = snapshot?.unverified ? '最后确认' : meta.targetLabel;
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
                    {generationBlocked
                      ? '待重新打开核对'
                      : `已完成 ${completed ?? '…'} · ${targetCaption} ${persistedTarget ?? '…'}`}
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
                  disabled={busy || !snapshot || generationBlocked || pendingPostCommitVerify}
                  onChange={(event) => handleFieldChange(key, event.target.value)}
                />
              </div>
            );
          })}
        </div>

        <p className={styles.footnote}>
          仅修改当前学习日目标，不会改变今后的每日默认计划；背诵计划与拼写目标分别保存，互不影响既有学习记录。
        </p>

        <div className={styles.actions}>
          {hasDrafts && !generationBlocked && (
            <Button variant="secondary" type="button" disabled={busy} onClick={handleDiscardDrafts}>
              放弃草稿
            </Button>
          )}
          <Button type="submit" fullWidth busy={busy} disabled={submitDisabled}>
            {!generationBlocked && feedback?.kind === 'partial' ? '重试未保存项' : '保存计划'}
          </Button>
        </div>
      </form>
    </Sheet>
  );
}
