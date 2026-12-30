import { useCallback, useEffect, useRef, useState } from 'react';
import { useDataGeneration } from '../hooks/useDataGeneration';
import { useStudyRefresh } from '../hooks/useStudyRefresh';
import { trackAppWrite } from '../lib/app-writes';
import { DataGenerationError, type DataGeneration } from '../services/data-generation';
import {
  DefaultDailyPlanError,
  getDefaultDailyPlan,
  saveDefaultDailyPlan,
  systemDefaultDailyTargets,
  type DefaultDailyPlanSnapshot,
} from '../services/default-daily-plan';
import type { DailyTargets, StudyDate } from '../types';
import { Button } from './Button';
import { describeError } from './format';
import { Sheet } from './Sheet';
import { TextField } from './TextField';
import styles from './DefaultDailyPlanEditor.module.css';

const FIELD_ORDER = ['newWordTarget', 'reviewTarget', 'spellingTarget'] as const;
type TargetField = (typeof FIELD_ORDER)[number];

const FIELD_META: Record<TargetField, { label: string; hint: string }> = {
  newWordTarget: {
    label: '每日新词目标',
    hint: '新学习日默认的新词数量（系统默认 20）。',
  },
  reviewTarget: {
    label: '每日复习上限',
    hint: '新学习日默认的每日复习上限，并非实际到期数（系统默认 100）。',
  },
  spellingTarget: {
    label: '每日拼写目标',
    hint: '新学习日默认的每日拼写目标，设为 0 表示未设每日目标（系统默认 0）。',
  },
};

type DraftState = Partial<Record<TargetField, { day: StudyDate; text: string }>>;

type FeedbackState = {
  kind: 'info' | 'error';
  message: string;
};

type CommittedDefaultPlan = {
  mode: 'save' | 'reset';
  studyDate: StudyDate;
  generation: DataGeneration;
  defaultTargets: DailyTargets | null;
  effectiveDefaultTargets: DailyTargets;
  applyToToday: boolean;
  appliedTodayTargets: DailyTargets;
  changedDefault: boolean;
  changedToday: boolean;
  preservedTodayOverride: boolean;
};

type RefreshOutcome =
  | { status: 'ok'; snapshot: DefaultDailyPlanSnapshot }
  | { status: 'generation-changed' }
  | { status: 'generation-unavailable'; message: string }
  | { status: 'error'; message: string }
  | { status: 'stale' };

type ParseTargetResult =
  | { ok: true; value: number }
  | { ok: false; error: string };

function parseTargetInput(raw: string): ParseTargetResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: '请输入大于或等于 0 的整数' };
  }
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, error: '请输入大于或等于 0 的整数' };
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 0) {
    return { ok: false, error: '数值超出允许范围，请输入更小的非负整数' };
  }
  return { ok: true, value };
}

function sameTargets(a: DailyTargets, b: DailyTargets): boolean {
  return (
    a.newWordTarget === b.newWordTarget &&
    a.reviewTarget === b.reviewTarget &&
    a.spellingTarget === b.spellingTarget
  );
}

function sameNullableTargets(a: DailyTargets | null, b: DailyTargets | null): boolean {
  if (a === null || b === null) return a === b;
  return sameTargets(a, b);
}

