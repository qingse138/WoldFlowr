import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import { useNavigate, useParams } from 'react-router';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { EmptyState } from '../components/EmptyState';
import {
  bookImportPath,
  bookPath,
  briefTranslation,
  describeError,
  formatCount,
} from '../components/format';
import { Icon } from '../components/Icon';
import { InlineMessage } from '../components/InlineMessage';
import { NavBar } from '../components/NavBar';
import { SegmentedControl } from '../components/SegmentedControl';
import { Spinner } from '../components/Spinner';
import { Tag } from '../components/Tag';
import { TextArea, TextField } from '../components/TextField';
import { useToast } from '../components/Toast';
import { WordbookPicker } from '../components/WordbookPicker';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { useDictionaryStatus } from '../hooks/useDictionaryStatus';
import { useWordbooks } from '../hooks/useWordbooks';
import {
  deleteCustomWord,
  DictionaryError,
  getWordDetails,
  lookupWord,
  saveCustomWord,
  type WordDetails,
} from '../services/dictionary';
import {
  importWordFile,
  importWordInput,
  importWords,
  parseWordImport,
  parseWordImportFile,
  previewWordImportCsvFile,
  WordImportError,
  type WordImportCsvPreview,
  type WordImportFileOptions,
  type WordImportResult,
} from '../services/word-import';
import {
  getWordbook,
  removeWordbookWords,
  WordbookError,
} from '../services/wordbooks';
import type { Wordbook, WordId } from '../types';
import styles from './ImportPage.module.css';

type ImportTab = 'manual' | 'paste' | 'file';
type EncodingChoice = 'auto' | 'gb18030' | 'utf-16le' | 'utf-16be';
type CsvHeaderChoice = 'auto' | 'yes' | 'no';
type CsvDelimiterChoice = ',' | ';' | '\t';

interface AmbiguousGroup {
  input: string;
  wordIds: WordId[];
}

interface UnmatchedEntry {
  input: string;
  wordId: WordId;
  translation: string;
  edited: boolean;
}

interface ActiveResultState {
  counts: WordImportResult['counts'];
  ambiguous: AmbiguousGroup[];
  unmatched: UnmatchedEntry[];
}

const IMPORT_TABS = [
  { value: 'manual', label: '单个' },
  { value: 'paste', label: '批量粘贴' },
  { value: 'file', label: '文件' },
] as const;

const CSV_HEADER_OPTIONS = [
  { value: 'auto', label: '自动识别' },
  { value: 'yes', label: '首行是表头' },
  { value: 'no', label: '无表头' },
] as const;

const CSV_DELIMITER_OPTIONS = [
  { value: ',', label: '逗号' },
  { value: ';', label: '分号' },
  { value: '\t', label: '制表符' },
] as const;

const RESULT_BATCH_SIZE = 100;

function fileExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
}

function toEncodingOption(choice: EncodingChoice): WordImportFileOptions['encoding'] {
  return choice === 'auto' ? undefined : choice;
}

function toCsvHeaderOption(choice: CsvHeaderChoice): boolean | undefined {
  if (choice === 'yes') return true;
  if (choice === 'no') return false;
  return undefined;
}

function buildResultState(res: WordImportResult): ActiveResultState {
  const ambiguousMap = new Map<string, WordId[]>();
  const unmatchedMap = new Map<WordId, UnmatchedEntry>();

  for (const item of res.items) {
    if (item.status === 'ambiguous') {
      if (!ambiguousMap.has(item.input)) {
        ambiguousMap.set(item.input, item.wordIds);
      }
    } else if (item.status === 'unmatched') {
      if (!unmatchedMap.has(item.wordId)) {
        unmatchedMap.set(item.wordId, {
          input: item.input,
          wordId: item.wordId,
          translation: '',
          edited: false,
        });
      }
    }
  }

  return {
    counts: { ...res.counts },
    ambiguous: [...ambiguousMap.entries()].map(([input, wordIds]) => ({ input, wordIds })),
    unmatched: [...unmatchedMap.values()],
  };
}

function describeImportFileError(err: unknown, ext: string): string {
  if (err instanceof WordImportError) {
    if (err.code === 'invalid-input' && ext === 'json') {
      return 'JSON 格式无效，请检查文件内容';
    }
    return describeError(err);
  }
  return describeError(err);
}

