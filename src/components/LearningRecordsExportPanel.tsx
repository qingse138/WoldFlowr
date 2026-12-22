import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDataGeneration } from '../hooks/useDataGeneration';
import { isStudyDate } from '../lib/study-day';
import { subscribeDataRestore } from '../services/backup';
import { DataGenerationError, getDataGeneration } from '../services/data-generation';
import {
  EXPORT_NON_BACKUP_NOTICE,
  ExportError,
  exportLearningRecords,
  LEARNING_RECORD_MODULES,
  previewLearningRecordsExport,
} from '../services/export';
import type { StudyDate } from '../types';
import type {
  LearningRecordDatePreset,
  LearningRecordModule,
  LearningRecordsExportFormat,
  LearningRecordsExportPreview,
  LearningRecordsExportResult,
} from '../types/export';
import { Button } from './Button';
import { Card } from './Card';
import { EmptyState } from './EmptyState';
import { ExportFileActions, type ExportableFile } from './ExportFileActions';
import { describeError, formatCount } from './format';
import { InlineMessage } from './InlineMessage';
import { SegmentedControl } from './SegmentedControl';
import { Spinner } from './Spinner';
import styles from './ExportShared.module.css';

type GenerationLock = null | 'generation-changed' | 'generation-unavailable';

interface GeneratedRecordsExport {
  readonly file: ExportableFile;
  readonly result: LearningRecordsExportResult;
}

interface InFlightRecordsGeneration {
  readonly seq: number;
  readonly optionsKey: string;
  readonly baseSnapshotSignature: string;
  readonly basePreviewRevision: number;
}

const FORMAT_OPTIONS: ReadonlyArray<{ value: LearningRecordsExportFormat; label: string }> = [
  { value: 'csv', label: 'CSV 表格' },
  { value: 'json', label: 'JSON 结构化记录' },
];

const DATE_PRESET_OPTIONS: ReadonlyArray<{ value: LearningRecordDatePreset; label: string }> = [
  { value: 'all', label: '全部' },
  { value: '7d', label: '近 7 天' },
  { value: '30d', label: '近 30 天' },
  { value: 'custom', label: '自定义' },
];

const MODULE_LABELS: ReadonlyArray<{ value: LearningRecordModule; label: string }> = [
  { value: 'recall', label: '背诵记录' },
  { value: 'spelling', label: '拼写记录' },
  { value: 'consolidation', label: '今日巩固记录' },
];