function evaluatePostCommitFeedback(
  commit: CommittedDefaultPlan,
  latest: DefaultDailyPlanSnapshot,
  context: 'initial' | 'recheck' | 'foreground',
): FeedbackState {
  const defaultMatches = sameNullableTargets(latest.defaultTargets, commit.defaultTargets);
  const sameDay = latest.studyDate === commit.studyDate;
  const todayMatches = sameDay && sameTargets(latest.todayTargets, commit.appliedTodayTargets);

  // Case 8: No persisted business write actually occurred.
  if (!commit.changedDefault && !commit.changedToday) {
    if (!defaultMatches) {
      return {
        kind: 'error',
        message: '此前未产生新的写入，但每日默认计划随后发生变化，当前显示最新设置。',
      };
    }
    if (!sameDay) {
      return {
        kind: 'info',
        message: `当前默认计划在 ${commit.studyDate} 没有变化，核对时已进入新的学习日（${latest.studyDate}），当前显示最新设置。`,
      };
    }
    return {
      kind: 'info',
      message:
        commit.mode === 'reset'
          ? '当前已是系统默认值（20 / 100 / 0），未产生新的写入。'
          : '当前默认计划没有变化，未产生新的写入。',
    };
  }

  // Case 5: Study day rolled over during post-commit verification.
  if (!sameDay) {
    if (!defaultMatches) {
      return {
        kind: 'error',
        message: `此前在 ${commit.studyDate} 的修改已提交，核对时已进入新的学习日（${latest.studyDate}）且每日默认计划随后发生变化，当前显示最新设置。`,
      };
    }
    const actionLabel =
      commit.mode === 'reset'
        ? commit.applyToToday
          ? '恢复系统默认值（20 / 100 / 0）并应用到当日'
          : '恢复系统默认值（20 / 100 / 0）'
        : commit.applyToToday
          ? '保存每日默认计划并应用到当日'
          : '保存每日默认计划';
    return {
      kind: 'info',
      message: `已在 ${commit.studyDate} ${actionLabel}；核对时已进入新的学习日（${latest.studyDate}），当前显示新学习日的最新计划。`,
    };
  }

  // Case 2: Another page modified defaultDailyTargets after our commit (including null vs explicit 20/100/0).
  if (!defaultMatches) {
    return {
      kind: 'error',
      message: '此前修改已提交，但每日默认计划随后发生变化，当前显示最新设置。',
    };
  }

  // Case 3: Committed with applyToToday=true, default still matches, but today's plan changed externally.
  if (commit.applyToToday && !todayMatches) {
    return {
      kind: 'error',
      message:
        commit.mode === 'reset'
          ? '系统默认值（20 / 100 / 0）已恢复，今日计划随后发生变化，当前显示最新设置。'
          : '默认计划已保存，今日计划随后发生变化，当前显示最新设置。',
    };
  }

  // Case 4: Committed without applyToToday, default still matches, and another page modified today's plan.
  if (!commit.applyToToday && !todayMatches) {
    return {
      kind: 'info',
      message:
        commit.mode === 'reset'
          ? '已恢复系统默认值（20 / 100 / 0）；今日计划另有更新，当前显示最新设置。'
          : '已保存每日默认计划；今日计划另有更新，当前显示最新设置。',
    };
  }

  // Case 1: Committed default (and today's plan) still match latest snapshot.
  if (context === 'recheck') {
    if (commit.mode === 'reset') {
      return {
        kind: 'info',
        message: commit.applyToToday
          ? '已重新核对最新状态，系统默认值（20 / 100 / 0）已生效并同步应用到今天（未重复写入）。'
          : '已重新核对最新状态，系统默认值（20 / 100 / 0）已生效，今日计划保持不变（未重复写入）。',
      };
    }
    return {
      kind: 'info',
      message: commit.applyToToday
        ? '已重新核对最新状态，每日默认计划已生效并同步应用到今天（未重复写入）。'
        : '已重新核对最新状态，每日默认计划已生效，今日计划保持不变（未重复写入）。',
    };
  }

  if (commit.mode === 'reset') {
    return {
      kind: 'info',
      message: commit.applyToToday
        ? '已恢复系统默认值（20 / 100 / 0），并同步应用到今天。'
        : '已恢复系统默认值（20 / 100 / 0），今日计划保持不变。',
    };
  }
  return {
    kind: 'info',
    message: commit.applyToToday
      ? '已保存每日默认计划，并同步应用到今天。'
      : '已保存每日默认计划，今日计划保持不变。',
  };
}

function formatTargetsTriplet(targets: DailyTargets): string {
  return `${targets.newWordTarget} / ${targets.reviewTarget} / ${targets.spellingTarget}`;
}

const GENERATION_BLOCKED_MSG =
  '数据已恢复，旧操作未执行。当前弹窗中的默认计划已过期，请关闭弹窗并重新打开以核对最新计划。';

