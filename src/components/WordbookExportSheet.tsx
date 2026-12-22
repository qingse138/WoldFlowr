import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDataGeneration } from '../hooks/useDataGeneration';
import { subscribeDataRestore } from '../services/backup';
import { DataGenerationError, getDataGeneration } from '../services/data-generation';
import {
  DEFAULT_WORDBOOK_CSV_FIELDS,
  EXPORT_NON_BACKUP_NOTICE,
  ExportError,
  exportWordbook,
  previewWordbookExport,
  PRIVATE_WORDBOOK_EXPORT_FIELDS,
  WORDBOOK_EXPORT_FIELDS,
} from '../services/export';
import type { WordbookId } from '../types';
import type {
  WordbookExportField,
  WordbookExportFormat,
  WordbookExportPreview,
  WordbookExportResult,
} from '../types/export';
import { Button } from './Button';
import { EmptyState } from './EmptyState';
import { ExportFileActions, type ExportableFile } from './ExportFileActions';
import { describeError, formatCount } from './format';
import { InlineMessage } from './InlineMessage';
import { SegmentedControl } from './SegmentedControl';
import { Sheet } from './Sheet';
import { Spinner } from './Spinner';
import styles from './ExportShared.module.css';

type GenerationLock = null | 'generation-changed' | 'generation-unavailable';

interface GeneratedWordbookExport {
  readonly file: ExportableFile;
  readonly result: WordbookExportResult;
}

const FORMAT_OPTIONS: ReadonlyArray<{ value: WordbookExportFormat; label: string }> = [
  { value: 'txt', label: 'TXT 纯单词' },
  { value: 'csv', label: 'CSV 表格' },
];

const BASIC_FIELDS = WORDBOOK_EXPORT_FIELDS.filter((field) => !field.isPrivate);
const PRIVATE_FIELDS = WORDBOOK_EXPORT_FIELDS.filter((field) => field.isPrivate);

