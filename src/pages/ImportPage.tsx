import { useDataGeneration } from '../hooks/useDataGeneration';
import { trackAppWrite } from '../lib/app-writes';
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import { Link, useNavigate, useParams } from 'react-router';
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
import { Sheet } from '../components/Sheet';
import { Spinner } from '../components/Spinner';
import { Tag } from '../components/Tag';
import { TextArea, TextField } from '../components/TextField';
import { useToast } from '../components/Toast';
import { WordbookPicker } from '../components/WordbookPicker';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { useDictionaryStatus } from '../hooks/useDictionaryStatus';
import { useNavigationGuard } from '../hooks/useNavigationGuard';
import { useWordbooks } from '../hooks/useWordbooks';
import { getWordSpelling } from '../lib/word-identity';
import {
  getWordDetails,
  lookupWord,
  saveCustomWord,
  type WordDetails,
} from '../services/dictionary';
import { previewImportDraft } from '../services/import-draft-preview';
import {
  importWordFile,
  importWordInput,
  importWords,
  parseWordImport,
  parseWordImportFile,
  previewWordImportCsvFile,
  removeUnmatchedImportWord,
  WordImportError,
  type WordImportCsvPreview,
  type WordImportFileOptions,
  type WordImportResult,
} from '../services/word-import';
import { getWordbook } from '../services/wordbooks';
import { DataGenerationError, getDataGeneration, type DataGeneration } from '../services/data-generation';
import type { CustomWord, Wordbook, WordbookId, WordId } from '../types';
import styles from './ImportPage.module.css';

type ImportTab = 'manual' | 'paste' | 'file';
type EncodingChoice = 'auto' | 'gb18030' | 'utf-16le' | 'utf-16be';
type CsvHeaderChoice = 'auto' | 'yes' | 'no';
type CsvDelimiterChoice = ',' | ';' | '\t';

interface AmbiguousGroup {
  input: string;
  wordIds: WordId[];
  count: number;
}

interface UnmatchedEntry {
  input: string;
  wordId: WordId;
  translation: string;
  edited: boolean;
  hasExistingCustom: boolean;
}