const GENERATION_BLOCKED_AFTER_COMMIT_MSG =
  '数据已恢复，旧操作未执行或已失效。先前提交的修改可能已被恢复覆盖，请关闭弹窗并重新打开以核对最新计划。';

export function DefaultDailyPlanEditor({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: () => void;
}) {
  const generation = useDataGeneration();
  const capturedGenerationRef = useRef<DataGeneration>(generation);

  const [snapshot, setSnapshot] = useState<DefaultDailyPlanSnapshot | null>(null);
  const [drafts, setDrafts] = useState<DraftState>({});
  // Always unchecked every time the editor opens; never persist across opens.
  const [applyToToday, setApplyToToday] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<TargetField, string>>>({});
  const [feedback, setFeedback] = useState<FeedbackState | null>(null);
  const [rolloverNotice, setRolloverNotice] = useState<{ targetDay: StudyDate; message: string } | null>(null);
  const [readError, setReadError] = useState('');
  const [generationBlocked, setGenerationBlocked] = useState(false);
  const [pendingPostCommitVerify, setPendingPostCommitVerify] = useState(false);
  const [busy, setBusy] = useState(false);

  const savingRef = useRef(false);
  const aliveRef = useRef(true);
  const sequenceRef = useRef(0);
  const generationBlockedRef = useRef(false);
  const hasCommittedRef = useRef(false);
  const lastCommittedRef = useRef<CommittedDefaultPlan | null>(null);
  const pendingPostCommitVerifyRef = useRef(false);
  const openedStudyDateRef = useRef<StudyDate | null>(null);
  const focusedInitialRef = useRef(false);
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;

  const newWordInputRef = useRef<HTMLInputElement>(null);
  const reviewInputRef = useRef<HTMLInputElement>(null);
  const spellingInputRef = useRef<HTMLInputElement>(null);
  const inputRefs: Record<TargetField, React.RefObject<HTMLInputElement | null>> = {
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

  const enterGenerationBlocked = useCallback((hadPriorCommit: boolean) => {
    generationBlockedRef.current = true;
    pendingPostCommitVerifyRef.current = false;
    lastCommittedRef.current = null;
    if (!aliveRef.current) return;
    setGenerationBlocked(true);
    setPendingPostCommitVerify(false);
    setSnapshot(null);
    setReadError('');
    setRolloverNotice(null);
    setFeedback({
      kind: 'error',
      message: hadPriorCommit ? GENERATION_BLOCKED_AFTER_COMMIT_MSG : GENERATION_BLOCKED_MSG,
    });
  }, []);

  useEffect(() => {
    if (generation !== capturedGenerationRef.current) {
      enterGenerationBlocked(hasCommittedRef.current);
    }
  }, [generation, enterGenerationBlocked]);

  const refresh = useCallback(
    async (options?: { allowDuringSave?: boolean; skipCommittedFeedback?: boolean }): Promise<RefreshOutcome> => {
      if (savingRef.current && !options?.allowDuringSave) return { status: 'stale' };
      const expectedGeneration = capturedGenerationRef.current;
      if (generation !== expectedGeneration || generationBlockedRef.current) {
        enterGenerationBlocked(hasCommittedRef.current);
        return { status: 'generation-changed' };
      }

      const id = ++sequenceRef.current;
      try {
        const nextSnap = await getDefaultDailyPlan();
        if (!aliveRef.current || id !== sequenceRef.current) return { status: 'stale' };
        if (generationBlockedRef.current || nextSnap.generation !== expectedGeneration) {
          enterGenerationBlocked(hasCommittedRef.current);
          return { status: 'generation-changed' };
        }

        const prevOpenedDay = openedStudyDateRef.current;
        const isPostCommitPhase = Boolean(options?.skipCommittedFeedback || pendingPostCommitVerifyRef.current);
        if (prevOpenedDay === null) {
          openedStudyDateRef.current = nextSnap.studyDate;
        } else if (prevOpenedDay !== nextSnap.studyDate && !isPostCommitPhase) {
          setRolloverNotice({
            targetDay: nextSnap.studyDate,
            message: `已进入新的学习日（${nextSnap.studyDate}），已刷新当前默认与今日计划。请核对影响范围后再确认保存。`,
          });
        }

        setSnapshot(nextSnap);
        setReadError('');

        if (!options?.skipCommittedFeedback) {
          const lastCommit = lastCommittedRef.current;
          if (pendingPostCommitVerifyRef.current) {
            pendingPostCommitVerifyRef.current = false;
            setPendingPostCommitVerify(false);
            setApplyToToday(false);
            setRolloverNotice(null);
            openedStudyDateRef.current = nextSnap.studyDate;
            onSavedRef.current();
            if (lastCommit) {
              setFeedback(evaluatePostCommitFeedback(lastCommit, nextSnap, 'recheck'));
            } else {
              setFeedback({
                kind: 'info',
                message: '已重新核对最新状态（未重复写入）。',
              });
            }
          } else if (lastCommit) {
            const diverged =
              nextSnap.studyDate !== lastCommit.studyDate ||
              !sameNullableTargets(nextSnap.defaultTargets, lastCommit.defaultTargets) ||
              !sameTargets(nextSnap.todayTargets, lastCommit.appliedTodayTargets);
            if (diverged) {
              setFeedback(evaluatePostCommitFeedback(lastCommit, nextSnap, 'foreground'));
            }
          }
        }
        return { status: 'ok', snapshot: nextSnap };
      } catch (error) {
        if (!aliveRef.current || id !== sequenceRef.current) return { status: 'stale' };
        if (
          (error instanceof DataGenerationError && error.code === 'generation-changed') ||
          generationBlockedRef.current
        ) {
          enterGenerationBlocked(hasCommittedRef.current);
          return { status: 'generation-changed' };
        }
        const message = describeError(error);
        setReadError(message);
        if (error instanceof DataGenerationError && error.code === 'generation-unavailable') {
          return { status: 'generation-unavailable', message };
        }
        return { status: 'error', message };
      }
    },
    [generation, enterGenerationBlocked],
  );

  useStudyRefresh(refresh);

  useEffect(() => {
    if (!snapshot || focusedInitialRef.current) return;
    const input = newWordInputRef.current;
    if (!input) return;
    focusedInitialRef.current = true;
    const active = document.activeElement;
    if (!active || active === document.body || active.getAttribute('role') === 'dialog') {
      input.focus();
    }
  }, [snapshot]);

  const staleDayDrafts = snapshot
    ? FIELD_ORDER.filter((key) => {
        const draft = drafts[key];
        return draft !== undefined && draft.day !== snapshot.studyDate;
      })
    : [];
  const needsRolloverConfirm =
    snapshot !== null &&
    (staleDayDrafts.length > 0 ||
      (openedStudyDateRef.current !== null && openedStudyDateRef.current !== snapshot.studyDate));

  const getFieldValue = (key: TargetField): string => {
    const draft = drafts[key];
    if (draft !== undefined) return draft.text;
    if (snapshot) return String(snapshot.effectiveDefaultTargets[key]);
    return '';
  };

  const handleFieldChange = (key: TargetField, nextText: string) => {
    if (!snapshot || generationBlocked || busy || pendingPostCommitVerify) return;
    lastCommittedRef.current = null;
    setDrafts((previous) => {
      const existing = previous[key];
      const draftDay = existing?.day ?? snapshot.studyDate;
      return {
        ...previous,
        [key]: { day: draftDay, text: nextText },
      };
    });
    setFieldErrors((previous) => {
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
    lastCommittedRef.current = null;
    setDrafts({});
    setFieldErrors({});
    setRolloverNotice(null);
    setFeedback(null);
    if (snapshot) {
      openedStudyDateRef.current = snapshot.studyDate;
    }
  };

  const handleClose = () => {
    if (savingRef.current) return;
    onClose();
  };

  const executeCommit = trackAppWrite(async (mode: 'save' | 'reset') => {
    if (
      !snapshot ||
      savingRef.current ||
      Boolean(readError) ||
      generationBlocked ||
      generationBlockedRef.current ||
      pendingPostCommitVerifyRef.current
    ) {
      return;
    }
    const expectedGeneration = capturedGenerationRef.current;
    if (generation !== expectedGeneration) {
      enterGenerationBlocked(hasCommittedRef.current);
      return;
    }

    let nextDefaultTargets: DailyTargets | null = null;

    if (mode === 'save') {
      const nextErrors: Partial<Record<TargetField, string>> = {};
      const parsed: Record<TargetField, number> = {
        newWordTarget: snapshot.effectiveDefaultTargets.newWordTarget,
        reviewTarget: snapshot.effectiveDefaultTargets.reviewTarget,
        spellingTarget: snapshot.effectiveDefaultTargets.spellingTarget,
      };
      for (const key of FIELD_ORDER) {
        const res = parseTargetInput(getFieldValue(key));
        if (!res.ok) {
          nextErrors[key] = res.error;
        } else {
          parsed[key] = res.value;
        }
      }
      if (Object.keys(nextErrors).length > 0) {
        setFieldErrors(nextErrors);
        setFeedback({ kind: 'error', message: '请先修正标红的输入项后再保存。' });
        return;
      }
      nextDefaultTargets = parsed;
    }

    // Require explicit re-confirmation after a study-day rollover before writing.
    if (needsRolloverConfirm) {
      const updatedDrafts: DraftState = {};
      for (const key of FIELD_ORDER) {
        const draft = drafts[key];
        if (draft) {
          updatedDrafts[key] = { day: snapshot.studyDate, text: draft.text };
        }
      }
      setDrafts(updatedDrafts);
      openedStudyDateRef.current = snapshot.studyDate;
      setRolloverNotice({
        targetDay: snapshot.studyDate,
        message: `已进入新的学习日（${snapshot.studyDate}），请核对默认计划与今日计划的影响范围后再点击「${mode === 'reset' ? '恢复系统默认值' : '保存默认计划'}」。`,
      });
      setFeedback(null);
      return;
    }

    // Check for genuine no-op before entering write transaction.
    if (mode === 'save' && nextDefaultTargets !== null) {
      const defaultUnchanged =
        snapshot.defaultTargets !== null &&
        sameTargets(snapshot.defaultTargets, nextDefaultTargets);
      const todayUnchanged =
        !applyToToday || sameTargets(snapshot.todayTargets, nextDefaultTargets);
      if (defaultUnchanged && todayUnchanged) {
        setDrafts({});
        setFieldErrors({});
        setRolloverNotice(null);
        setFeedback({ kind: 'info', message: '当前默认计划没有变化，无需保存。' });
        return;
      }
    } else if (mode === 'reset') {
      const defaultAlreadySystem = snapshot.defaultTargets === null;
      const todayAlreadySystem =
        !applyToToday || sameTargets(snapshot.todayTargets, systemDefaultDailyTargets);
      if (defaultAlreadySystem && todayAlreadySystem) {
        setDrafts({});
        setFieldErrors({});
        setRolloverNotice(null);
        setFeedback({
          kind: 'info',
          message: '当前已是系统默认值（20 / 100 / 0），无需修改。',
        });
        return;
      }
    }

    savingRef.current = true;
    setBusy(true);
    setFieldErrors({});
    setFeedback(null);
    setRolloverNotice(null);

    try {
      const savedResult = await saveDefaultDailyPlan(
        {
          defaultTargets: nextDefaultTargets,
          applyToToday,
          expectedStudyDate: snapshot.studyDate,
          expectedDefaultTargets: snapshot.defaultTargets,
          expectedTodayTargets: snapshot.todayTargets,
        },
        expectedGeneration,
      );

      if (!aliveRef.current) return;
      const committed: CommittedDefaultPlan = {
        mode,
        studyDate: savedResult.studyDate,
        generation: savedResult.generation,
        defaultTargets: savedResult.defaultTargets ? { ...savedResult.defaultTargets } : null,
        effectiveDefaultTargets: { ...savedResult.effectiveDefaultTargets },
        applyToToday,
        appliedTodayTargets: { ...savedResult.todayTargets },
        changedDefault: savedResult.changedDefault,
        changedToday: savedResult.changedToday,
        preservedTodayOverride: savedResult.preservedTodayOverride,
      };
      lastCommittedRef.current = committed;
      hasCommittedRef.current = true;

      // Post-commit read-only verification (detects silent restore, peer overwrites, rollover, or read errors).
      const verified = await refresh({ allowDuringSave: true, skipCommittedFeedback: true });
      if (!aliveRef.current) return;

      if (verified.status === 'generation-changed') {
        return;
      }

      if (verified.status !== 'ok') {
        pendingPostCommitVerifyRef.current = true;
        setPendingPostCommitVerify(true);
        setDrafts({});
        setFeedback({
          kind: 'error',
          message:
            '设置已经提交，但暂时无法核对最新状态。请点击「重新核对」确认最新计划（仅只读核对，不会重复写入默认计划）。',
        });
        return;
      }

      setDrafts({});
      setFieldErrors({});
      setRolloverNotice(null);
      setApplyToToday(false);
      openedStudyDateRef.current = verified.snapshot.studyDate;
      onSavedRef.current();

      setFeedback(evaluatePostCommitFeedback(committed, verified.snapshot, 'initial'));
    } catch (error) {
      if (!aliveRef.current) return;
      if (error instanceof DataGenerationError) {
        if (error.code === 'generation-changed') {
          enterGenerationBlocked(hasCommittedRef.current);
          return;
        }
        // generation-unavailable: never misreport as restored!
        setFeedback({
          kind: 'error',
          message: '无法确认本地数据代次，未执行保存。请点击「重新核对」或稍后重试。',
        });
        setReadError(error.message);
        return;
      }

      if (error instanceof DefaultDailyPlanError) {
        if (
          error.code === 'study-date-changed' ||
          error.code === 'default-targets-changed' ||
          error.code === 'today-plan-changed'
        ) {
          const refreshed = await refresh({ allowDuringSave: true });
          if (!aliveRef.current) return;
          if (refreshed.status === 'generation-changed') return;
          if (error.code === 'study-date-changed') {
            const nextDay = refreshed.status === 'ok' ? refreshed.snapshot.studyDate : null;
            if (nextDay) {
              openedStudyDateRef.current = nextDay;
              setDrafts((prev) => {
                const copy: DraftState = {};
                for (const key of FIELD_ORDER) {
                  const d = prev[key];
                  if (d) copy[key] = { day: nextDay, text: d.text };
                }
                return copy;
              });
              setRolloverNotice({
                targetDay: nextDay,
                message: `已进入新的学习日（${nextDay}），已刷新当前默认与今日计划。请核对影响范围后再重新确认保存。`,
              });
            } else {
              setFeedback({
                kind: 'error',
                message: '已进入新的学习日，未能立即刷新最新计划。请点击「重新核对」后再确认。',
              });
            }
            return;
          }
          if (error.code === 'default-targets-changed') {
            setFeedback({
              kind: 'error',
              message:
                '其他页面已修改每日默认计划，未覆盖最新设置。已刷新持久化默认值，请核对后再重新确认。',
            });
            return;
          }
          if (error.code === 'today-plan-changed') {
            setFeedback({
              kind: 'error',
              message:
                '其他页面已修改今日计划，未在确认前覆盖今天的目标。已刷新最新今日计划，请核对后再重新确认。',
            });
            return;
          }
        }
      }

      setFeedback({
        kind: 'error',
        message: `保存失败：${describeError(error)}`,
      });
    } finally {
      savingRef.current = false;
      if (aliveRef.current) setBusy(false);
    }
  });

  const hasDrafts = Object.keys(drafts).length > 0;
  const controlsDisabled =
    !snapshot || Boolean(readError) || generationBlocked || pendingPostCommitVerify || busy;

  return (
    <Sheet
      open
      title="每日默认计划"
      busy={busy}
      initialFocus={newWordInputRef}
      onClose={handleClose}
    >
      <form
        className={styles.editor}
        noValidate
        onKeyDown={(event) => {
          if (event.key === 'Enter' && event.nativeEvent.isComposing) {
            event.preventDefault();
          }
        }}
        onSubmit={(event) => {
          event.preventDefault();
          void executeCommit('save');
        }}
      >
        <p className={styles.intro}>
          新的学习日将自动使用这些目标。已单独保存的当日计划优先。
        </p>

        {!generationBlocked && snapshot && (
          <div className={styles.summaryCard}>
            <div className={styles.summaryRow}>
              <span className={styles.summaryLabel}>当前学习日</span>
              <span className={styles.summaryValue}>{snapshot.studyDate} · 各词本共用</span>
            </div>
            <div className={styles.summaryRow}>
              <span className={styles.summaryLabel}>当前默认设置</span>
              <span className={styles.summaryValue}>
                {snapshot.defaultTargets === null
                  ? `系统默认值（${formatTargetsTriplet(systemDefaultDailyTargets)}）`
                  : `自定义（${formatTargetsTriplet(snapshot.defaultTargets)}）`}
              </span>
            </div>
            <div className={styles.summaryRow}>
              <span className={styles.summaryLabel}>今日有效计划</span>
              <span className={styles.summaryValue}>
                {formatTargetsTriplet(snapshot.todayTargets)}
                {snapshot.hasTodayOverride ? '（已单独保存）' : '（沿用默认）'}
              </span>
            </div>
          </div>
        )}

        {readError && !generationBlocked && (
          <div className={styles.alertBox} role="alert">
            <span>{readError}</span>
            <Button variant="plain" compact disabled={busy} onClick={() => void refresh()}>
              重新核对
            </Button>
          </div>
        )}

        {!generationBlocked && rolloverNotice && (
          <div className={styles.alertBox} role="alert">
            <span>{rolloverNotice.message}</span>
          </div>
        )}

        {feedback && (
          <div
            className={feedback.kind === 'info' ? styles.infoBox : styles.alertBox}
            role={feedback.kind === 'info' ? 'status' : 'alert'}
          >
            <span>{feedback.message}</span>
            {pendingPostCommitVerify && !readError && (
              <Button variant="plain" compact disabled={busy} onClick={() => void refresh()}>
                重新核对
              </Button>
            )}
          </div>
        )}

        <div className={styles.fieldList}>
          {FIELD_ORDER.map((key) => {
            const meta = FIELD_META[key];
            return (
              <div key={key} className={styles.fieldCard}>
                <TextField
                  inputRef={inputRefs[key]}
                  label={meta.label}
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  value={getFieldValue(key)}
                  hint={meta.hint}
                  error={fieldErrors[key]}
                  disabled={controlsDisabled}
                  onChange={(event) => handleFieldChange(key, event.target.value)}
                />
              </div>
            );
          })}
        </div>

        <div className={styles.checkboxCard}>
          <label className={styles.checkboxLabel}>
            <input
              type="checkbox"
              className={styles.checkboxInput}
              checked={applyToToday}
              disabled={controlsDisabled}
              onChange={(event) => setApplyToToday(event.target.checked)}
            />
            <span>同时应用到今天</span>
          </label>
          <p className={styles.checkboxHint}>
            {applyToToday
              ? '已勾选：保存或恢复默认时，将在同一事务中同步更新今天的计划目标，已完成量与历史记录均保留。'
              : '默认不勾选：仅影响新的学习日，今天原有的有效计划保持不变。'}
          </p>
        </div>

        <div className={styles.resetBox}>
          <div className={styles.resetCopy}>
            <span className={styles.resetTitle}>系统默认值</span>
            <span className={styles.resetMeta}>
              新词 20 / 复习上限 100 / 拼写 0（20 / 100 / 0）
            </span>
          </div>
          <Button
            variant="secondary"
            compact
            type="button"
            disabled={controlsDisabled}
            onClick={() => void executeCommit('reset')}
          >
            恢复系统默认值
          </Button>
        </div>

        <div className={styles.actions}>
          {hasDrafts && !generationBlocked && (
            <Button variant="secondary" type="button" disabled={busy} onClick={handleDiscardDrafts}>
              放弃修改
            </Button>
          )}
          <Button type="submit" fullWidth busy={busy} disabled={controlsDisabled}>
            保存默认计划
          </Button>
        </div>
      </form>
    </Sheet>
  );
}