export function WordbookExportSheet({
  open,
  wordbookId,
  wordbookName,
  isActiveWordbook,
  onClose,
}: {
  open: boolean;
  wordbookId: WordbookId;
  wordbookName: string;
  isActiveWordbook: boolean;
  onClose: () => void;
}) {
  const generation = useDataGeneration();

  const [format, setFormat] = useState<WordbookExportFormat>('txt');
  const [selectedFields, setSelectedFields] = useState<WordbookExportField[]>(() => [
    ...DEFAULT_WORDBOOK_CSV_FIELDS,
  ]);
  const [includeResolvableOnly, setIncludeResolvableOnly] = useState(false);

  const [previewLoading, setPreviewLoading] = useState(false);
  const [preview, setPreview] = useState<WordbookExportPreview | null>(null);
  const [previewError, setPreviewError] = useState<{ text: string; missingBook: boolean } | null>(
    null,
  );

  const [generating, setGenerating] = useState(false);
  const [generateMessage, setGenerateMessage] = useState<{
    tone: 'error' | 'info' | 'warning';
    text: string;
  } | null>(null);
  const [generated, setGenerated] = useState<GeneratedWordbookExport | null>(null);
  const [generationLock, setGenerationLock] = useState<GenerationLock>(null);

  const aliveRef = useRef(true);
  const openRef = useRef(open);
  openRef.current = open;
  const wordbookIdRef = useRef(wordbookId);
  wordbookIdRef.current = wordbookId;
  const generationLockRef = useRef<GenerationLock>(null);
  const previewSeqRef = useRef(0);
  const generateSeqRef = useRef(0);
  const attemptSeqRef = useRef(0);
  const generatingRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const generatedSignatureRef = useRef<string | null>(null);
  generatedSignatureRef.current = generated?.result.snapshotSignature ?? null;

  const lockGeneration = useCallback((code: 'generation-changed' | 'generation-unavailable') => {
    const next: GenerationLock =
      generationLockRef.current === 'generation-changed' ? 'generation-changed' : code;
    generationLockRef.current = next;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    generatingRef.current = false;
    previewSeqRef.current += 1;
    generateSeqRef.current += 1;
    if (aliveRef.current) {
      setGenerationLock(next);
      setGenerating(false);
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
    setGenerating(false);
    setGenerated(null);
    setGenerateMessage(notice ? { tone: 'warning', text: notice } : null);
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      previewSeqRef.current += 1;
      generateSeqRef.current += 1;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    };
  }, []);

  // Reset state whenever the sheet closes or target wordbook changes so old snapshots never leak.
  useEffect(() => {
    if (!open) {
      previewSeqRef.current += 1;
      generateSeqRef.current += 1;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      generatingRef.current = false;
      setGenerating(false);
      setPreviewLoading(false);
      setPreview(null);
      setPreviewError(null);
      setGenerated(null);
      setGenerateMessage(null);
      setIncludeResolvableOnly(false);
    }
  }, [open, wordbookId]);

  const fieldsKey = useMemo(() => selectedFields.join(','), [selectedFields]);
  const hasPrivateFields = useMemo(
    () => format === 'csv' && selectedFields.some((field) => PRIVATE_WORDBOOK_EXPORT_FIELDS.has(field)),
    [format, selectedFields],
  );

  const loadPreview = useCallback(
    async (silent = false) => {
      if (!openRef.current || generationLockRef.current !== null) return;
      const targetBookId = wordbookIdRef.current;
      const seq = ++previewSeqRef.current;
      if (!silent) {
        setPreviewLoading(true);
        setPreviewError(null);
      }

      try {
        const nextPreview = await previewWordbookExport({
          wordbookId: targetBookId,
          format,
          fields: format === 'csv' ? selectedFields : undefined,
          expectedGeneration: generation,
        });
        if (
          !aliveRef.current ||
          !openRef.current ||
          seq !== previewSeqRef.current ||
          wordbookIdRef.current !== targetBookId ||
          generationLockRef.current !== null
        ) {
          return;
        }
        setPreview(nextPreview);
        setPreviewError(null);
        if (
          generatedSignatureRef.current !== null &&
          generatedSignatureRef.current !== nextPreview.snapshotSignature
        ) {
          invalidateGenerated('本地数据已更新，旧导出文件已失效，请重新生成最新文件。');
        }
      } catch (error: unknown) {
        if (
          !aliveRef.current ||
          !openRef.current ||
          seq !== previewSeqRef.current ||
          wordbookIdRef.current !== targetBookId
        ) {
          return;
        }
        if (error instanceof DataGenerationError) {
          lockGeneration(error.code);
          return;
        }
        const missingBook = error instanceof ExportError && error.code === 'wordbook-not-found';
        setPreview(null);
        setGenerated(null);
        setPreviewError({
          text: describeError(error),
          missingBook,
        });
      } finally {
        if (aliveRef.current && seq === previewSeqRef.current) {
          setPreviewLoading(false);
        }
      }
    },
    [format, fieldsKey, selectedFields, generation, invalidateGenerated, lockGeneration],
  );

  // Reload preview when opening or changing format / fields / target wordbook.
  useEffect(() => {
    if (!open || generationLockRef.current !== null) return;
    invalidateGenerated();
    setIncludeResolvableOnly(false);
    void loadPreview(false);
  }, [open, wordbookId, format, fieldsKey, loadPreview, invalidateGenerated]);

  // Listen to restore broadcasts and foreground returns to detect silent full restores or data changes.
  useEffect(() => {
    if (!open) return;

    const verifyForeground = async () => {
      if (!aliveRef.current || !openRef.current || generationLockRef.current !== null) return;
      try {
        const liveGeneration = await getDataGeneration();
        if (!aliveRef.current || !openRef.current) return;
        if (liveGeneration !== generation) {
          lockGeneration('generation-changed');
          return;
        }
        void loadPreview(true);
      } catch (error: unknown) {
        if (!aliveRef.current || !openRef.current) return;
        lockGeneration(error instanceof DataGenerationError ? error.code : 'generation-unavailable');
      }
    };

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
  }, [open, generation, loadPreview, lockGeneration]);

  const toggleField = (field: WordbookExportField) => {
    if (field === 'word' || generating || generationLock !== null) return;
    setSelectedFields((prev) =>
      prev.includes(field) ? prev.filter((item) => item !== field) : [...prev, field],
    );
  };

  const handleGenerate = async () => {
    if (
      generatingRef.current ||
      generationLockRef.current !== null ||
      previewLoading ||
      !preview ||
      preview.totalCount === 0 ||
      preview.exportableCount === 0 ||
      (preview.unresolvedCount > 0 && !includeResolvableOnly)
    ) {
      return;
    }

    const targetBookId = wordbookIdRef.current;
    const seq = ++generateSeqRef.current;
    const controller = new AbortController();
    abortControllerRef.current = controller;
    generatingRef.current = true;
    setGenerating(true);
    setGenerateMessage(null);
    setGenerated(null);

    try {
      const result = await exportWordbook(
        {
          wordbookId: targetBookId,
          format,
          fields: format === 'csv' ? selectedFields : undefined,
          includeResolvableOnly,
          expectedGeneration: generation,
        },
        controller.signal,
      );
      if (
        !aliveRef.current ||
        !openRef.current ||
        seq !== generateSeqRef.current ||
        wordbookIdRef.current !== targetBookId ||
        generationLockRef.current !== null
      ) {
        return;
      }

      const attemptId = ++attemptSeqRef.current;
      setGenerated({
        result,
        file: {
          attemptId,
          filename: result.filename,
          mimeType: result.mimeType,
          content: result.content,
          byteLength: result.byteLength,
          exportedAt: result.exportedAt,
        },
      });
      // Sync preview counts if data updated seamlessly within same generation.
      if (preview.snapshotSignature !== result.snapshotSignature) {
        void loadPreview(true);
      }
    } catch (error: unknown) {
      if (
        !aliveRef.current ||
        !openRef.current ||
        seq !== generateSeqRef.current ||
        wordbookIdRef.current !== targetBookId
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
      if (error instanceof ExportError && error.code === 'wordbook-not-found') {
        setPreview(null);
        setPreviewError({ text: error.message, missingBook: true });
        return;
      }
      setGenerateMessage({
        tone: 'error',
        text: error instanceof ExportError ? error.message : '生成导出文件失败，请重试。',
      });
    } finally {
      if (seq === generateSeqRef.current) {
        generatingRef.current = false;
        abortControllerRef.current = null;
        if (aliveRef.current) {
          setGenerating(false);
        }
      }
    }
  };

  const canGenerate =
    generationLock === null &&
    !previewLoading &&
    !generating &&
    preview !== null &&
    preview.totalCount > 0 &&
    preview.exportableCount > 0 &&
    (preview.unresolvedCount === 0 || includeResolvableOnly);

  const effectiveBookName = preview?.wordbookName ?? wordbookName;

  return (
    <Sheet
      open={open}
      title="导出单词本"
      busy={generating}
      onClose={() => {
        if (!generating) {
          onClose();
        }
      }}
    >
      <div className={styles.container}>
        <div className={styles.targetBanner}>
          <p className={styles.targetTitle}>导出目标：「{effectiveBookName}」</p>
          <p className={styles.targetNote}>
            {isActiveWordbook
              ? '当前学习词本 · 仅执行只读导出，不修改词本或学习状态。'
              : '非当前学习词本 · 导出本词本不会改变当前学习词本。'}
          </p>
        </div>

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
            <div className={styles.section}>
              <h3 className={styles.sectionTitle}>选择导出格式</h3>
              <SegmentedControl
                aria-label="单词本导出格式"
                options={FORMAT_OPTIONS}
                value={format}
                disabled={generating}
                onChange={(nextFormat) => {
                  if (nextFormat !== format) {
                    setFormat(nextFormat);
                  }
                }}
              />
              <p className={styles.caption}>
                {format === 'txt'
                  ? 'UTF-8 纯文本，按词本顺序每行一个原始拼写，不含序号或释义，便于常见词表交换与导入。'
                  : 'UTF-8 BOM 编码（适配 Excel）。文本列对以 =、+、-、@、制表符或换行开头的内容自动添加前导单引号以防范公式注入；如需原始文本保真请选择 TXT。'}
              </p>
            </div>

            {format === 'csv' && (
              <div className={styles.section}>
                <h3 className={styles.sectionTitle}>选择导出字段</h3>
                <div className={styles.checkboxGroup}>
                  <span className={styles.caption}>基础词条字段</span>
                  <div className={styles.checkboxGrid}>
                    {BASIC_FIELDS.map((field) => {
                      const checked = selectedFields.includes(field.id);
                      return (
                        <label
                          key={field.id}
                          className={[
                            styles.checkboxItem,
                            checked ? styles.checkboxItemChecked : '',
                            field.required || generating ? styles.checkboxItemDisabled : '',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                        >
                          <input
                            type="checkbox"
                            className={styles.checkboxInput}
                            checked={checked}
                            disabled={field.required || generating}
                            onChange={() => toggleField(field.id)}
                          />
                          <span className={styles.checkboxLabel}>
                            {field.label}
                            {field.required && <span className={styles.requiredMark}>(必选)</span>}
                          </span>
                        </label>
                      );
                    })}
                  </div>

                  <span className={styles.caption}>个人笔记与学习状态（默认关闭）</span>
                  <div className={styles.checkboxGrid}>
                    {PRIVATE_FIELDS.map((field) => {
                      const checked = selectedFields.includes(field.id);
                      return (
                        <label
                          key={field.id}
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
                            onChange={() => toggleField(field.id)}
                          />
                          <span className={styles.checkboxLabel}>{field.label}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                {hasPrivateFields && (
                  <InlineMessage tone="warning">
                    已包含个人笔记、例句或私人学习状态数据。导出文件为本地明文，分享前请确认接收范围。
                  </InlineMessage>
                )}
              </div>
            )}

            <div className={styles.divider} />

            <div className={styles.section}>
              <div className={styles.sectionHeader}>
                <h3 className={styles.sectionTitle}>导出摘要与预览</h3>
                {!previewLoading && !previewError?.missingBook && (
                  <Button
                    variant="plain"
                    compact
                    disabled={generating}
                    onClick={() => void loadPreview(false)}
                  >
                    刷新预览
                  </Button>
                )}
              </div>

              {previewLoading ? (
                <div className={styles.loadingRow} role="status">
                  <Spinner size={16} />
                  <span>正在读取词本导出预览…</span>
                </div>
              ) : previewError ? (
                <div className={styles.section}>
                  <InlineMessage tone="error">{previewError.text}</InlineMessage>
                  {!previewError.missingBook && (
                    <div>
                      <Button
                        variant="secondary"
                        compact
                        onClick={() => void loadPreview(false)}
                      >
                        重试读取
                      </Button>
                    </div>
                  )}
                </div>
              ) : preview ? (
                preview.totalCount === 0 ? (
                  <EmptyState
                    icon="book"
                    title="这个单词本暂无可导出的词条"
                    description="向该单词本添加单词后，再导出 TXT 或 CSV 文件。"
                  />
                ) : (
                  <>
                    <div className={styles.summaryStats}>
                      <span className={styles.statPill}>
                        共 {formatCount(preview.totalCount)} 词
                      </span>
                      <span className={`${styles.statPill} ${styles.statPillPrimary}`}>
                        可导出 {formatCount(preview.exportableCount)} 词
                      </span>
                      {preview.unresolvedCount > 0 && (
                        <span className={`${styles.statPill} ${styles.statPillWarning}`}>
                          无法解析 {formatCount(preview.unresolvedCount)} 词
                        </span>
                      )}
                    </div>

                    {preview.unresolvedCount > 0 && (
                      <div className={styles.unresolvedBox} role="status">
                        <p className={styles.subtext}>
                          有 <strong>{formatCount(preview.unresolvedCount)}</strong>{' '}
                          个词条在当前本地词典和自定义词条中均未找到记录，无法解析拼写。
                          {!preview.dictionaryAvailable && '当前本地离线词典不可用，导出不会自动联网下载词典。'}
                          系统不会从词条标识猜测拼写，也不会静默跳过并宣称全量导出。
                        </p>
                        {preview.exportableCount > 0 ? (
                          <label
                            className={[
                              styles.checkboxItem,
                              includeResolvableOnly ? styles.checkboxItemChecked : '',
                              generating ? styles.checkboxItemDisabled : '',
                            ]
                              .filter(Boolean)
                              .join(' ')}
                          >
                            <input
                              type="checkbox"
                              className={styles.checkboxInput}
                              checked={includeResolvableOnly}
                              disabled={generating}
                              onChange={(event) => {
                                setIncludeResolvableOnly(event.target.checked);
                                invalidateGenerated();
                              }}
                            />
                            <span className={styles.checkboxLabel}>
                              仅导出可解析的 {formatCount(preview.exportableCount)} 个词条（跳过{' '}
                              {formatCount(preview.unresolvedCount)} 个无法解析词条）
                            </span>
                          </label>
                        ) : (
                          <p className={styles.caption}>
                            当前没有可解析的词条，请待本地离线词典就绪或补充自定义词条后再导出。
                          </p>
                        )}
                      </div>
                    )}

                    {preview.previewRows.length > 0 && (
                      <div className={styles.previewBox}>
                        <span className={styles.caption}>
                          预览前 {formatCount(preview.previewRows.length)} 条（共可导出{' '}
                          {formatCount(preview.exportableCount)} 条，按词本顺序）
                        </span>

                        {format === 'txt' ? (
                          <pre className={styles.previewPre} aria-label="TXT 导出预览">
                            {preview.previewLines.join('\n')}
                          </pre>
                        ) : (
                          <div className={styles.previewTableWrap}>
                            <table className={styles.previewTable} aria-label="CSV 导出预览">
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
                                {preview.previewRows.map((row) => (
                                  <tr key={`${row.position}-${row.wordId}`}>
                                    {row.cells.map((cell, idx) => (
                                      <td key={idx}>{cell}</td>
                                    ))}
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    )}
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
                  : format === 'txt'
                    ? '生成 TXT 文件'
                    : '生成 CSV 文件'}
              </Button>
              {generating && (
                <Button
                  variant="plain"
                  onClick={() => {
                    abortControllerRef.current?.abort();
                  }}
                >
                  取消生成
                </Button>
              )}
              {!generating && (
                <Button variant="plain" onClick={onClose}>
                  关闭
                </Button>
              )}
            </div>

            {generated && (
              <div className={styles.resultCard} role="region" aria-label="已生成的单词本导出文件">
                {generated.result.partial ? (
                  <InlineMessage tone="warning">
                    已生成部分导出文件：共导出 {formatCount(generated.result.exportedCount)}{' '}
                    词，跳过 {formatCount(generated.result.skippedUnresolvedCount)} 个无法解析词条。
                  </InlineMessage>
                ) : (
                  <p className={styles.subtext}>
                    已生成导出文件，共 {formatCount(generated.result.exportedCount)} 个词条。
                  </p>
                )}
                <ExportFileActions
                  key={generated.file.attemptId}
                  file={generated.file}
                  disabled={generationLock !== null}
                />
              </div>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}