interface ActiveResultState {
  bookId: WordbookId;
  bookName: string;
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

function groupAmbiguousItems(items: WordImportResult['items']): AmbiguousGroup[] {
  const groups = new Map<string, AmbiguousGroup>();
  for (const item of items) {
    if (item.status !== 'ambiguous') continue;
    const group = groups.get(item.input);
    if (group) {
      group.count += 1;
    } else {
      groups.set(item.input, { input: item.input, wordIds: item.wordIds, count: 1 });
    }
  }
  return [...groups.values()];
}

function buildResultState(res: WordImportResult, book: Wordbook): ActiveResultState {
  const unmatchedMap = new Map<WordId, UnmatchedEntry>();

  for (const item of res.items) {
    if (item.status === 'unmatched') {
      if (!unmatchedMap.has(item.wordId)) {
        unmatchedMap.set(item.wordId, {
          input: item.input,
          wordId: item.wordId,
          translation: '',
          edited: false,
          hasExistingCustom: false,
        });
      }
    }
  }

  return {
    bookId: book.id,
    bookName: book.name,
    counts: { ...res.counts },
    ambiguous: groupAmbiguousItems(res.items),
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

type CreatedTarget = { book: Wordbook; generation: DataGeneration };
type DraftCheck = { requestKey: string; bookId: WordbookId; tab: ImportTab; input: string | string[] };

// Parsing is independent of the destination. Only re-evaluate membership when
// recovering a draft. The import transaction still decides the final counts.
async function checkDraftWords(
  { input, tab, bookId }: DraftCheck,
  generation: DataGeneration,
  signal: AbortSignal,
): Promise<string> {
  const words = typeof input === 'string'
    ? parseWordImport({ format: tab === 'paste' ? 'paste' : 'manual', text: input })
    : input;
  const preview = await previewImportDraft(bookId, words, {
    expectedGeneration: generation,
    signal,
  });
  return `可新增 ${preview.addableCount} 个单词，目标已有 ${preview.existingCount} 个` +
    (preview.ambiguousUniqueCount ? `，另有 ${preview.ambiguousUniqueCount} 个待确认拼写` : '');
}

type DraftPreviewState =
  | { status: 'loading' }
  | { status: 'ready'; summary: string }
  | { status: 'restored'; message: string }
  | { status: 'error'; message: string };

// A long list or an invalid draft must not prevent returning to the editor.
function RecoveredDraftPreview({ draft }: { draft: DraftCheck }) {
  const generation = useDataGeneration();
  const [retryNonce, setRetryNonce] = useState(0);
  const [state, setState] = useState<DraftPreviewState>({ status: 'loading' });
  const activeTokenRef = useRef<symbol | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;

  useEffect(() => {
    const currentDraft = draftRef.current;
    const token = Symbol('draft-check');
    const controller = new AbortController();
    activeTokenRef.current = token;
    const isCurrent = () => activeTokenRef.current === token;
    setState({ status: 'loading' });

    void checkDraftWords(currentDraft, generation, controller.signal).then(
      (text) => {
        if (!isCurrent()) return;
        setState({ status: 'ready', summary: text });
      },
      (error: unknown) => {
        if (!isCurrent()) return;
        if (error instanceof DataGenerationError && error.code === 'generation-changed') {
          setState({ status: 'restored', message: error.message });
          return;
        }
        setState({
          status: 'error',
          message: error instanceof DataGenerationError
            ? error.message
            : '暂时无法核对目标词本中的重复词，请检查草稿。',
        });
      },
    ).finally(() => {
      if (activeTokenRef.current === token) {
        activeTokenRef.current = null;
      }
    });

    return () => {
      controller.abort();
      if (activeTokenRef.current === token) {
        activeTokenRef.current = null;
      }
    };
  }, [draft.requestKey, generation, retryNonce]);

  if (state.status === 'loading') {
    return <p role="status" className={styles.previewMeta}>正在核对目标词本…</p>;
  }
  if (state.status === 'ready') {
    return <p role="status" className={styles.previewMeta}>{state.summary}</p>;
  }
  if (state.status === 'restored') {
    return (
      <div className={styles.draftNotice}>
        <InlineMessage tone="error">{state.message}</InlineMessage>
        <Link to="/books" target="_blank" rel="noopener noreferrer" className={styles.draftLink}>
          在新页面重新打开单词本
        </Link>
      </div>
    );
  }
  return (
    <div className={styles.draftNotice}>
      <p role="status" className={styles.previewMeta}>{state.message}</p>
      <Button
        variant="secondary"
        compact
        onClick={() => setRetryNonce((n) => n + 1)}
      >
        重新核对
      </Button>
    </div>
  );
}

type TargetRecovery = CreatedTarget & {
  problem: 'list' | 'unverified' | 'unavailable' | 'selection' | 'missing' | 'restored';
};

const targetMessages = {
  list: '刷新词本列表失败，请重新核对，无需重复创建。',
  unverified: '暂时无法核对当前数据，请重新核对，无需重复创建。',
  unavailable: '当前数据代次暂不可用，无法确认词本是否仍在，请重新核对，无需重复创建。',
  selection: '暂时无法选择该目标，请重新核对，无需重复创建。',
  missing: '该目标词本已不存在，请选择其他词本。',
  restored: '数据已恢复，先前创建的词本可能已被覆盖。请重新打开单词本核对。',
};

export function ImportPage() {
  const generation = useDataGeneration();
  const { bookId } = useParams();
  const navigate = useNavigate();
  const { view } = useDictionaryStatus();
  const { refresh } = useWordbooks();
  const { showToast } = useToast();

  const [targetBook, setTargetBook] = useState<Wordbook | null>(null);
  const [lastValidBook, setLastValidBook] = useState<Wordbook | null>(null);
  const [bookLoading, setBookLoading] = useState(true);
  const [bookLoadError, setBookLoadError] = useState<string | null>(null);
  const [pickerEpoch, setPickerEpoch] = useState<number | null>(null);
  const [recovery, setRecovery] = useState<TargetRecovery | null>(null);
  const [checkingTarget, setCheckingTarget] = useState(false);
  const [lostTarget, setLostTarget] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [draftRestored, setDraftRestored] = useState(false);
  const draftRestoredRef = useRef(false);
  draftRestoredRef.current = draftRestored;
  const [draftCheckEnabled, setDraftCheckEnabled] = useState(false);
  const prepared = useRef<{ book: Wordbook; checkDraft: boolean } | null>(null);

  const [tab, setTab] = useState<ImportTab>('manual');
  const [manualText, setManualText] = useState('');
  const [pasteText, setPasteText] = useState('');
  const debouncedPaste = useDebouncedValue(pasteText, 300);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const selectedFileRef = useRef<File | null>(null);
  selectedFileRef.current = selectedFile;
  const [encoding, setEncoding] = useState<EncodingChoice>('auto');
  const [csvHeaderChoice, setCsvHeaderChoice] = useState<CsvHeaderChoice>('auto');
  const [csvDelimiter, setCsvDelimiter] = useState<CsvDelimiterChoice>(',');
  const [userCsvColumn, setUserCsvColumn] = useState<number | undefined>(undefined);

  const [fileLoading, setFileLoading] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [fileWords, setFileWords] = useState<string[] | null>(null);
  const [fileWordsSeq, setFileWordsSeq] = useState(0);
  const [fileParseToken, setFileParseToken] = useState(0);
  const [csvPreview, setCsvPreview] = useState<WordImportCsvPreview | null>(null);
  const filePreviewSeqRef = useRef(0);

  const [importing, setImporting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const operationLockRef = useRef<symbol | null>(null);

  const [result, setResult] = useState<ActiveResultState | null>(null);
  const [candidateDetails, setCandidateDetails] = useState<Record<WordId, WordDetails>>({});
  const [selections, setSelections] = useState(new Map<string, WordId | null>());
  const [resolvingAmbiguous, setResolvingAmbiguous] = useState(false);
  const [ambiguousError, setAmbiguousError] = useState<string | null>(null);

  const [visibleUnmatchedLimit, setVisibleUnmatchedLimit] = useState(RESULT_BATCH_SIZE);
  const [openingEditorId, setOpeningEditorId] = useState<WordId | null>(null);
  const [editingWordId, setEditingWordId] = useState<WordId | null>(null);
  const [editTranslation, setEditTranslation] = useState('');
  const [editPhonetic, setEditPhonetic] = useState('');
  const [editDefinition, setEditDefinition] = useState('');
  const [editPartOfSpeech, setEditPartOfSpeech] = useState('');
  const [editSnapshot, setEditSnapshot] = useState<CustomWord | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [savingUnmatched, setSavingUnmatched] = useState(false);
  const [pendingDeleteItem, setPendingDeleteItem] = useState<UnmatchedEntry | null>(null);
  const [deletingUnmatched, setDeletingUnmatched] = useState(false);
  const hydratedUnmatchedRef = useRef<Set<WordId>>(new Set());

  const aliveRef = useRef(true);
  const pageEpochRef = useRef(0);

  const hasManualDraft = manualText.trim().length > 0;
  const hasPasteDraft = pasteText.trim().length > 0;
  const hasFileDraft = selectedFile !== null;
  const hasInputDraft = hasManualDraft || hasPasteDraft || hasFileDraft;
  const hasPendingAmbiguous = result !== null && result.ambiguous.length > 0;
  const inRestoreTerminal = draftRestored || recovery?.problem === 'restored';
  // Keep valid uncommitted drafts protected regardless of target loading/failure/missing state
  // and across multi-tab imports when other tabs still hold uncommitted content.
  const hasProtectableDraft = !inRestoreTerminal && (hasInputDraft || hasPendingAmbiguous);

  const leaveGuard = useNavigationGuard({
    when: hasProtectableDraft,
    shouldBlock: ({ nextPathname }) => {
      if (!hasPendingAmbiguous && nextPathname && /^\/books\/[^/]+\/import\/?$/.test(nextPathname)) {
        return false;
      }
      return true;
    },
  });

  const leaveGuardDialog = (
    <ConfirmDialog
      open={leaveGuard.blocked && !inRestoreTerminal}
      title="尚有未导入的内容"
      description="离开后，当前输入、文件解析设置及歧义选择将丢失。"
      cancelLabel="继续编辑"
      confirmLabel="放弃并离开"
      danger
      onCancel={leaveGuard.cancel}
      onConfirm={leaveGuard.proceed}
    />
  );

  useLayoutEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  useLayoutEffect(() => {
    pageEpochRef.current += 1;
    operationLockRef.current = null;
    hydratedUnmatchedRef.current = new Set();

    setImporting(false);
    setSubmitError(null);
    setResult(null);
    setSelections(new Map());
    setResolvingAmbiguous(false);
    setAmbiguousError(null);
    setOpeningEditorId(null);
    setEditingWordId(null);
    setSavingUnmatched(false);
    setPendingDeleteItem(null);
    setDeletingUnmatched(false);
    setPickerEpoch(null);
    setRecovery(null);
    setCheckingTarget(false);
    setLostTarget(false);
    if (!draftRestoredRef.current) {
      setDraftRestored(false);
    }
    setDraftError(null);
    const loaded = prepared.current;
    prepared.current = null;
    if (loaded && loaded.book.id === bookId) {
      setTargetBook(loaded.book);
      setLastValidBook(loaded.book);
      setBookLoadError(null);
      setBookLoading(false);
      if (loaded.checkDraft) setDraftCheckEnabled(true);
      return;
    }
    setTargetBook(null);
    setBookLoadError(null);

    if (!bookId) {
      setBookLoading(false);
      return;
    }
    const epoch = pageEpochRef.current;
    let alive = true;
    setBookLoading(true);
    void getWordbook(bookId).then(
      (found) => {
        if (!alive || !aliveRef.current || epoch !== pageEpochRef.current) return;
        setTargetBook(found);
        if (found) setLastValidBook(found);
        setBookLoading(false);
      },
      (err: unknown) => {
        if (!alive || !aliveRef.current || epoch !== pageEpochRef.current) return;
        if (err instanceof DataGenerationError && err.code === 'generation-changed') {
          setDraftRestored(true);
        }
        setBookLoadError(describeError(err));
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
    setFileWords(null);
    setCsvPreview(null);

    if (ext === 'csv') {
      const options: WordImportFileOptions = {
        encoding: enc,
        csvDelimiter,
        csvHeader: toCsvHeaderOption(csvHeaderChoice),
        csvWordColumn: userCsvColumn,
      };
      void previewWordImportCsvFile(selectedFile, options).then(
        (preview) => {
          if (seq !== filePreviewSeqRef.current || !aliveRef.current) return;
          setCsvPreview(preview);
          setFileWords(preview.words);
          setFileWordsSeq(seq);
          setFileLoading(false);
        },
        (err: unknown) => {
          if (seq !== filePreviewSeqRef.current || !aliveRef.current) return;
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
        if (seq !== filePreviewSeqRef.current || !aliveRef.current) return;
        setCsvPreview(null);
        setFileWords(words);
        setFileWordsSeq(seq);
        setFileLoading(false);
      },
      (err: unknown) => {
        if (seq !== filePreviewSeqRef.current || !aliveRef.current) return;
        setCsvPreview(null);
        setFileWords(null);
        setFileError(describeImportFileError(err, ext));
        setFileLoading(false);
      },
    );
  }, [selectedFile, encoding, csvHeaderChoice, csvDelimiter, userCsvColumn, fileParseToken]);

  const ambiguousGroups = result?.ambiguous;
  useEffect(() => {
    setCandidateDetails({});
    if (!ambiguousGroups?.length) return;
    const idsToLoad = new Set(ambiguousGroups.flatMap((group) => group.wordIds));
    let alive = true;
    void Promise.allSettled(
      [...idsToLoad].map(async (id) => {
        const detail = await getWordDetails(id);
        return detail ? ([id, detail] as const) : null;
      }),
    ).then((loaded) => {
      if (!alive) return;
      setCandidateDetails(Object.fromEntries(loaded.flatMap((item) =>
        item.status === 'fulfilled' && item.value ? [item.value] : [],
      )));
    });

    return () => {
      alive = false;
    };
  }, [ambiguousGroups, view.activeVersion]);

  // Hydrate existing personal translations for unmatched items so pre-existing custom words show their saved meaning
  useEffect(() => {
    if (!result || result.unmatched.length === 0) return;
    const pendingIds = result.unmatched
      .slice(0, visibleUnmatchedLimit)
      .filter((entry) => !entry.edited && !hydratedUnmatchedRef.current.has(entry.wordId))
      .map((entry) => entry.wordId);
    if (pendingIds.length === 0) return;

    const epoch = pageEpochRef.current;
    const boundBookId = result.bookId;
    let alive = true;

    void Promise.all(
      pendingIds.map(async (id) => {
        try {
          const detail = await getWordDetails(id);
          return detail ? ([id, detail] as const) : null;
        } catch {
          return null;
        }
      }),
    ).then((loaded) => {
      if (!alive || !aliveRef.current || epoch !== pageEpochRef.current) return;
      pendingIds.forEach((id) => hydratedUnmatchedRef.current.add(id));
      const customMap = new Map<WordId, { translation: string; hasExisting: boolean }>();
      for (const pair of loaded) {
        if (!pair) continue;
        const custom = pair[1].custom;
        const hasExisting = Boolean(
          custom &&
            (custom.translation.trim() ||
              custom.definition?.trim() ||
              custom.phonetic?.trim() ||
              custom.partOfSpeech?.trim()),
        );
        if (hasExisting && custom) {
          customMap.set(pair[0], {
            translation: custom.translation,
            hasExisting: true,
          });
        }
      }
      if (customMap.size === 0) return;

      setResult((prev) => {
        if (!prev || prev.bookId !== boundBookId) return prev;
        return {
          ...prev,
          unmatched: prev.unmatched.map((item) => {
            if (item.edited) return item;
            const found = customMap.get(item.wordId);
            if (!found) return item;
            return {
              ...item,
              translation: found.translation,
              hasExistingCustom: found.hasExisting,
            };
          }),
        };
      });
    });

    return () => {
      alive = false;
    };
  }, [result, visibleUnmatchedLimit]);

  const invalidateFilePreview = (loading: boolean) => {
    filePreviewSeqRef.current += 1;
    setFileLoading(loading);
    setFileWords(null);
    setCsvPreview(null);
    setFileError(null);
    setSubmitError(null);
    setFileParseToken((n) => n + 1);
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const picked = event.target.files?.[0] ?? null;
    event.target.value = '';
    if (!picked) return;
    setSelectedFile(picked);
    setUserCsvColumn(undefined);
    setCsvHeaderChoice('auto');
    setCsvDelimiter(',');
    invalidateFilePreview(true);
  };

  const handleClearFile = () => {
    if (importing) return;
    setSelectedFile(null);
    setUserCsvColumn(undefined);
    setCsvHeaderChoice('auto');
    setCsvDelimiter(',');
    invalidateFilePreview(false);
  };

  const activeCsvColumn = userCsvColumn ?? csvPreview?.selectedColumn ?? null;

  const canSubmit = useMemo(() => {
    if (importing || !targetBook || targetBook.id !== bookId) return false;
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
    bookId,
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

  const unmatchedBusy = openingEditorId !== null || savingUnmatched || deletingUnmatched;
  const anyAsyncBusy = importing || resolvingAmbiguous || unmatchedBusy;

  const handleImportSubmit = trackAppWrite(async (event: FormEvent) => {
    event.preventDefault();
    if (!targetBook || lostTarget || operationLockRef.current !== null || !canSubmit) return;

    const boundBook = targetBook;
    const submittedTab = tab;
    const submittedManual = manualText;
    const submittedPaste = pasteText;
    const submittedFile = selectedFile;
    const epoch = pageEpochRef.current;
    const token = Symbol('import-submit');
    operationLockRef.current = token;
    setImporting(true);
    setSubmitError(null);

    try {
      let importRes: WordImportResult;
      if (submittedTab === 'manual') {
        importRes = await importWordInput(boundBook.id, {
          format: 'manual',
          text: submittedManual,
        }, undefined, generation);
      } else if (submittedTab === 'paste') {
        importRes = await importWordInput(boundBook.id, {
          format: 'paste',
          text: submittedPaste,
        }, undefined, generation);
      } else {
        if (!submittedFile) return;
        const options: WordImportFileOptions = {
          encoding: toEncodingOption(encoding),
        };
        if (selectedFileExt === 'csv') {
          if (activeCsvColumn === null) {
            if (aliveRef.current && epoch === pageEpochRef.current) {
              setSubmitError('无法自动确定单词列，请选择单词所在的列');
            }
            return;
          }
          options.csvDelimiter = csvDelimiter;
          options.csvHeader = toCsvHeaderOption(csvHeaderChoice);
          options.csvWordColumn = activeCsvColumn;
        }
        importRes = await importWordFile(boundBook.id, submittedFile, options, generation);
      }

      try {
        await refresh();
      } catch {
        // Ignore non-fatal sidebar/list refresh failure after committed import
      }
      if (!aliveRef.current || epoch !== pageEpochRef.current) return;

      // Clear ONLY the successfully submitted tab (and only if unchanged since submit started)
      // so remaining uncommitted drafts in other tabs remain protected and editable.
      if (submittedTab === 'manual') {
        setManualText((curr) => (curr === submittedManual ? '' : curr));
      } else if (submittedTab === 'paste') {
        setPasteText((curr) => (curr === submittedPaste ? '' : curr));
      } else if (submittedTab === 'file' && selectedFileRef.current === submittedFile) {
        setSelectedFile(null);
        setUserCsvColumn(undefined);
        setCsvHeaderChoice('auto');
        setCsvDelimiter(',');
        invalidateFilePreview(false);
      }

      hydratedUnmatchedRef.current = new Set();
      setDraftCheckEnabled(false);
      setResult(buildResultState(importRes, boundBook));
      setSelections(new Map());
      setAmbiguousError(null);
      setOpeningEditorId(null);
      setEditingWordId(null);
      setPendingDeleteItem(null);
      setVisibleUnmatchedLimit(RESULT_BATCH_SIZE);
    } catch (err: unknown) {
      if (aliveRef.current && epoch === pageEpochRef.current) {
        if (err instanceof DataGenerationError && err.code === 'generation-changed') {
          setDraftRestored(true);
        }
        setSubmitError(describeImportFileError(err, selectedFileExt));
      }
    } finally {
      if (operationLockRef.current === token) {
        operationLockRef.current = null;
      }
      if (aliveRef.current && epoch === pageEpochRef.current) {
        setImporting(false);
      }
    }
  });

  const handleResolveAmbiguous = trackAppWrite(async () => {
    if (!result || operationLockRef.current !== null || pendingDeleteItem) return;
    const chosenGroups = result.ambiguous.filter((group) => selections.has(group.input));
    if (chosenGroups.length === 0) return;

    const boundBookId = result.bookId;
    const epoch = pageEpochRef.current;
    const token = Symbol('resolve-ambiguous');
    operationLockRef.current = token;
    setResolvingAmbiguous(true);
    setAmbiguousError(null);
    const chosenMap = new Map<string, WordId>();
    const chosenInputs = chosenGroups.flatMap(({ input, count }) => Array<string>(count).fill(input));
    for (const { input } of chosenGroups) {
      const picked = selections.get(input);
      if (picked) chosenMap.set(input, picked);
    }

    try {
      const resolvedRes = await importWords(boundBookId, chosenInputs, {
        selections: chosenMap,
      }, generation);
      try {
        await refresh();
      } catch {
        // Non-fatal wordbook list refresh
      }
      if (!aliveRef.current || epoch !== pageEpochRef.current) return;

      setResult((prev) => {
        if (!prev || prev.bookId !== boundBookId) return prev;
        const resolvedInputs = new Set(chosenInputs);
        const remainingAmbiguous = [
          ...prev.ambiguous.filter((group) => !resolvedInputs.has(group.input)),
          ...groupAmbiguousItems(resolvedRes.items),
        ];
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
              hasExistingCustom: false,
            });
          }
        }
        return {
          ...prev,
          counts: {
            total: prev.counts.total,
            added: prev.counts.added + resolvedRes.counts.added,
            matched: prev.counts.matched + resolvedRes.counts.matched,
            unmatched: prev.counts.unmatched + resolvedRes.counts.unmatched,
            duplicate: prev.counts.duplicate + resolvedRes.counts.duplicate,
            ambiguous: remainingAmbiguous.reduce((count, group) => count + group.count, 0),
          },
          ambiguous: remainingAmbiguous,
          unmatched: [...prev.unmatched, ...appendedUnmatched],
        };
      });

      setSelections((prev) => {
        const next = new Map(prev);
        chosenGroups.forEach(({ input }) => next.delete(input));
        return next;
      });
      const processed = chosenInputs.length - resolvedRes.counts.ambiguous;
      if (processed > 0) showToast(`已处理 ${processed} 个歧义词`);
    } catch (err: unknown) {
      if (!aliveRef.current || epoch !== pageEpochRef.current) return;
      if (err instanceof WordImportError && err.code === 'invalid-selection') {
        try {
          const refreshedGroups = await Promise.all(result.ambiguous.map(async (group) => {
            const lookup = await lookupWord(group.input);
            const wordIds = lookup.kind === 'matched'
              ? [lookup.entry.wordId]
              : lookup.kind === 'ambiguous'
                ? lookup.candidates.map((candidate) => candidate.wordId)
                : [];
            return { ...group, wordIds };
          }));
          if (!aliveRef.current || epoch !== pageEpochRef.current) return;
          setResult((prev) =>
            prev && prev.bookId === boundBookId ? { ...prev, ambiguous: refreshedGroups } : prev,
          );
          setSelections(new Map());
          setAmbiguousError('候选已变化，请重新选择');
        } catch (lookupError) {
          if (aliveRef.current && epoch === pageEpochRef.current) {
            setAmbiguousError(describeError(lookupError));
          }
        }
      } else {
        setAmbiguousError(describeError(err));
      }
    } finally {
      if (operationLockRef.current === token) {
        operationLockRef.current = null;
      }
      if (aliveRef.current && epoch === pageEpochRef.current) {
        setResolvingAmbiguous(false);
      }
    }
  });

  const openUnmatchedEditor = async (entry: UnmatchedEntry) => {
    if (operationLockRef.current !== null || pendingDeleteItem) return;
    const epoch = pageEpochRef.current;
    const token = Symbol('open-unmatched-editor');
    operationLockRef.current = token;
    setOpeningEditorId(entry.wordId);
    try {
      const details = await getWordDetails(entry.wordId);
      if (!aliveRef.current || epoch !== pageEpochRef.current) return;
      if (!details) {
        showToast('该词条已被移出，请重新打开单词本查看');
        return;
      }
      setEditingWordId(entry.wordId);
      setEditSnapshot(details.custom);
      setEditError(null);
      setEditTranslation(details.custom?.translation ?? '');
      setEditPhonetic(details.custom?.phonetic ?? '');
      setEditDefinition(details.custom?.definition ?? '');
      setEditPartOfSpeech(details.custom?.partOfSpeech ?? '');
    } catch (err: unknown) {
      if (aliveRef.current && epoch === pageEpochRef.current) {
        showToast(describeError(err));
      }
    } finally {
      if (operationLockRef.current === token) {
        operationLockRef.current = null;
      }
      if (aliveRef.current && epoch === pageEpochRef.current) {
        setOpeningEditorId(null);
      }
    }
  };

  const handleSaveUnmatchedEdit = trackAppWrite(async (event: FormEvent) => {
    event.preventDefault();
    if (!result || !editingWordId || operationLockRef.current !== null || pendingDeleteItem) {
      return;
    }
    const boundBookId = result.bookId;
    const targetWordId = editingWordId;
    const epoch = pageEpochRef.current;
    const token = Symbol('save-unmatched-edit');
    operationLockRef.current = token;
    setSavingUnmatched(true);
    setEditError(null);
    try {
      const saved = await saveCustomWord({
        word: getWordSpelling(targetWordId),
        translation: editTranslation,
        phonetic: editPhonetic,
        definition: editDefinition,
        partOfSpeech: editPartOfSpeech,
      }, editSnapshot, generation);
      if (!aliveRef.current || epoch !== pageEpochRef.current) return;
      setResult((prev) =>
        prev && prev.bookId === boundBookId
          ? {
              ...prev,
              unmatched: prev.unmatched.map((item) =>
                item.wordId === targetWordId
                  ? {
                      ...item,
                      translation: saved.translation,
                      edited: true,
                      hasExistingCustom: Boolean(
                        saved.translation.trim() ||
                          saved.definition?.trim() ||
                          saved.phonetic?.trim() ||
                          saved.partOfSpeech?.trim(),
                      ),
                    }
                  : item,
              ),
            }
          : prev,
      );
      setEditingWordId(null);
      showToast('已保存释义');
    } catch (err: unknown) {
      if (aliveRef.current && epoch === pageEpochRef.current) {
        setEditError(describeError(err));
      }
    } finally {
      if (operationLockRef.current === token) {
        operationLockRef.current = null;
      }
      if (aliveRef.current && epoch === pageEpochRef.current) {
        setSavingUnmatched(false);
      }
    }
  });

  const handleConfirmDeleteUnmatched = trackAppWrite(async () => {
    if (!result || !pendingDeleteItem || operationLockRef.current !== null) return;
    const boundBookId = result.bookId;
    const boundBookName = result.bookName;
    const item = pendingDeleteItem;
    const epoch = pageEpochRef.current;
    const token = Symbol('delete-unmatched');
    operationLockRef.current = token;
    setDeletingUnmatched(true);

    try {
      await removeUnmatchedImportWord(boundBookId, item.wordId, generation);
      if (!aliveRef.current || epoch !== pageEpochRef.current) {
        void refresh();
        return;
      }
      setResult((prev) =>
        prev && prev.bookId === boundBookId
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
      if (editingWordId === item.wordId) setEditingWordId(null);
      setPendingDeleteItem(null);
      showToast(`已从「${boundBookName}」移出「${item.input}」`);
      void refresh();
    } catch (err: unknown) {
      if (aliveRef.current && epoch === pageEpochRef.current) {
        showToast(describeError(err));
      }
    } finally {
      if (operationLockRef.current === token) {
        operationLockRef.current = null;
      }
      if (aliveRef.current && epoch === pageEpochRef.current) {
        setDeletingUnmatched(false);
      }
    }
  });

  const resetForMoreImport = () => {
    if (operationLockRef.current !== null || pendingDeleteItem) return;
    pageEpochRef.current += 1;
    hydratedUnmatchedRef.current = new Set();
    setResult(null);
    setDraftCheckEnabled(false);
    setSelections(new Map());
    setAmbiguousError(null);
    setSubmitError(null);
    setOpeningEditorId(null);
    setEditingWordId(null);
    setPendingDeleteItem(null);
    // Preserve uncommitted drafts in other tabs (already-submitted tab was cleared on commit).
    // If the active tab is empty, focus the first tab that still has uncommitted content.
    const currentTabHasDraft =
      (tab === 'manual' && hasManualDraft) ||
      (tab === 'paste' && hasPasteDraft) ||
      (tab === 'file' && hasFileDraft);
    if (!currentTabHasDraft) {
      if (hasManualDraft) setTab('manual');
      else if (hasPasteDraft) setTab('paste');
      else if (hasFileDraft) setTab('file');
    }
  };

  // Load the destination before replacing the route, so the mounted form still
  // owns the original book, File, parsing options and text if the target vanished.
  // Always validate live generation regardless of whether a draft exists.
  async function enterTarget(
    id: WordbookId,
    current: () => boolean,
    expectedGeneration: DataGeneration = generation,
  ) {
    const [destination, live] = await Promise.allSettled([
      getWordbook(id),
      getDataGeneration(),
    ]);
    if (!current()) return;
    if (live.status === 'rejected') throw live.reason;
    if (live.value !== expectedGeneration) throw new DataGenerationError('generation-changed');
    if (destination.status === 'rejected') throw destination.reason;
    const found = destination.value;
    if (!found) {
      const hasValidMountedTarget = Boolean(targetBook && targetBook.id === bookId);
      setRecovery(null);
      setPickerEpoch(null);
      if (hasValidMountedTarget) {
        setLostTarget(true);
        setDraftError(id === bookId ? '原目标也已不可用，请重新选择。' : null);
      } else {
        setDraftError(
          id === lastValidBook?.id
            ? '原目标也已不可用，请重新选择。'
            : '所选目标词本已不存在，请重新选择。',
        );
      }
      return;
    }
    setLastValidBook(found);
    const hadRecoveryState = lostTarget || !targetBook || targetBook.id !== bookId;
    const enableDraftCheck = hadRecoveryState && hasInputDraft;
    if (id === bookId) {
      setTargetBook(found);
      setBookLoadError(null);
      if (enableDraftCheck) setDraftCheckEnabled(true);
      setLostTarget(false);
      setDraftError(null);
      setPickerEpoch(null);
    } else {
      prepared.current = { book: found, checkDraft: enableDraftCheck };
      setPickerEpoch(null);
      await navigate(bookImportPath(id), { replace: true });
    }
  }

  async function recoverDraft(id: WordbookId) {
    if (draftRestored || operationLockRef.current !== null) return;
    const epoch = pageEpochRef.current;
    const token = Symbol('draft-target');
    operationLockRef.current = token;
    const current = () => aliveRef.current && epoch === pageEpochRef.current && operationLockRef.current === token;
    setCheckingTarget(true);
    setDraftError(null);
    try {
      await enterTarget(id, current);
    } catch (err) {
      if (!current()) return;
      if (err instanceof DataGenerationError && err.code === 'generation-changed') setDraftRestored(true);
      else setDraftError(describeError(err));
    } finally {
      if (current()) {
        operationLockRef.current = null;
        setCheckingTarget(false);
      }
    }
  }

  async function retryLoadTarget() {
    if (!bookId || draftRestored || operationLockRef.current !== null) return;
    const epoch = pageEpochRef.current;
    const token = Symbol('retry-target');
    operationLockRef.current = token;
    const current = () => aliveRef.current && epoch === pageEpochRef.current && operationLockRef.current === token;
    setCheckingTarget(true);
    setDraftError(null);
    try {
      const [destination, live] = await Promise.allSettled([
        getWordbook(bookId),
        getDataGeneration(),
      ]);
      if (!current()) return;
      if (live.status === 'rejected') throw live.reason;
      if (live.value !== generation) throw new DataGenerationError('generation-changed');
      if (destination.status === 'rejected') throw destination.reason;
      const found = destination.value;
      setBookLoadError(null);
      setTargetBook(found);
      if (found) {
        setLastValidBook(found);
        if (hasInputDraft) setDraftCheckEnabled(true);
      }
    } catch (err) {
      if (!current()) return;
      if (err instanceof DataGenerationError && err.code === 'generation-changed') {
        setDraftRestored(true);
      } else {
        const message = describeError(err);
        setBookLoadError(message);
        setDraftError(message);
      }
    } finally {
      if (current()) {
        operationLockRef.current = null;
        setCheckingTarget(false);
      }
    }
  }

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
        {leaveGuardDialog}
      </>
    );
  }

  if (!targetBook || targetBook.id !== bookId) {
    const canRestoreLastBook = Boolean(lastValidBook && lastValidBook.id !== bookId);
    return (
      <>
        <NavBar title="导入单词" fallbackPath="/books" />
        <div className={styles.page}>
          <EmptyState
            icon="book"
            title={draftRestored ? '数据已恢复' : (bookLoadError ?? '找不到目标单词本')}
            description={
              draftRestored
                ? '旧操作已停止，请重新打开单词本核对。'
                : hasInputDraft
                  ? bookLoadError
                    ? '目标词本读取失败，当前草稿仍保留在此页。'
                    : '目标词本不存在或已被删除，当前草稿仍保留在此页。'
                  : undefined
            }
            actions={
              draftRestored ? (
                <div className={styles.form}>
                  <InlineMessage tone="error">数据已恢复，旧操作已停止，请重新打开单词本核对。</InlineMessage>
                  <Link to="/books" target="_blank" rel="noopener noreferrer">
                    在新页面重新打开单词本
                  </Link>
                </div>
              ) : hasInputDraft ? (
                <div className={styles.form}>
                  {bookLoadError && bookId && (
                    <Button busy={checkingTarget} onClick={() => void retryLoadTarget()}>
                      重新读取
                    </Button>
                  )}
                  {canRestoreLastBook && lastValidBook && (
                    <Button
                      variant={bookLoadError ? 'secondary' : 'primary'}
                      busy={checkingTarget}
                      onClick={() => void recoverDraft(lastValidBook.id)}
                    >
                      返回原目标并保留草稿
                    </Button>
                  )}
                  <Button
                    variant={!bookLoadError && !canRestoreLastBook ? 'primary' : 'secondary'}
                    disabled={checkingTarget}
                    onClick={() => setPickerEpoch(pageEpochRef.current)}
                  >
                    重新选择目标词本
                  </Button>
                  <Button
                    variant="secondary"
                    disabled={checkingTarget}
                    onClick={() => void navigate('/books')}
                  >
                    返回单词本列表
                  </Button>
                  {draftError && <InlineMessage tone="error">{draftError}</InlineMessage>}
                </div>
              ) : (
                <div className={styles.form}>
                  {bookLoadError && bookId && (
                    <Button busy={checkingTarget} onClick={() => void retryLoadTarget()}>
                      重新读取
                    </Button>
                  )}
                  <Button variant="secondary" onClick={() => void navigate('/books', { replace: true })}>
                    返回单词本列表
                  </Button>
                </div>
              )
            }
          />
        </div>
        {hasInputDraft && !draftRestored && (
          <WordbookPicker
            open={pickerEpoch === pageEpochRef.current}
            title="重新选择目标词本"
            allowCreate={false}
            onSelect={(book) => recoverDraft(book.id)}
            onClose={() => {
              if (aliveRef.current && pickerEpoch === pageEpochRef.current && !checkingTarget) {
                setPickerEpoch(null);
              }
            }}
          />
        )}
        {leaveGuardDialog}
      </>
    );
  }

  const chosenAmbiguousCount = result
    ? result.ambiguous.filter((group) => selections.has(group.input)).length
    : 0;

  const displayedBookId = result ? result.bookId : targetBook.id;
  const displayedBookName = result ? result.bookName : targetBook.name;
  const canSwitchTargetBook = result === null && !anyAsyncBusy;
  const pickerCurrent = () => aliveRef.current && pickerEpoch === pageEpochRef.current && canSwitchTargetBook;

  const activeDraftCheck: DraftCheck | null = (() => {
    if (!draftCheckEnabled || result !== null || lostTarget) return null;
    if (tab === 'file') {
      if (!selectedFile || fileLoading || Boolean(fileError) || !fileWords || fileWords.length === 0) {
        return null;
      }
      return {
        requestKey: `${pageEpochRef.current}:${targetBook.id}:file:${fileWordsSeq}`,
        bookId: targetBook.id,
        tab: 'file',
        input: fileWords,
      };
    }
    if (tab === 'paste') {
      if (!pasteText.trim() || pasteText !== debouncedPaste || pastePreview.error || pastePreview.words.length === 0) {
        return null;
      }
      return {
        requestKey: `${pageEpochRef.current}:${targetBook.id}:paste:${pasteText}`,
        bookId: targetBook.id,
        tab: 'paste',
        input: pastePreview.words,
      };
    }
    if (!manualText.trim()) return null;
    return {
      requestKey: `${pageEpochRef.current}:${targetBook.id}:manual:${manualText}`,
      bookId: targetBook.id,
      tab: 'manual',
      input: manualText,
    };
  })();

  // The write has already committed. Both the initial continuation and retries only read.
  async function verifyCreated(target: CreatedTarget) {
    if (!pickerCurrent() || operationLockRef.current !== null) return;
    const token = Symbol();
    operationLockRef.current = token;
    const current = () => pickerCurrent() && operationLockRef.current === token;
    setCheckingTarget(true);
    let problem: TargetRecovery['problem'] = 'list';
    try {
      const refreshed = await refresh();
      if (!current()) return;
      // The first check can itself stall while another page deletes the book.
      // Read the ID afterwards, then guard against a restore during that lookup.
      problem = 'unverified';
      const beforeLookup = await getDataGeneration();
      if (!current()) return;
      if (beforeLookup !== target.generation) {
        setRecovery({ ...target, problem: 'restored' });
        return;
      }
      problem = 'selection';
      const latest = await getWordbook(target.book.id);
      if (!current()) return;
      problem = 'unverified';
      const live = await getDataGeneration();
      if (!current()) return;
      if (live !== target.generation) {
        setRecovery({ ...target, problem: 'restored' });
      } else if (!latest) {
        setRecovery({ ...target, problem: 'missing' });
      } else if (!refreshed) {
        setRecovery({ ...target, problem: 'list' });
      } else {
        problem = 'selection';
        await enterTarget(latest.id, current, target.generation);
        if (current()) {
          setRecovery(null);
          setPickerEpoch(null);
        }
      }
    } catch (error) {
      if (!current()) return;
      if (error instanceof DataGenerationError) {
        problem = error.code === 'generation-changed' ? 'restored' : 'unavailable';
      }
      setRecovery({ ...target, problem });
    } finally {
      if (operationLockRef.current === token) {
        operationLockRef.current = null;
        if (pickerCurrent()) setCheckingTarget(false);
      }
    }
  }

  if (lostTarget) {
    return (
      <>
        <NavBar title="导入单词" fallbackPath="/books" />
        <div className={styles.page}>
          <EmptyState
            icon="book"
            title={draftRestored ? '数据已恢复' : '目标词本已不可用'}
            description={draftRestored ? '旧操作已停止，请重新打开单词本核对。' : '切换未完成，草稿仍保留在此页。'}
            actions={
              draftRestored ? <Link to="/books" target="_blank" rel="noopener noreferrer">在新页面重新打开单词本</Link> :
              <div className={styles.form}>
                <Button busy={checkingTarget} onClick={() => void recoverDraft(displayedBookId)}>
                  返回原目标并保留草稿
                </Button>
                <Button variant="secondary" disabled={checkingTarget}
                  onClick={() => setPickerEpoch(pageEpochRef.current)}>重新选择目标词本</Button>
                {draftError && <InlineMessage tone="error">{draftError}</InlineMessage>}
              </div>
            }
          />
        </div>
        <WordbookPicker
          open={pickerEpoch !== null}
          title="重新选择目标词本"
          allowCreate={false}
          onSelect={book => recoverDraft(book.id)}
          onClose={() => { if (pickerCurrent()) setPickerEpoch(null); }}
        />
        {leaveGuardDialog}
      </>
    );
  }

  return (
    <>
      <NavBar title="导入单词" fallbackPath={bookPath(displayedBookId)} />

      <div className={styles.page}>
        <button
          type="button"
          className={styles.targetBtn}
          disabled={!canSwitchTargetBook}
          aria-label={
            result
              ? `本次导入目标单词本：${displayedBookName}（点击继续导入后可切换）`
              : `选择目标单词本，当前为 ${displayedBookName}`
          }
          onClick={() => {
            if (canSwitchTargetBook) {
              setPickerEpoch(pageEpochRef.current);
            }
          }}
        >
          <span className={styles.targetLeft}>
            <span className={styles.targetLabel}>{result ? '已导入到' : '导入到'}</span>
            <span className={styles.targetName}>{displayedBookName}</span>
          </span>
          {canSwitchTargetBook && <Icon name="chevronDown" size={18} />}
        </button>

        {!view.checking && !view.localReady && (
          <InlineMessage tone="warning">
            离线词典尚未就绪，导入时会暂记为未匹配。词典就绪后会显示同拼写的内置释义。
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

              {hasInputDraft && (
                <InlineMessage tone="info">
                  其他导入方式中仍有未提交的内容，点击「继续导入」可返回继续处理。
                </InlineMessage>
              )}

              <div className={styles.resultActions}>
                <Button
                  disabled={anyAsyncBusy}
                  onClick={() => void navigate(bookPath(result.bookId))}
                >
                  查看单词本
                </Button>
                <Button
                  variant="secondary"
                  disabled={anyAsyncBusy}
                  onClick={resetForMoreImport}
                >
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
                    <div
                      key={group.input}
                      role="group"
                      aria-label={`歧义输入 ${group.input}`}
                      className={styles.itemBox}
                    >
                      <span className={styles.itemWord}>输入：{group.input}</span>
                      <div className={styles.radioList} role="radiogroup" aria-label={`选择 ${group.input} 的词条`}>
                        {(group.wordIds.length ? group.wordIds : [null]).map((candidateId) => {
                          const detail = candidateId ? candidateDetails[candidateId] : null;
                          const checked = selections.get(group.input) === candidateId;
                          return (
                            <label key={candidateId ?? group.input} className={styles.radioOption}>
                              <input
                                type="radio"
                                name={`ambiguous-${group.input}`}
                                checked={checked}
                                disabled={anyAsyncBusy}
                                onChange={() =>
                                  setSelections((prev) => new Map(prev).set(group.input, candidateId))
                                }
                              />
                              <span className={styles.radioContent}>
                                <span className={styles.radioWord}>
                                  <span>
                                    {candidateId ? detail?.word ?? getWordSpelling(candidateId) : '按输入拼写导入'}
                                  </span>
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
                  disabled={chosenAmbiguousCount === 0 || anyAsyncBusy}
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
                  以下单词在导入时未匹配词典，可补充自定义释义或移出。
                </p>

                <div className={styles.itemList}>
                  {result.unmatched.slice(0, visibleUnmatchedLimit).map((entry) => {
                    const isEditing = editingWordId === entry.wordId;
                    const isOpeningThis = openingEditorId === entry.wordId;
                    return (
                      <div
                        key={entry.wordId}
                        role="group"
                        aria-label={`未匹配词条 ${entry.input}`}
                        className={styles.itemBox}
                      >
                        <div className={styles.itemHead}>
                          <div>
                            <span className={styles.itemWord}>{entry.input}</span>
                            {entry.edited ? (
                              <span style={{ marginLeft: 8 }}>
                                <Tag tone="primary">已补充释义</Tag>
                              </span>
                            ) : entry.hasExistingCustom ? (
                              <span style={{ marginLeft: 8 }}>
                                <Tag tone="primary">已有自定义释义</Tag>
                              </span>
                            ) : null}
                            {entry.translation && (
                              <p className={styles.radioMeaning}>{entry.translation}</p>
                            )}
                          </div>
                          <div className={styles.itemBtns}>
                            <Button
                              variant="secondary"
                              compact
                              busy={isOpeningThis}
                              disabled={anyAsyncBusy}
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
                              disabled={anyAsyncBusy}
                              onClick={() => {
                                if (operationLockRef.current === null) {
                                  setPendingDeleteItem(entry);
                                }
                              }}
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
                            {editError && <InlineMessage tone="error">{editError}</InlineMessage>}
                            <TextArea
                              label="中文释义"
                              placeholder="输入中文释义"
                              value={editTranslation}
                              onChange={(e) => setEditTranslation(e.target.value)}
                              disabled={anyAsyncBusy}
                            />
                            <TextField
                              label="音标（选填）"
                              placeholder="例如：ə'bændən"
                              value={editPhonetic}
                              onChange={(e) => setEditPhonetic(e.target.value)}
                              disabled={anyAsyncBusy}
                            />
                            <TextArea
                              label="英文释义（选填）"
                              placeholder="输入英文解释"
                              value={editDefinition}
                              onChange={(e) => setEditDefinition(e.target.value)}
                              disabled={anyAsyncBusy}
                            />
                            <div className={styles.itemBtns}>
                              <Button
                                type="submit"
                                compact
                                busy={savingUnmatched}
                                disabled={anyAsyncBusy && !savingUnmatched}
                              >
                                保存释义
                              </Button>
                              <Button
                                variant="secondary"
                                compact
                                disabled={anyAsyncBusy}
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
                        <span className={styles.fileMeta}>
                          <span>{(selectedFile.size / 1024).toFixed(1)} KB</span>
                          <Button
                            variant="secondary"
                            compact
                            disabled={importing}
                            onClick={handleClearFile}
                          >
                            清除文件
                          </Button>
                        </span>
                      </div>
                    )}

                    <div className={styles.fieldGroup}>
                      <label htmlFor="import-encoding" className={styles.fieldLabel}>
                        文件编码
                      </label>
                      <div className={styles.selectWrap}>
                        <select
                          id="import-encoding"
                          className={styles.select}
                          value={encoding}
                          disabled={importing}
                          onChange={(e) => {
                            setEncoding(e.target.value as EncodingChoice);
                            if (selectedFile) invalidateFilePreview(true);
                          }}
                        >
                          <option value="auto">自动（UTF-8 / UTF-16）</option>
                          <option value="gb18030">GB18030（中文 CSV）</option>
                          <option value="utf-16le">UTF-16LE</option>
                          <option value="utf-16be">UTF-16BE</option>
                        </select>
                        <Icon
                          name="chevronDown"
                          size={18}
                          className={styles.selectChevron}
                        />
                      </div>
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
                              invalidateFilePreview(true);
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
                              invalidateFilePreview(true);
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
                                    onClick={() => {
                                      setUserCsvColumn(col.index);
                                      invalidateFilePreview(true);
                                    }}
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

                {activeDraftCheck && (
                  <RecoveredDraftPreview
                    key={activeDraftCheck.requestKey}
                    draft={activeDraftCheck}
                  />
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

      {recovery ? (
        <Sheet
          open
          title="核对导入目标"
          busy={checkingTarget}
          onClose={() => {
            if (operationLockRef.current !== null) return;
            setRecovery(null);
            setPickerEpoch(null);
          }}
        >
          <div className={styles.form}>
            <InlineMessage tone="error">
              {recovery.problem !== 'restored' && <>词本「{recovery.book.name}」已创建。</>}
              {targetMessages[recovery.problem]}
            </InlineMessage>
            {recovery.problem === 'restored' ? (
              <Link to="/books" target="_blank" rel="noopener noreferrer">在新页面重新打开单词本</Link>
            ) : (
              <>
                {recovery.problem !== 'missing' && (
                  <Button busy={checkingTarget} onClick={() => void verifyCreated(recovery)}>
                    重新核对并选择
                  </Button>
                )}
                <Button variant="secondary" disabled={checkingTarget} onClick={() => {
                  if (operationLockRef.current === null) setRecovery(null);
                }}>
                  返回选择已有词本
                </Button>
              </>
            )}
          </div>
        </Sheet>
      ) : (
        <WordbookPicker
          open={pickerEpoch !== null && canSwitchTargetBook}
          title="选择导入目标单词本"
          selectedId={targetBook.id}
          onCreated={(book, originalGeneration) => verifyCreated({ book, generation: originalGeneration })}
          onSelect={async (picked) => {
            const isCurrent = () => pickerCurrent() && operationLockRef.current === null;
            if (!isCurrent()) return;
            const live = await getDataGeneration();
            if (!isCurrent()) return;
            if (live !== generation) {
              setDraftRestored(true);
              setPickerEpoch(null);
              return;
            }
            void navigate(bookImportPath(picked.id), { replace: true });
          }}
          onClose={() => {
            if (aliveRef.current && pickerEpoch === pageEpochRef.current) setPickerEpoch(null);
          }}
        />
      )}

      <ConfirmDialog
        open={pendingDeleteItem !== null}
        title={pendingDeleteItem ? `删除未匹配词「${pendingDeleteItem.input}」？` : ''}
        description={`将从「${displayedBookName}」移出该词。没有个人内容和其他引用的导入占位也会清理。`}
        confirmLabel="删除"
        danger
        busy={deletingUnmatched}
        onConfirm={() => void handleConfirmDeleteUnmatched()}
        onCancel={() => {
          if (!deletingUnmatched) {
            setPendingDeleteItem(null);
          }
        }}
      />
      {leaveGuardDialog}
    </>
  );
}