export function LearningRecordsExportPanel({
  initialDatePreset = 'all',
}: {
  initialDatePreset?: LearningRecordDatePreset;
}) {
  const generation = useDataGeneration();

  const [format, setFormat] = useState<LearningRecordsExportFormat>('csv');
  const [modules, setModules] = useState<LearningRecordModule[]>(() => [
    ...LEARNING_RECORD_MODULES,
  ]);
  const [datePreset, setDatePreset] = useState<LearningRecordDatePreset>(initialDatePreset);
  const [customFrom, setCustomFrom] = useState<StudyDate>('');
  const [customThrough, setCustomThrough] = useState<StudyDate>('');
  const [includeWordId, setIncludeWordId] = useState(false);

  const [previewLoading, setPreviewLoading] = useState(false);
  const [preview, setPreview] = useState<LearningRecordsExportPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const [generating, setGenerating] = useState(false);
  const [generateMessage, setGenerateMessage] = useState<{
    tone: 'error' | 'info' | 'warning';
    text: string;
  } | null>(null);
  const [generated, setGenerated] = useState<GeneratedRecordsExport | null>(null);
  const [generationLock, setGenerationLock] = useState<GenerationLock>(null);

  const [verifying, setVerifying] = useState(false);
  const [verifyFailed, setVerifyFailed] = useState<string | null>(null);

  const aliveRef = useRef(true);
  const generationLockRef = useRef<GenerationLock>(null);
  const previewSeqRef = useRef(0);
  const previewRevisionRef = useRef(0);
  const generateSeqRef = useRef(0);
  const verifySeqRef = useRef(0);
  const attemptSeqRef = useRef(0);
  const generatingRef = useRef(false);
  const verifyingRef = useRef(false);
  const verifyFailedRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const lastKnownStudyDateRef = useRef<StudyDate | null>(null);
  const latestPreviewRef = useRef<LearningRecordsExportPreview | null>(null);
  const generatingContextRef = useRef<InFlightRecordsGeneration | null>(null);
  const generatedRef = useRef<GeneratedRecordsExport | null>(null);
  generatedRef.current = generated;
  const generatedSignatureRef = useRef<string | null>(null);
  generatedSignatureRef.current = generated?.result.snapshotSignature ?? null;
  const verifyForegroundRef = useRef<() => Promise<void>>(async () => {});

  const clearVerificationState = useCallback(() => {
    verifySeqRef.current += 1;
    verifyingRef.current = false;
    verifyFailedRef.current = false;
    setVerifying(false);
    setVerifyFailed(null);
  }, []);

  const lockGeneration = useCallback((code: 'generation-changed' | 'generation-unavailable') => {
    const next: GenerationLock =
      generationLockRef.current === 'generation-changed' ? 'generation-changed' : code;
    generationLockRef.current = next;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    generatingRef.current = false;
    verifyingRef.current = false;
    verifyFailedRef.current = false;
    latestPreviewRef.current = null;
    generatingContextRef.current = null;
    generatedRef.current = null;
    generatedSignatureRef.current = null;
    previewSeqRef.current += 1;
    previewRevisionRef.current += 1;
    generateSeqRef.current += 1;
    verifySeqRef.current += 1;
    if (aliveRef.current) {
      setGenerationLock(next);
      setGenerating(false);
      setVerifying(false);
      setVerifyFailed(null);
      setPreviewLoading(false);
      setPreview(null);
      setGenerated(null);
      setPreviewError(null);
      setGenerateMessage(null);
    }
  }, []);

  const invalidateGenerated = useCallback((notice?: string) => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    generateSeqRef.current += 1;
    generatingRef.current = false;
    generatingContextRef.current = null;
    generatedRef.current = null;
    generatedSignatureRef.current = null;
    setGenerating(false);
    setGenerated(null);
    setGenerateMessage(notice ? { tone: 'warning', text: notice } : null);
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      previewSeqRef.current += 1;
      previewRevisionRef.current += 1;
      generateSeqRef.current += 1;
      verifySeqRef.current += 1;
      generatingRef.current = false;
      generatingContextRef.current = null;
      latestPreviewRef.current = null;
      verifyingRef.current = false;
      verifyFailedRef.current = false;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    };
  }, []);

  const validationError = useMemo(() => {
    if (modules.length === 0) {
      return '请至少选择一个学习模块。';
    }
    if (datePreset === 'custom') {
      if (!customFrom || !customThrough) {
        return '请选择完整的开始日期和结束日期。';
      }
      if (!isStudyDate(customFrom) || !isStudyDate(customThrough)) {
        return '日期格式无效，请输入合法日期（YYYY-MM-DD）。';
      }
      if (customFrom > customThrough) {
        return '开始日期不能晚于结束日期。';
      }
    }
    return null;
  }, [modules, datePreset, customFrom, customThrough]);

  const modulesKey = useMemo(() => modules.join(','), [modules]);
  const optionsKey = useMemo(
    () =>
      JSON.stringify([
        format,
        modulesKey,
        datePreset,
        datePreset === 'custom' ? customFrom : '',
        datePreset === 'custom' ? customThrough : '',
        format === 'csv' ? includeWordId : false,
      ]),
    [format, modulesKey, datePreset, customFrom, customThrough, includeWordId],
  );
  const optionsKeyRef = useRef(optionsKey);
  optionsKeyRef.current = optionsKey;

  const applyResolvedPreview = useCallback(
    (nextPreview: LearningRecordsExportPreview) => {
      const prevPreviewSignature = latestPreviewRef.current?.snapshotSignature ?? null;
      latestPreviewRef.current = nextPreview;
      if (prevPreviewSignature !== null && prevPreviewSignature !== nextPreview.snapshotSignature) {
        previewRevisionRef.current += 1;
      }

      lastKnownStudyDateRef.current = nextPreview.currentStudyDate;
      setPreview(nextPreview);
      setPreviewError(null);

      const generatedChanged =
        generatedSignatureRef.current !== null &&
        generatedSignatureRef.current !== nextPreview.snapshotSignature;
      const inFlight = generatingContextRef.current;
      const wasGenerating = generatingRef.current && inFlight !== null;
      const inFlightChanged =
        wasGenerating && inFlight.baseSnapshotSignature !== nextPreview.snapshotSignature;

      if (generatedChanged || inFlightChanged) {
        invalidateGenerated(
          wasGenerating
            ? '本地学习记录已更新，正在进行的导出已失效，请按最新预览重新生成最新文件。'
            : '本地学习记录已更新，旧导出文件已失效，请重新生成最新文件。',
        );
      }
    },
    [invalidateGenerated],
  );

  const loadPreview = useCallback(
    async (silent = false) => {
      if (generationLockRef.current !== null || validationError !== null) {
        if (validationError !== null) {
          previewSeqRef.current += 1;
          previewRevisionRef.current += 1;
          latestPreviewRef.current = null;
          setPreviewLoading(false);
          setPreview(null);
          setPreviewError(null);
        }
        return;
      }

      const seq = ++previewSeqRef.current;
      if (!silent) {
        setPreviewLoading(true);
        setPreviewError(null);
      }

      try {
        const nextPreview = await previewLearningRecordsExport({
          format,
          modules,
          datePreset,
          from: datePreset === 'custom' ? customFrom : undefined,
          through: datePreset === 'custom' ? customThrough : undefined,
          includeWordId: format === 'csv' ? includeWordId : false,
          expectedGeneration: generation,
        });
        if (
          !aliveRef.current ||
          seq !== previewSeqRef.current ||
          generationLockRef.current !== null
        ) {
          return;
        }
        verifyFailedRef.current = false;
        setVerifyFailed(null);
        applyResolvedPreview(nextPreview);
      } catch (error: unknown) {
        if (!aliveRef.current || seq !== previewSeqRef.current) return;
        if (error instanceof DataGenerationError) {
          lockGeneration(error.code);
          return;
        }
        latestPreviewRef.current = null;
        previewRevisionRef.current += 1;
        setPreview(null);
        invalidateGenerated();
        setPreviewError(describeError(error));
      } finally {
        if (aliveRef.current && seq === previewSeqRef.current) {
          setPreviewLoading(false);
        }
      }
    },
    [
      format,
      modules,
      modulesKey,
      datePreset,
      customFrom,
      customThrough,
      includeWordId,
      generation,
      validationError,
      applyResolvedPreview,
      lockGeneration,
    ],
  );

  // Invalidate generated file and reload preview whenever any export option changes.
  useEffect(() => {
    if (generationLockRef.current !== null) return;
    latestPreviewRef.current = null;
    previewRevisionRef.current += 1;
    clearVerificationState();
    invalidateGenerated();
    void loadPreview(false);
  }, [
    format,
    modulesKey,
    datePreset,
    customFrom,
    customThrough,
    includeWordId,
    loadPreview,
    invalidateGenerated,
    clearVerificationState,
  ]);

  // P2-1: Foreground verification with synchronous lock before first await.
  const verifyForeground = useCallback(async () => {
    if (!aliveRef.current || generationLockRef.current !== null) return;

    const myVerifySeq = ++verifySeqRef.current;
    // Synchronously block delivery/generation before first await so same-event-loop clicks cannot deliver stale files.
    verifyingRef.current = true;
    verifyFailedRef.current = false;
    setVerifying(true);
    setVerifyFailed(null);

    const isStillCurrent = () =>
      aliveRef.current &&
      myVerifySeq === verifySeqRef.current &&
      generationLockRef.current === null;

    let liveGeneration: number;
    try {
      liveGeneration = await getDataGeneration();
    } catch (error: unknown) {
      if (!isStillCurrent()) return;
      lockGeneration(error instanceof DataGenerationError ? error.code : 'generation-unavailable');
      return;
    }

    if (!isStillCurrent()) return;
    if (liveGeneration !== generation) {
      lockGeneration('generation-changed');
      return;
    }

    if (validationError !== null) {
      verifyingRef.current = false;
      verifyFailedRef.current = false;
      setVerifying(false);
      setVerifyFailed(null);
      return;
    }

    const myPreviewSeq = ++previewSeqRef.current;
    try {
      const nextPreview = await previewLearningRecordsExport({
        format,
        modules,
        datePreset,
        from: datePreset === 'custom' ? customFrom : undefined,
        through: datePreset === 'custom' ? customThrough : undefined,
        includeWordId: format === 'csv' ? includeWordId : false,
        expectedGeneration: generation,
      });
      if (!isStillCurrent() || myPreviewSeq !== previewSeqRef.current) return;
      verifyingRef.current = false;
      verifyFailedRef.current = false;
      setVerifying(false);
      setVerifyFailed(null);
      applyResolvedPreview(nextPreview);
    } catch (error: unknown) {
      if (!isStillCurrent() || myPreviewSeq !== previewSeqRef.current) return;
      if (error instanceof DataGenerationError) {
        lockGeneration(error.code);
        return;
      }
      // Ordinary read failure: never re-enable unverified stale files; allow read-only retry.
      verifyingRef.current = false;
      verifyFailedRef.current = true;
      setVerifying(false);
      setVerifyFailed(
        '无法完成前台数据复核，为避免交付过期内容已暂停当前文件下载与分享，请点击重新核对最新数据。',
      );
    }
  }, [
    generation,
    validationError,
    format,
    modules,
    modulesKey,
    datePreset,
    customFrom,
    customThrough,
    includeWordId,
    applyResolvedPreview,
    lockGeneration,
  ]);

  verifyForegroundRef.current = verifyForeground;

  // Foreground & restore isolation check.
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void verifyForeground();
      }
    };
    const onFocus = () => {
      void verifyForeground();
    };
    const unsubscribeRestore = subscribeDataRestore(() => {
      lockGeneration('generation-changed');
    });

    window.addEventListener('focus', onFocus);
    window.addEventListener('pageshow', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      unsubscribeRestore();
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('pageshow', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [verifyForeground, lockGeneration]);

  const toggleModule = (mod: LearningRecordModule) => {
    if (generating || generationLock !== null) return;
    setModules((prev) =>
      prev.includes(mod) ? prev.filter((item) => item !== mod) : [...prev, mod],
    );
  };

  const handlePresetChange = (nextPreset: LearningRecordDatePreset) => {
    if (nextPreset === datePreset || generating || generationLock !== null) return;
    if (nextPreset === 'custom' && (!customFrom || !customThrough)) {
      const anchor = preview?.currentStudyDate ?? lastKnownStudyDateRef.current ?? '';
      if (anchor) {
        setCustomFrom((prev) => prev || anchor);
        setCustomThrough((prev) => prev || anchor);
      }
    }
    setDatePreset(nextPreset);
  };

  const handleGenerate = async () => {
    if (
      generatingRef.current ||
      verifyingRef.current ||
      verifyFailedRef.current ||
      generationLockRef.current !== null ||
      validationError !== null ||
      previewLoading ||
      !preview ||
      preview.totalRecords === 0
    ) {
      return;
    }

    const previewSnapshotSignature = preview.snapshotSignature;
    const basePreviewRevision = previewRevisionRef.current;
    const targetOptionsKey = optionsKeyRef.current;
    const seq = ++generateSeqRef.current;
    const controller = new AbortController();
    abortControllerRef.current = controller;
    generatingRef.current = true;
    generatingContextRef.current = {
      seq,
      optionsKey: targetOptionsKey,
      baseSnapshotSignature: previewSnapshotSignature,
      basePreviewRevision,
    };
    generatedRef.current = null;
    generatedSignatureRef.current = null;
    setGenerating(true);
    setGenerateMessage(null);
    setGenerated(null);

    try {
      const result = await exportLearningRecords(
        {
          format,
          modules,
          datePreset,
          from: datePreset === 'custom' ? customFrom : undefined,
          through: datePreset === 'custom' ? customThrough : undefined,
          includeWordId: format === 'csv' ? includeWordId : false,
          expectedGeneration: generation,
        },
        controller.signal,
      );
      if (
        !aliveRef.current ||
        seq !== generateSeqRef.current ||
        optionsKeyRef.current !== targetOptionsKey ||
        generationLockRef.current !== null ||
        previewRevisionRef.current !== basePreviewRevision
      ) {
        return;
      }

      const attemptId = ++attemptSeqRef.current;
      const nextGenerated: GeneratedRecordsExport = {
        result,
        file: {
          attemptId,
          filename: result.filename,
          mimeType: result.mimeType,
          content: result.content,
          byteLength: result.byteLength,
          exportedAt: result.exportedAt,
        },
      };
      generatedRef.current = nextGenerated;
      generatedSignatureRef.current = result.snapshotSignature;
      setGenerated(nextGenerated);

      if (previewSnapshotSignature !== result.snapshotSignature) {
        setGenerateMessage({
          tone: 'info',
          text: '学习记录在预览后已更新，已按最新数据生成导出文件，并已同步刷新预览。',
        });
        if (!verifyingRef.current) {
          void loadPreview(true);
        }
      }
    } catch (error: unknown) {
      if (
        !aliveRef.current ||
        seq !== generateSeqRef.current ||
        optionsKeyRef.current !== targetOptionsKey ||
        generationLockRef.current !== null
      ) {
        return;
      }
      if (error instanceof DataGenerationError) {
        lockGeneration(error.code);
        return;
      }
      if (error instanceof ExportError && error.code === 'aborted') {
        setGenerateMessage({ tone: 'info', text: '已取消本次文件生成。' });
        return;
      }
      setGenerateMessage({
        tone: 'error',
        text: error instanceof ExportError ? error.message : '生成学习记录文件失败，请重试。',
      });
    } finally {
      if (seq === generateSeqRef.current) {
        generatingRef.current = false;
        generatingContextRef.current = null;
        abortControllerRef.current = null;
        if (aliveRef.current) {
          setGenerating(false);
        }
      }
    }
  };

  const canGenerate =
    generationLock === null &&
    !verifying &&
    verifyFailed === null &&
    validationError === null &&
    !previewLoading &&
    !generating &&
    preview !== null &&
    preview.totalRecords > 0;

  const rangeSummaryText = preview
    ? preview.from && preview.through
      ? `${preview.from} 至 ${preview.through}（含首尾学习日）`
      : '全部学习日历史'
    : '';

  return (
    <Card className={styles.container}>
      <InlineMessage tone="info">{EXPORT_NON_BACKUP_NOTICE}</InlineMessage>

      {generationLock === 'generation-changed' && (
        <div className={styles.expiredBox} role="alert">
          <p className={styles.subtext}>
            数据已发生完整恢复，旧预览与旧导出文件已失效。请重新加载页面并核对最新数据后再导出。
          </p>
          <div>
            <Button variant="secondary" onClick={() => window.location.reload()}>
              重新加载页面
            </Button>
          </div>
        </div>
      )}

      {generationLock === 'generation-unavailable' && (
        <div className={styles.unavailableBox} role="alert">
          <p className={styles.subtext}>
            当前无法确认本地数据代次，暂不允许导出。请关闭旧版 WordFlow 页面，更新或重新加载后重试。
          </p>
          <div>
            <Button variant="secondary" onClick={() => window.location.reload()}>
              重新加载页面
            </Button>
          </div>
        </div>
      )}

      {generationLock === null && (
        <>
          {verifying && (
            <div className={styles.loadingRow} role="status">
              <Spinner size={14} />
              <span>正在复核本地最新数据，复核完成前已暂停文件交付…</span>
            </div>
          )}

          {verifyFailed && (
            <div className={styles.unavailableBox} role="alert">
              <p className={styles.subtext}>{verifyFailed}</p>
              <div>
                <Button
                  variant="secondary"
                  compact
                  disabled={verifying || generating}
                  onClick={() => void verifyForegroundRef.current()}
                >
                  重新核对最新数据
                </Button>
              </div>
            </div>
          )}

          <div className={styles.section}>
            <h3 className={styles.sectionTitle}>导出格式</h3>
            <SegmentedControl
              aria-label="学习记录导出格式"
              options={FORMAT_OPTIONS}
              value={format}
              disabled={generating}
              onChange={(nextFormat) => {
                if (nextFormat !== format) setFormat(nextFormat);
              }}
            />
            <p className={styles.caption}>
              {format === 'csv'
                ? 'UTF-8 BOM 编码，每条真实评分或巩固记录一行。文本列已做公式安全转义，数值用时列保持数值格式；默认不含用户拼写输入与个人笔记。'
                : '独立学习记录 JSON 格式（wordflow-learning-records v1），按模块保留真实结构化字段，不含用户拼写输入、个人笔记及恢复元数据，不能用于完整恢复。'}
            </p>
          </div>

          <div className={styles.section}>
            <div className={styles.sectionHeader}>
              <h3 className={styles.sectionTitle}>学习模块</h3>
              {modules.length < LEARNING_RECORD_MODULES.length && (
                <Button
                  variant="plain"
                  compact
                  disabled={generating}
                  onClick={() => setModules([...LEARNING_RECORD_MODULES])}
                >
                  全选模块
                </Button>
              )}
            </div>
            <div className={styles.checkboxGrid}>
              {MODULE_LABELS.map((item) => {
                const checked = modules.includes(item.value);
                return (
                  <label
                    key={item.value}
                    className={[
                      styles.checkboxItem,
                      checked ? styles.checkboxItemChecked : '',
                      generating ? styles.checkboxItemDisabled : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                  >
                    <input
                      type="checkbox"
                      className={styles.checkboxInput}
                      checked={checked}
                      disabled={generating}
                      onChange={() => toggleModule(item.value)}
                    />
                    <span className={styles.checkboxLabel}>{item.label}</span>
                  </label>
                );
              })}
            </div>
          </div>

          <div className={styles.section}>
            <h3 className={styles.sectionTitle}>学习日范围</h3>
            <SegmentedControl
              aria-label="学习记录日期范围"
              options={DATE_PRESET_OPTIONS}
              value={datePreset}
              disabled={generating}
              onChange={handlePresetChange}
            />
            {datePreset === 'custom' && (
              <div className={styles.dateGrid}>
                <label className={styles.dateField}>
                  <span className={styles.dateLabel}>开始日期</span>
                  <input
                    type="date"
                    aria-label="开始日期"
                    className={styles.dateInput}
                    value={customFrom}
                    disabled={generating}
                    onChange={(event) => setCustomFrom(event.target.value)}
                  />
                </label>
                <label className={styles.dateField}>
                  <span className={styles.dateLabel}>结束日期</span>
                  <input
                    type="date"
                    aria-label="结束日期"
                    className={styles.dateInput}
                    value={customThrough}
                    disabled={generating}
                    onChange={(event) => setCustomThrough(event.target.value)}
                  />
                </label>
              </div>
            )}
            <p className={styles.caption}>
              按记录保存时的学习日筛选（包含起止日期），不会用当前日界线重算历史归属；默认包含全局合法历史（含已删除词本、已移出词条与已重置卡片历史）。
            </p>
          </div>

          {format === 'csv' && (
            <div className={styles.section}>
              <label
                className={[
                  styles.checkboxItem,
                  includeWordId ? styles.checkboxItemChecked : '',
                  generating ? styles.checkboxItemDisabled : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                <input
                  type="checkbox"
                  className={styles.checkboxInput}
                  checked={includeWordId}
                  disabled={generating}
                  onChange={(event) => setIncludeWordId(event.target.checked)}
                />
                <span className={styles.checkboxLabel}>在 CSV 中包含词条标识（WordId）列</span>
              </label>
            </div>
          )}

          {validationError && <InlineMessage tone="error">{validationError}</InlineMessage>}

          <div className={styles.divider} />

          <div className={styles.section}>
            <div className={styles.sectionHeader}>
              <h3 className={styles.sectionTitle}>导出摘要与预览</h3>
              {validationError === null && !previewLoading && (
                <Button
                  variant="plain"
                  compact
                  disabled={generating || verifying}
                  onClick={() => void loadPreview(false)}
                >
                  刷新预览
                </Button>
              )}
            </div>

            {validationError !== null ? null : previewLoading ? (
              <div className={styles.loadingRow} role="status">
                <Spinner size={16} />
                <span>正在汇总学习记录预览…</span>
              </div>
            ) : previewError ? (
              <div className={styles.section}>
                <InlineMessage tone="error">{previewError}</InlineMessage>
                <div>
                  <Button variant="secondary" compact onClick={() => void loadPreview(false)}>
                    重试读取
                  </Button>
                </div>
              </div>
            ) : preview ? (
              preview.totalRecords === 0 ? (
                <EmptyState
                  icon="clock"
                  title="所选范围内暂无学习记录"
                  description={`范围：${rangeSummaryText}。可切换模块或扩大日期范围后再试。`}
                />
              ) : (
                <>
                  <p className={styles.caption}>筛选范围：{rangeSummaryText}</p>
                  <div className={styles.summaryStats}>
                    <span className={`${styles.statPill} ${styles.statPillPrimary}`}>
                      共 {formatCount(preview.totalRecords)} 条记录
                    </span>
                    {modules.includes('recall') && (
                      <span className={styles.statPill}>
                        背诵 {formatCount(preview.counts.recall)}
                      </span>
                    )}
                    {modules.includes('spelling') && (
                      <span className={styles.statPill}>
                        拼写 {formatCount(preview.counts.spelling)}
                      </span>
                    )}
                    {modules.includes('consolidation') && (
                      <span className={styles.statPill}>
                        今日巩固 {formatCount(preview.counts.consolidation)}
                      </span>
                    )}
                  </div>

                  {preview.unresolvedWordCount > 0 && (
                    <InlineMessage tone="warning">
                      有 {formatCount(preview.unresolvedWordCount)}{' '}
                      条历史记录的词条拼写无法在当前本地词典或自定义词条中解析。这些合法历史记录仍会完整保留，拼写字段留空（不从词条标识猜测拼写）。
                    </InlineMessage>
                  )}

                  <div className={styles.previewBox}>
                    <span className={styles.caption}>
                      仅展示前 {formatCount(preview.previewRows.length)} 条代表性记录（实际文件包含全部{' '}
                      {formatCount(preview.totalRecords)} 条）
                    </span>

                    {format === 'csv' ? (
                      <div className={styles.previewTableWrap}>
                        <table className={styles.previewTable} aria-label="学习记录 CSV 预览">
                          <thead>
                            <tr>
                              {preview.headers.map((header) => (
                                <th key={header} scope="col">
                                  {header}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {preview.previewRows.map((cells, rowIdx) => (
                              <tr key={rowIdx}>
                                {cells.map((cell, cellIdx) => (
                                  <td key={cellIdx}>{cell}</td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <pre className={styles.previewPre} aria-label="学习记录 JSON 预览">
                        {preview.previewJson ?? ''}
                      </pre>
                    )}
                  </div>
                </>
              )
            ) : null}
          </div>

          {generateMessage && (
            <InlineMessage tone={generateMessage.tone}>{generateMessage.text}</InlineMessage>
          )}

          <div className={styles.actionRow}>
            <Button
              variant={generated ? 'secondary' : 'primary'}
              busy={generating}
              disabled={!canGenerate}
              onClick={() => void handleGenerate()}
            >
              {generated
                ? '重新生成文件'
                : format === 'csv'
                  ? '生成 CSV 文件'
                  : '生成 JSON 文件'}
            </Button>
            {generating && (
              <Button
                variant="plain"
                onClick={() => {
                  abortControllerRef.current?.abort();
                  abortControllerRef.current = null;
                  generateSeqRef.current += 1;
                  generatingRef.current = false;
                  generatingContextRef.current = null;
                  setGenerating(false);
                  setGenerateMessage({ tone: 'info', text: '已取消本次文件生成。' });
                }}
              >
                取消生成
              </Button>
            )}
          </div>

          {generated && (
            <div className={styles.resultCard} role="region" aria-label="已生成的学习记录导出文件">
              <p className={styles.subtext}>
                已生成学习记录文件，共 {formatCount(generated.result.totalRecords)} 条记录（背诵{' '}
                {formatCount(generated.result.counts.recall)} · 拼写{' '}
                {formatCount(generated.result.counts.spelling)} · 今日巩固{' '}
                {formatCount(generated.result.counts.consolidation)}）。
              </p>
              <ExportFileActions
                key={generated.file.attemptId}
                file={generated.file}
                disabled={generationLock !== null || verifying || verifyFailed !== null}
                canDeliver={() =>
                  aliveRef.current &&
                  generationLockRef.current === null &&
                  !verifyingRef.current &&
                  !verifyFailedRef.current &&
                  generatedRef.current?.file.attemptId === generated.file.attemptId
                }
              />
            </div>
          )}
        </>
      )}
    </Card>
  );
}