export function ImportPage() {
  const { bookId } = useParams();
  const navigate = useNavigate();
  const { view } = useDictionaryStatus();
  const { refresh } = useWordbooks();
  const { showToast } = useToast();

  const [targetBook, setTargetBook] = useState<Wordbook | null>(null);
  const [bookLoading, setBookLoading] = useState(true);
  const [bookNotFound, setBookNotFound] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);

  const [tab, setTab] = useState<ImportTab>('manual');
  const [manualText, setManualText] = useState('');
  const [pasteText, setPasteText] = useState('');
  const debouncedPaste = useDebouncedValue(pasteText, 300);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [encoding, setEncoding] = useState<EncodingChoice>('auto');
  const [csvHeaderChoice, setCsvHeaderChoice] = useState<CsvHeaderChoice>('auto');
  const [csvDelimiter, setCsvDelimiter] = useState<CsvDelimiterChoice>(',');
  const [userCsvColumn, setUserCsvColumn] = useState<number | undefined>(undefined);

  const [fileLoading, setFileLoading] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [fileWords, setFileWords] = useState<string[] | null>(null);
  const [csvPreview, setCsvPreview] = useState<WordImportCsvPreview | null>(null);
  const filePreviewSeqRef = useRef(0);

  const [importing, setImporting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const submittingRef = useRef(false);

  const [result, setResult] = useState<ActiveResultState | null>(null);
  const [candidateDetails, setCandidateDetails] = useState<Record<WordId, WordDetails>>({});
  const [selections, setSelections] = useState<Record<string, WordId>>({});
  const [resolvingAmbiguous, setResolvingAmbiguous] = useState(false);
  const [ambiguousError, setAmbiguousError] = useState<string | null>(null);

  const [visibleUnmatchedLimit, setVisibleUnmatchedLimit] = useState(RESULT_BATCH_SIZE);
  const [editingWordId, setEditingWordId] = useState<WordId | null>(null);
  const [editWordSpelling, setEditWordSpelling] = useState('');
  const [editTranslation, setEditTranslation] = useState('');
  const [editPhonetic, setEditPhonetic] = useState('');
  const [editDefinition, setEditDefinition] = useState('');
  const [editPartOfSpeech, setEditPartOfSpeech] = useState('');
  const [savingUnmatched, setSavingUnmatched] = useState(false);
  const [pendingDeleteItem, setPendingDeleteItem] = useState<UnmatchedEntry | null>(null);
  const [deletingUnmatched, setDeletingUnmatched] = useState(false);

  useEffect(() => {
    if (!bookId) {
      setBookNotFound(true);
      setBookLoading(false);
      return;
    }
    let alive = true;
    setBookLoading(true);
    setBookNotFound(false);
    void getWordbook(bookId).then(
      (found) => {
        if (!alive) return;
        if (!found) {
          setBookNotFound(true);
          setTargetBook(null);
        } else {
          setTargetBook(found);
        }
        setBookLoading(false);
      },
      (err: unknown) => {
        if (!alive) return;
        if (err instanceof WordbookError && err.code === 'wordbook-not-found') {
          setBookNotFound(true);
        }
        setBookLoading(false);
      },
    );
    return () => {
      alive = false;
    };
  }, [bookId]);

  const pastePreview = useMemo(() => {
    const raw = pasteText.trim() === '' ? '' : debouncedPaste;
    if (!raw.trim()) {
      return { words: [] as string[], error: null as string | null };
    }
    try {
      return {
        words: parseWordImport({ format: 'paste', text: raw }),
        error: null,
      };
    } catch (err: unknown) {
      return { words: [] as string[], error: describeError(err) };
    }
  }, [pasteText, debouncedPaste]);

  const selectedFileExt = selectedFile ? fileExtension(selectedFile.name) : '';

  useEffect(() => {
    const seq = ++filePreviewSeqRef.current;
    if (!selectedFile) {
      setFileLoading(false);
      setFileError(null);
      setFileWords(null);
      setCsvPreview(null);
      return;
    }

    const ext = fileExtension(selectedFile.name);
    const enc = toEncodingOption(encoding);
    setFileLoading(true);
    setFileError(null);

    if (ext === 'csv') {
      const options: WordImportFileOptions = {
        encoding: enc,
        csvDelimiter,
        csvHeader: toCsvHeaderOption(csvHeaderChoice),
        csvWordColumn: userCsvColumn,
      };
      void previewWordImportCsvFile(selectedFile, options).then(
        (preview) => {
          if (seq !== filePreviewSeqRef.current) return;
          setCsvPreview(preview);
          setFileWords(preview.words);
          setFileLoading(false);
        },
        (err: unknown) => {
          if (seq !== filePreviewSeqRef.current) return;
          setCsvPreview(null);
          setFileWords(null);
          setFileError(describeImportFileError(err, ext));
          setFileLoading(false);
        },
      );
      return;
    }

    void parseWordImportFile(selectedFile, { encoding: enc }).then(
      (words) => {
        if (seq !== filePreviewSeqRef.current) return;
        setCsvPreview(null);
        setFileWords(words);
        setFileLoading(false);
      },
      (err: unknown) => {
        if (seq !== filePreviewSeqRef.current) return;
        setCsvPreview(null);
        setFileWords(null);
        setFileError(describeImportFileError(err, ext));
        setFileLoading(false);
      },
    );
  }, [selectedFile, encoding, csvHeaderChoice, csvDelimiter, userCsvColumn]);

  // Load candidate details for ambiguous items
  useEffect(() => {
    if (!result || result.ambiguous.length === 0) return;
    const idsToLoad = new Set<WordId>();
    for (const group of result.ambiguous) {
      for (const id of group.wordIds) {
        if (!candidateDetails[id]) {
          idsToLoad.add(id);
        }
      }
    }
    if (idsToLoad.size === 0) return;

    let alive = true;
    void Promise.all(
      [...idsToLoad].map(async (id) => {
        const detail = await getWordDetails(id);
        return detail ? ([id, detail] as const) : null;
      }),
    ).then((loaded) => {
      if (!alive) return;
      setCandidateDetails((prev) => {
        const next = { ...prev };
        for (const pair of loaded) {
          if (pair) {
            next[pair[0]] = pair[1];
          }
        }
        return next;
      });
    });

    return () => {
      alive = false;
    };
  }, [result, candidateDetails]);

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const picked = event.target.files?.[0] ?? null;
    event.target.value = '';
    if (!picked) return;
    setSelectedFile(picked);
    setUserCsvColumn(undefined);
    setCsvHeaderChoice('auto');
    setCsvDelimiter(',');
    setSubmitError(null);
  };

  const activeCsvColumn = userCsvColumn ?? csvPreview?.selectedColumn ?? null;

  const canSubmit = useMemo(() => {
    if (importing || !targetBook) return false;
    if (tab === 'manual') {
      return manualText.trim().length > 0;
    }
    if (tab === 'paste') {
      if (!pasteText.trim() || pastePreview.error) return false;
      try {
        return parseWordImport({ format: 'paste', text: pasteText }).length > 0;
      } catch {
        return false;
      }
    }
    if (!selectedFile || fileLoading || Boolean(fileError)) return false;
    if (selectedFileExt === 'csv') {
      return (
        csvPreview !== null &&
        activeCsvColumn !== null &&
        fileWords !== null &&
        fileWords.length > 0
      );
    }
    return fileWords !== null && fileWords.length > 0;
  }, [
    importing,
    targetBook,
    tab,
    manualText,
    pasteText,
    pastePreview.error,
    selectedFile,
    fileLoading,
    fileError,
    selectedFileExt,
    csvPreview,
    activeCsvColumn,
    fileWords,
  ]);

  const previewCount = useMemo(() => {
    if (tab === 'manual') return manualText.trim() ? 1 : 0;
    if (tab === 'paste') return pastePreview.words.length;
    return fileWords?.length ?? 0;
  }, [tab, manualText, pastePreview.words.length, fileWords]);

  const handleImportSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!targetBook || submittingRef.current || !canSubmit) return;

    submittingRef.current = true;
    setImporting(true);
    setSubmitError(null);

    try {
      let importRes: WordImportResult;
      if (tab === 'manual') {
        importRes = await importWordInput(targetBook.id, {
          format: 'manual',
          text: manualText,
        });
      } else if (tab === 'paste') {
        importRes = await importWordInput(targetBook.id, {
          format: 'paste',
          text: pasteText,
        });
      } else {
        if (!selectedFile) return;
        const options: WordImportFileOptions = {
          encoding: toEncodingOption(encoding),
        };
        if (selectedFileExt === 'csv') {
          if (activeCsvColumn === null) {
            setSubmitError('无法自动确定单词列，请选择单词所在的列');
            return;
          }
          options.csvDelimiter = csvDelimiter;
          options.csvHeader = toCsvHeaderOption(csvHeaderChoice);
          options.csvWordColumn = activeCsvColumn;
        }
        importRes = await importWordFile(targetBook.id, selectedFile, options);
      }

      await refresh();
      setResult(buildResultState(importRes));
      setSelections({});
      setAmbiguousError(null);
      setEditingWordId(null);
      setVisibleUnmatchedLimit(RESULT_BATCH_SIZE);
    } catch (err: unknown) {
      setSubmitError(describeImportFileError(err, selectedFileExt));
    } finally {
      submittingRef.current = false;
      setImporting(false);
    }
  };

  const handleResolveAmbiguous = async () => {
    if (!targetBook || !result || resolvingAmbiguous) return;
    const chosenGroups = result.ambiguous.filter((group) => selections[group.input]);
    if (chosenGroups.length === 0) return;

    setResolvingAmbiguous(true);
    setAmbiguousError(null);
    const chosenMap = new Map<string, WordId>();
    const chosenInputs: string[] = [];
    for (const group of chosenGroups) {
      const picked = selections[group.input];
      if (picked) {
        chosenMap.set(group.input, picked);
        chosenInputs.push(group.input);
      }
    }

    try {
      const resolvedRes = await importWords(targetBook.id, chosenInputs, {
        selections: chosenMap,
      });
      await refresh();

      setResult((prev) => {
        if (!prev) return prev;
        const resolvedInputs = new Set(chosenInputs);
        const remainingAmbiguous = prev.ambiguous.filter((g) => !resolvedInputs.has(g.input));
        const existingUnmatchedIds = new Set(prev.unmatched.map((u) => u.wordId));
        const appendedUnmatched: UnmatchedEntry[] = [];
        for (const item of resolvedRes.items) {
          if (item.status === 'unmatched' && !existingUnmatchedIds.has(item.wordId)) {
            existingUnmatchedIds.add(item.wordId);
            appendedUnmatched.push({
              input: item.input,
              wordId: item.wordId,
              translation: '',
              edited: false,
            });
          }
        }
        return {
          counts: {
            total: prev.counts.total,
            added: prev.counts.added + resolvedRes.counts.added,
            matched: prev.counts.matched + resolvedRes.counts.matched,
            unmatched: prev.counts.unmatched + resolvedRes.counts.unmatched,
            duplicate: prev.counts.duplicate + resolvedRes.counts.duplicate,
            ambiguous: remainingAmbiguous.length,
          },
          ambiguous: remainingAmbiguous,
          unmatched: [...prev.unmatched, ...appendedUnmatched],
        };
      });

      setSelections((prev) => {
        const next = { ...prev };
        chosenInputs.forEach((key) => delete next[key]);
        return next;
      });
      showToast(`已处理 ${chosenInputs.length} 个歧义词`);
    } catch (err: unknown) {
      if (err instanceof WordImportError && err.code === 'invalid-selection') {
        const refreshedGroups: AmbiguousGroup[] = [];
        for (const group of result.ambiguous) {
          const lookup = await lookupWord(group.input);
          if (lookup.kind === 'ambiguous') {
            refreshedGroups.push({
              input: group.input,
              wordIds: lookup.candidates.map((c) => c.wordId),
            });
          } else if (lookup.kind === 'matched') {
            refreshedGroups.push({
              input: group.input,
              wordIds: [lookup.entry.wordId],
            });
          }
        }
        setResult((prev) => (prev ? { ...prev, ambiguous: refreshedGroups } : prev));
        setSelections({});
        setAmbiguousError('候选已变化，请重新选择');
      } else {
        setAmbiguousError(describeError(err));
      }
    } finally {
      setResolvingAmbiguous(false);
    }
  };

  const openUnmatchedEditor = async (entry: UnmatchedEntry) => {
    try {
      const details = await getWordDetails(entry.wordId);
      setEditingWordId(entry.wordId);
      setEditWordSpelling(details?.word ?? entry.input);
      setEditTranslation(details?.custom?.translation ?? entry.translation ?? '');
      setEditPhonetic(details?.custom?.phonetic ?? '');
      setEditDefinition(details?.custom?.definition ?? '');
      setEditPartOfSpeech(details?.custom?.partOfSpeech ?? '');
    } catch (err: unknown) {
      showToast(describeError(err));
    }
  };

  const handleSaveUnmatchedEdit = async (event: FormEvent) => {
    event.preventDefault();
    if (!editingWordId || !editWordSpelling || savingUnmatched) return;
    setSavingUnmatched(true);
    try {
      const saved = await saveCustomWord({
        word: editWordSpelling,
        translation: editTranslation,
        phonetic: editPhonetic,
        definition: editDefinition,
        partOfSpeech: editPartOfSpeech,
      });
      setResult((prev) =>
        prev
          ? {
              ...prev,
              unmatched: prev.unmatched.map((item) =>
                item.wordId === editingWordId
                  ? { ...item, translation: saved.translation, edited: true }
                  : item,
              ),
            }
          : prev,
      );
      setEditingWordId(null);
      showToast('已保存释义');
    } catch (err: unknown) {
      showToast(describeError(err));
    } finally {
      setSavingUnmatched(false);
    }
  };

  const handleConfirmDeleteUnmatched = async () => {
    if (!targetBook || !pendingDeleteItem || deletingUnmatched) return;
    setDeletingUnmatched(true);
    const item = pendingDeleteItem;
    try {
      await removeWordbookWords(targetBook.id, [item.wordId]);
      const latest = await getWordDetails(item.wordId);
      const custom = latest?.custom;
      const hasCustomContent = Boolean(
        custom &&
          (custom.translation.trim() ||
            custom.definition?.trim() ||
            custom.phonetic?.trim() ||
            custom.partOfSpeech?.trim()),
      );
      const hasNote = Boolean(latest?.note);

      if (!latest?.dictionary && !hasCustomContent && !hasNote) {
        try {
          await deleteCustomWord(item.wordId);
          showToast(`已删除未匹配词「${item.input}」`);
        } catch (err: unknown) {
          if (err instanceof DictionaryError && err.code === 'WORD_IN_USE') {
            showToast('已从本单词本移出；该词仍被其他单词本或记录使用，已保留词条');
          } else {
            throw err;
          }
        }
      } else {
        showToast('已从本单词本移出，已有释义或笔记已保留');
      }

      setResult((prev) =>
        prev
          ? {
              ...prev,
              counts: {
                ...prev.counts,
                added: Math.max(0, prev.counts.added - 1),
                unmatched: Math.max(0, prev.counts.unmatched - 1),
              },
              unmatched: prev.unmatched.filter((entry) => entry.wordId !== item.wordId),
            }
          : prev,
      );
      if (editingWordId === item.wordId) {
        setEditingWordId(null);
      }
      setPendingDeleteItem(null);
      await refresh();
    } catch (err: unknown) {
      showToast(describeError(err));
      setPendingDeleteItem(null);
    } finally {
      setDeletingUnmatched(false);
    }
  };

  const resetForMoreImport = () => {
    setResult(null);
    setManualText('');
    setPasteText('');
    setSelectedFile(null);
    setFileWords(null);
    setCsvPreview(null);
    setFileError(null);
    setSubmitError(null);
    setUserCsvColumn(undefined);
    setEditingWordId(null);
  };

  if (bookLoading) {
    return (
      <>
        <NavBar title="导入单词" fallbackPath="/books" />
        <div className={styles.page}>
          <div className={styles.loadingWrap}>
            <Spinner size={20} />
            <span>正在加载…</span>
          </div>
        </div>
      </>
    );
  }

  if (bookNotFound || !targetBook) {
    return (
      <>
        <NavBar title="导入单词" fallbackPath="/books" />
        <div className={styles.page}>
          <EmptyState
            icon="book"
            title="找不到目标单词本"
            actions={
              <Button variant="secondary" onClick={() => void navigate('/books', { replace: true })}>
                返回单词本列表
              </Button>
            }
          />
        </div>
      </>
    );
  }

  const chosenAmbiguousCount = result
    ? result.ambiguous.filter((group) => Boolean(selections[group.input])).length
    : 0;

  return (
    <>
      <NavBar title="导入单词" fallbackPath={bookPath(targetBook.id)} />

      <div className={styles.page}>
        <button
          type="button"
          className={styles.targetBtn}
          disabled={importing}
          aria-label={`选择目标单词本，当前为 ${targetBook.name}`}
          onClick={() => setPickerOpen(true)}
        >
          <span className={styles.targetLeft}>
            <span className={styles.targetLabel}>导入到</span>
            <span className={styles.targetName}>{targetBook.name}</span>
          </span>
          <Icon name="chevronDown" size={18} />
        </button>

        {!view.checking && !view.localReady && (
          <InlineMessage tone="warning">
            离线词典尚未就绪，导入的单词会暂记为未匹配，待词典完成后自动匹配。
          </InlineMessage>
        )}

        {result ? (
          <>
            <Card className={styles.form}>
              <h2 className={styles.sectionTitle}>导入结果</h2>
              <div className={styles.summaryGrid}>
                <div className={styles.summaryBox}>
                  <span className={styles.summaryValue}>{formatCount(result.counts.added)}</span>
                  <span className={styles.summaryLabel}>成功加入</span>
                  <span className={styles.summarySub}>
                    其中 {formatCount(result.counts.matched)} 个匹配词典
                  </span>
                </div>
                <div className={styles.summaryBox}>
                  <span className={styles.summaryValue}>
                    {formatCount(result.counts.duplicate)}
                  </span>
                  <span className={styles.summaryLabel}>重复跳过</span>
                </div>
                <div className={styles.summaryBox}>
                  <span className={styles.summaryValue}>
                    {formatCount(result.counts.unmatched)}
                  </span>
                  <span className={styles.summaryLabel}>未匹配词典</span>
                </div>
                <div className={styles.summaryBox}>
                  <span className={styles.summaryValue}>
                    {formatCount(result.counts.ambiguous)}
                  </span>
                  <span className={styles.summaryLabel}>待选择歧义</span>
                </div>
              </div>

              <div className={styles.resultActions}>
                <Button onClick={() => void navigate(bookPath(targetBook.id))}>
                  查看单词本
                </Button>
                <Button variant="secondary" onClick={resetForMoreImport}>
                  继续导入
                </Button>
              </div>
            </Card>

            {result.ambiguous.length > 0 && (
              <Card className={styles.form}>
                <h2 className={styles.sectionTitle}>
                  待选择的大小写歧义（{result.ambiguous.length}）
                </h2>
                <p className={styles.previewMeta}>
                  以下输入存在多个大小写不同的词条，请逐项选择后加入：
                </p>
                {ambiguousError && <InlineMessage tone="error">{ambiguousError}</InlineMessage>}

                <div className={styles.itemList}>
                  {result.ambiguous.map((group) => (
                    <div key={group.input} className={styles.itemBox}>
                      <span className={styles.itemWord}>输入：{group.input}</span>
                      <div className={styles.radioList} role="radiogroup" aria-label={`选择 ${group.input} 的词条`}>
                        {group.wordIds.map((candidateId) => {
                          const detail = candidateDetails[candidateId];
                          const checked = selections[group.input] === candidateId;
                          return (
                            <label key={candidateId} className={styles.radioOption}>
                              <input
                                type="radio"
                                name={`ambiguous-${group.input}`}
                                checked={checked}
                                disabled={resolvingAmbiguous}
                                onChange={() =>
                                  setSelections((prev) => ({
                                    ...prev,
                                    [group.input]: candidateId,
                                  }))
                                }
                              />
                              <span className={styles.radioContent}>
                                <span className={styles.radioWord}>
                                  <span>{detail?.word ?? candidateId.replace(/^word:v1:/, '')}</span>
                                  {detail?.custom && <Tag tone="primary">自定义</Tag>}
                                </span>
                                {detail && briefTranslation(detail) && (
                                  <span className={styles.radioMeaning}>
                                    {briefTranslation(detail)}
                                  </span>
                                )}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>

                <Button
                  fullWidth
                  busy={resolvingAmbiguous}
                  disabled={chosenAmbiguousCount === 0}
                  onClick={() => void handleResolveAmbiguous()}
                >
                  加入所选（{chosenAmbiguousCount}）
                </Button>
              </Card>
            )}

            {result.unmatched.length > 0 && (
              <Card className={styles.form}>
                <h2 className={styles.sectionTitle}>
                  未匹配词条（{result.unmatched.length}）
                </h2>
                <p className={styles.previewMeta}>
                  以下单词未在内置词典中收录，可补充自定义释义或移出：
                </p>

                <div className={styles.itemList}>
                  {result.unmatched.slice(0, visibleUnmatchedLimit).map((entry) => {
                    const isEditing = editingWordId === entry.wordId;
                    return (
                      <div key={entry.wordId} className={styles.itemBox}>
                        <div className={styles.itemHead}>
                          <div>
                            <span className={styles.itemWord}>{entry.input}</span>
                            {entry.edited && (
                              <span style={{ marginLeft: 8 }}>
                                <Tag tone="primary">已补充释义</Tag>
                              </span>
                            )}
                            {entry.translation && (
                              <p className={styles.radioMeaning}>{entry.translation}</p>
                            )}
                          </div>
                          <div className={styles.itemBtns}>
                            <Button
                              variant="secondary"
                              compact
                              onClick={() => {
                                if (isEditing) {
                                  setEditingWordId(null);
                                } else {
                                  void openUnmatchedEditor(entry);
                                }
                              }}
                            >
                              {isEditing ? '收起' : '编辑释义'}
                            </Button>
                            <Button
                              variant="dangerTint"
                              compact
                              onClick={() => setPendingDeleteItem(entry)}
                            >
                              删除
                            </Button>
                          </div>
                        </div>

                        {isEditing && (
                          <form
                            className={styles.inlineEditor}
                            onSubmit={(e) => void handleSaveUnmatchedEdit(e)}
                          >
                            <TextArea
                              label="中文释义"
                              placeholder="输入中文释义"
                              value={editTranslation}
                              onChange={(e) => setEditTranslation(e.target.value)}
                              disabled={savingUnmatched}
                            />
                            <TextField
                              label="音标（选填）"
                              placeholder="例如：ə'bændən"
                              value={editPhonetic}
                              onChange={(e) => setEditPhonetic(e.target.value)}
                              disabled={savingUnmatched}
                            />
                            <TextArea
                              label="英文释义（选填）"
                              placeholder="输入英文解释"
                              value={editDefinition}
                              onChange={(e) => setEditDefinition(e.target.value)}
                              disabled={savingUnmatched}
                            />
                            <div className={styles.itemBtns}>
                              <Button type="submit" compact busy={savingUnmatched}>
                                保存释义
                              </Button>
                              <Button
                                variant="secondary"
                                compact
                                disabled={savingUnmatched}
                                onClick={() => setEditingWordId(null)}
                              >
                                取消
                              </Button>
                            </div>
                          </form>
                        )}
                      </div>
                    );
                  })}
                </div>

                {result.unmatched.length > visibleUnmatchedLimit && (
                  <Button
                    variant="secondary"
                    onClick={() => setVisibleUnmatchedLimit((n) => n + RESULT_BATCH_SIZE)}
                  >
                    显示更多（已显示 {visibleUnmatchedLimit} / {result.unmatched.length}）
                  </Button>
                )}
              </Card>
            )}
          </>
        ) : (
          <>
            <SegmentedControl
              aria-label="选择导入方式"
              options={IMPORT_TABS}
              value={tab}
              disabled={importing}
              onChange={(nextTab) => {
                setTab(nextTab);
                setSubmitError(null);
              }}
            />

            {submitError && <InlineMessage tone="error">{submitError}</InlineMessage>}

            <Card>
              <form className={styles.form} onSubmit={(e) => void handleImportSubmit(e)}>
                {tab === 'manual' && (
                  <TextField
                    label="单词"
                    placeholder="输入一个英文单词或词组"
                    value={manualText}
                    onChange={(e) => {
                      setManualText(e.target.value);
                      if (submitError) setSubmitError(null);
                    }}
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                    disabled={importing}
                  />
                )}

                {tab === 'paste' && (
                  <>
                    <TextArea
                      label="粘贴单词列表"
                      placeholder="粘贴多个单词，例如每行一个或用空格、逗号分隔"
                      hint="支持换行、空格、逗号、分号分隔"
                      value={pasteText}
                      onChange={(e) => {
                        setPasteText(e.target.value);
                        if (submitError) setSubmitError(null);
                      }}
                      rows={6}
                      disabled={importing}
                    />
                    {pastePreview.error ? (
                      <InlineMessage tone="error">{pastePreview.error}</InlineMessage>
                    ) : pasteText.trim() ? (
                      <p className={styles.previewMeta}>
                        {pastePreview.words.length > 0
                          ? `识别到 ${formatCount(pastePreview.words.length)} 个单词`
                          : '没有识别到单词'}
                      </p>
                    ) : null}
                  </>
                )}

                {tab === 'file' && (
                  <>
                    <div className={styles.filePickerBox}>
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept=".txt,.csv,.json"
                        aria-label="选择导入文件"
                        className={styles.fileInputHidden}
                        disabled={importing}
                        onChange={handleFileChange}
                      />
                      <Button
                        variant="secondary"
                        fullWidth
                        disabled={importing}
                        onClick={() => fileInputRef.current?.click()}
                      >
                        {selectedFile ? '重新选择 TXT / CSV / JSON 文件' : '选择 TXT / CSV / JSON 文件'}
                      </Button>
                      <p className={styles.previewMeta}>
                        不支持 XLSX；Excel 表格请先另存为 CSV 后导入。
                      </p>
                    </div>

                    {selectedFile && (
                      <div className={styles.fileSelected}>
                        <span className={styles.fileName}>{selectedFile.name}</span>
                        <span>{(selectedFile.size / 1024).toFixed(1)} KB</span>
                      </div>
                    )}

                    <div className={styles.fieldGroup}>
                      <label htmlFor="import-encoding" className={styles.fieldLabel}>
                        文件编码
                      </label>
                      <select
                        id="import-encoding"
                        className={styles.select}
                        value={encoding}
                        disabled={importing}
                        onChange={(e) => setEncoding(e.target.value as EncodingChoice)}
                      >
                        <option value="auto">自动（UTF-8，自动识别 UTF-16 BOM）</option>
                        <option value="gb18030">GB18030（旧版 Excel 中文 CSV）</option>
                        <option value="utf-16le">UTF-16LE</option>
                        <option value="utf-16be">UTF-16BE</option>
                      </select>
                    </div>

                    {selectedFile && selectedFileExt === 'csv' && (
                      <>
                        <div className={styles.fieldGroup}>
                          <span className={styles.fieldLabel}>表头设置</span>
                          <SegmentedControl
                            aria-label="CSV 表头设置"
                            options={CSV_HEADER_OPTIONS}
                            value={csvHeaderChoice}
                            disabled={importing}
                            onChange={(next) => {
                              setCsvHeaderChoice(next);
                              setUserCsvColumn(undefined);
                            }}
                          />
                        </div>

                        <div className={styles.fieldGroup}>
                          <span className={styles.fieldLabel}>列分隔符</span>
                          <SegmentedControl
                            aria-label="CSV 分隔符"
                            options={CSV_DELIMITER_OPTIONS}
                            value={csvDelimiter}
                            disabled={importing}
                            onChange={(next) => {
                              setCsvDelimiter(next);
                              setUserCsvColumn(undefined);
                            }}
                          />
                        </div>
                      </>
                    )}

                    {fileLoading && (
                      <div className={styles.loadingWrap}>
                        <Spinner size={18} />
                        <span>正在解析文件…</span>
                      </div>
                    )}

                    {!fileLoading && fileError && (
                      <InlineMessage tone="error">{fileError}</InlineMessage>
                    )}

                    {!fileLoading && !fileError && selectedFile && selectedFileExt === 'csv' && csvPreview && (
                      <>
                        {csvPreview.columns.length > 0 && (
                          <div className={styles.fieldGroup}>
                            <span className={styles.fieldLabel}>选择单词所在列</span>
                            <div
                              className={styles.columnChips}
                              role="radiogroup"
                              aria-label="单词所在列"
                            >
                              {csvPreview.columns.map((col) => {
                                const selected = activeCsvColumn === col.index;
                                const label = col.header ?? `第 ${col.index + 1} 列`;
                                return (
                                  <button
                                    key={col.index}
                                    type="button"
                                    role="radio"
                                    aria-checked={selected}
                                    disabled={importing}
                                    className={[
                                      styles.columnChip,
                                      selected ? styles.columnChipActive : '',
                                    ]
                                      .filter(Boolean)
                                      .join(' ')}
                                    onClick={() => setUserCsvColumn(col.index)}
                                  >
                                    {label}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}

                        {activeCsvColumn === null && csvPreview.columns.length > 1 && (
                          <InlineMessage tone="warning">
                            无法自动确定单词列，请选择单词所在的列后再导入。
                          </InlineMessage>
                        )}

                        {csvPreview.sampleRows.length > 0 && (
                          <div className={styles.tableScroll}>
                            <table className={styles.table} aria-label="CSV 数据预览">
                              <thead>
                                <tr>
                                  {csvPreview.columns.map((col) => (
                                    <th
                                      key={col.index}
                                      className={
                                        activeCsvColumn === col.index ? styles.colSelected : undefined
                                      }
                                    >
                                      {col.header ?? `第 ${col.index + 1} 列`}
                                    </th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody>
                                {csvPreview.sampleRows.map((row, rowIndex) => (
                                  <tr key={rowIndex}>
                                    {csvPreview.columns.map((col) => (
                                      <td
                                        key={col.index}
                                        className={
                                          activeCsvColumn === col.index
                                            ? styles.colSelected
                                            : undefined
                                        }
                                      >
                                        {row[col.index] ?? ''}
                                      </td>
                                    ))}
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}

                        <p className={styles.previewMeta}>
                          共 {formatCount(csvPreview.rowCount)} 行数据
                          {fileWords !== null
                            ? fileWords.length > 0
                              ? ` · 识别到 ${formatCount(fileWords.length)} 个单词`
                              : ' · 没有识别到单词'
                            : ''}
                        </p>
                      </>
                    )}

                    {!fileLoading &&
                      !fileError &&
                      selectedFile &&
                      selectedFileExt !== 'csv' &&
                      fileWords !== null && (
                        <>
                          <p className={styles.previewMeta}>
                            {fileWords.length > 0
                              ? `识别到 ${formatCount(fileWords.length)} 个单词`
                              : '没有识别到单词'}
                          </p>
                          {fileWords.length > 0 && (
                            <div className={styles.previewChips}>
                              {fileWords.slice(0, 10).map((w, i) => (
                                <span key={`${i}-${w}`} className={styles.previewChip}>
                                  {w}
                                </span>
                              ))}
                              {fileWords.length > 10 && (
                                <span className={styles.previewChip}>
                                  等 {formatCount(fileWords.length)} 个
                                </span>
                              )}
                            </div>
                          )}
                        </>
                      )}
                  </>
                )}

                <Button
                  type="submit"
                  fullWidth
                  busy={importing}
                  disabled={!canSubmit}
                >
                  {importing
                    ? previewCount > 0
                      ? `正在导入 ${formatCount(previewCount)} 个单词…`
                      : '正在导入…'
                    : '开始导入'}
                </Button>
              </form>
            </Card>
          </>
        )}
      </div>

      <WordbookPicker
        open={pickerOpen}
        title="选择导入目标单词本"
        selectedId={targetBook.id}
        onSelect={(picked) => {
          setTargetBook(picked);
          void navigate(bookImportPath(picked.id), { replace: true });
        }}
        onClose={() => setPickerOpen(false)}
      />

      <ConfirmDialog
        open={pendingDeleteItem !== null}
        title={pendingDeleteItem ? `删除未匹配词「${pendingDeleteItem.input}」？` : ''}
        description={`将从「${targetBook.name}」移出该词；若该词没有自定义释义、笔记或其他引用，也将同时清理空白占位。`}
        confirmLabel="删除"
        danger
        busy={deletingUnmatched}
        onConfirm={() => void handleConfirmDeleteUnmatched()}
        onCancel={() => setPendingDeleteItem(null)}
      />
    </>
  );
}
