import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { EmptyState } from '../components/EmptyState';
import {
  customEditPath,
  describeError,
  isWordId,
  wordPath,
} from '../components/format';
import { InlineMessage } from '../components/InlineMessage';
import { NavBar } from '../components/NavBar';
import { Spinner } from '../components/Spinner';
import { Tag } from '../components/Tag';
import { TextArea, TextField } from '../components/TextField';
import { useToast } from '../components/Toast';
import { WordbookPicker } from '../components/WordbookPicker';
import { useDataGeneration } from '../hooks/useDataGeneration';
import { useWordbooks } from '../hooks/useWordbooks';
import { trackAppWrite } from '../lib/app-writes';
import {
  DataGenerationError,
  getDataGeneration,
  type DataGeneration,
} from '../services/data-generation';
import {
  DictionaryError,
  getWordDetails,
  lookupWord,
  saveCustomWord,
  type WordDetails,
  type WordLookupResult,
} from '../services/dictionary';
import { addWordbookWords, WordbookError } from '../services/wordbooks';
import type { Wordbook, WordId } from '../types';
import styles from './CustomWordEditorPage.module.css';

type TargetMode = 'active' | 'none' | 'other';

type SaveResult =
  | {
      kind: 'join-failed';
      wordId: WordId;
      word: string;
      targetBook: Wordbook;
      targetMissing: boolean;
      message: string;
    }
  | {
      kind: 'word-missing';
      word: string;
      message: string;
    }
  | {
      kind: 'refresh-failed';
      wordId: WordId;
      word: string;
      targetBook: Wordbook;
      message: string;
    }
  | {
      kind: 'reload';
      message: string;
    };

async function checkResultGeneration(generation: DataGeneration) {
  const current = await getDataGeneration().catch(() => {
    throw new DataGenerationError('generation-unavailable');
  });
  if (current !== generation) throw new DataGenerationError('generation-changed');
}

export function CustomWordEditorPage() {
  const { wordId: rawWordId } = useParams();
  return <CustomWordEditor key={rawWordId} rawWordId={rawWordId} />;
}

function CustomWordEditor({ rawWordId }: { rawWordId: string | undefined }) {
  const generation = useDataGeneration();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { books, active, loading: booksLoading, refresh } = useWordbooks();
  const { showToast } = useToast();

  const isEditMode = rawWordId !== undefined;
  const validWordId = isWordId(rawWordId) ? rawWordId : null;

  const [loading, setLoading] = useState(isEditMode);
  const [editTarget, setEditTarget] = useState<WordDetails | null>(null);
  const [word, setWord] = useState(searchParams.get('word') ?? '');
  const [phonetic, setPhonetic] = useState('');
  const [partOfSpeech, setPartOfSpeech] = useState('');
  const [translation, setTranslation] = useState('');
  const [definition, setDefinition] = useState('');

  // Explicit target wordbook binding for create mode:
  // 'active' = bound active book; 'none' = do not join any book; 'other' = user-chosen existing book.
  const [targetMode, setTargetMode] = useState<TargetMode>('active');
  const [pinnedActiveBook, setPinnedActiveBook] = useState<Wordbook | null>(null);
  const [chosenOtherBook, setChosenOtherBook] = useState<Wordbook | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [retryPickerOpen, setRetryPickerOpen] = useState(false);

  const [conflict, setConflict] = useState<WordLookupResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveResult, setSaveResult] = useState<SaveResult | null>(null);
  const [editConflict, setEditConflict] = useState(false);
  const [reload, setReload] = useState(0);
  const savingRef = useRef(false);
  const aliveRef = useRef(true);

  useLayoutEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  // Pin the initial active wordbook once loaded so a background switch in another tab
  // never silently redirects the user's intended target wordbook.
  useEffect(() => {
    if (isEditMode) return;
    if (!pinnedActiveBook && active) {
      setPinnedActiveBook(active);
      return;
    }
    if (pinnedActiveBook) {
      const updated = books.find((b) => b.id === pinnedActiveBook.id);
      if (updated && updated.name !== pinnedActiveBook.name) {
        setPinnedActiveBook(updated);
      }
    }
  }, [isEditMode, active, books, pinnedActiveBook]);

  useEffect(() => {
    if (chosenOtherBook) {
      const updated = books.find((b) => b.id === chosenOtherBook.id);
      if (updated && updated.name !== chosenOtherBook.name) {
        setChosenOtherBook(updated);
      }
    }
  }, [books, chosenOtherBook]);

  useEffect(() => {
    if (!isEditMode) {
      setLoading(false);
      return;
    }
    if (!validWordId) {
      setEditTarget(null);
      setLoading(false);
      return;
    }

    let alive = true;
    setEditConflict(false);
    setError(null);
    setLoading(true);
    void getWordDetails(validWordId).then(
      (result) => {
        if (!alive) return;
        setEditTarget(result);
        if (result) {
          setWord(result.word);
          setPhonetic(result.custom?.phonetic ?? '');
          setPartOfSpeech(result.custom?.partOfSpeech ?? '');
          setTranslation(result.custom?.translation ?? '');
          setDefinition(result.custom?.definition ?? '');
        }
        setLoading(false);
      },
      (err: unknown) => {
        if (!alive) return;
        if (err instanceof DictionaryError && err.code === 'INVALID_INPUT') {
          setEditTarget(null);
        } else {
          setError(describeError(err));
        }
        setLoading(false);
      },
    );

    return () => {
      alive = false;
    };
  }, [isEditMode, validWordId, reload]);

  const effectiveActiveBook = pinnedActiveBook ?? active;
  const selectedTargetBook: Wordbook | null = isEditMode
    ? null
    : targetMode === 'other'
      ? chosenOtherBook
      : targetMode === 'active'
        ? effectiveActiveBook
        : null;

  function showSaveError(err: unknown) {
    if (!aliveRef.current) return;
    if (err instanceof DataGenerationError) {
      setRetryPickerOpen(false);
      setSaveResult({ kind: 'reload', message: err.message });
      return;
    }
    setEditConflict(err instanceof DictionaryError && err.code === 'CUSTOM_WORD_CHANGED');
    setError(describeError(err));
  }

  function buildJoinFailureResult(
    err: unknown,
    wordId: WordId,
    savedWord: string,
    targetBook: Wordbook,
  ): SaveResult {
    if (err instanceof WordbookError && err.code === 'word-not-found') {
      setRetryPickerOpen(false);
      return {
        kind: 'word-missing',
        word: savedWord,
        message: `词条「${savedWord}」已不存在，可能已在其他页面被删除，无法继续加入单词本。`,
      };
    }
    const targetMissing = err instanceof WordbookError && err.code === 'wordbook-not-found';
    if (targetMissing) {
      void refresh();
    }
    return {
      kind: 'join-failed',
      wordId,
      word: savedWord,
      targetBook,
      targetMissing,
      message: `词条已保存。加入「${targetBook.name}」失败。${describeError(err)}`,
    };
  }

  const commitSave = trackAppWrite(async (spelling: string, ownsLock = false) => {
    if (!ownsLock) {
      if (saving || savingRef.current) return;
      savingRef.current = true;
    }
    setSaving(true);
    setError(null);
    // Freeze the explicitly chosen target Wordbook before any async step.
    const target = selectedTargetBook;
    try {
      const saved = await saveCustomWord(
        { word: spelling, phonetic, partOfSpeech, translation, definition },
        isEditMode ? editTarget?.custom : undefined,
        generation,
      );

      if (target) {
        let joinError: unknown = null;
        try {
          await addWordbookWords(target.id, [saved.id], generation);
        } catch (err: unknown) {
          if (err instanceof DataGenerationError) throw err;
          joinError = err;
        }

        if (joinError !== null) {
          if (!aliveRef.current) return;
          await checkResultGeneration(generation);
          if (!aliveRef.current) return;
          setSaveResult(buildJoinFailureResult(joinError, saved.id, saved.word, target));
          return;
        }

        if (aliveRef.current && !(await refresh())) {
          if (!aliveRef.current) return;
          await checkResultGeneration(generation);
          if (!aliveRef.current) return;
          setSaveResult({
            kind: 'refresh-failed',
            wordId: saved.id,
            word: saved.word,
            targetBook: target,
            message: `词条已保存并加入「${target.name}」。词本列表刷新失败，请在重新打开页面后核对。`,
          });
          return;
        }
      }

      if (!aliveRef.current) return;
      await checkResultGeneration(generation);
      if (!aliveRef.current) return;
      showToast(isEditMode ? '已保存修改' : '已创建自定义词条');
      void navigate(wordPath(saved.id), { replace: true });
    } catch (err: unknown) {
      showSaveError(err);
    } finally {
      savingRef.current = false;
      if (aliveRef.current) setSaving(false);
    }
  });

  // Safe retry for partial success: ONLY retries addWordbookWords with original generation.
  // Never calls saveCustomWord again, never overwrites peer edits, never rolls back saved word.
  const retryAddToBook = trackAppWrite(async (targetBook: Wordbook) => {
    if (saveResult?.kind !== 'join-failed' || savingRef.current) return;
    const { wordId, word: savedWord } = saveResult;
    savingRef.current = true;
    setSaving(true);
    try {
      let result: { added: number; duplicate: number };
      try {
        result = await addWordbookWords(targetBook.id, [wordId], generation);
      } catch (err: unknown) {
        if (err instanceof DataGenerationError) {
          showSaveError(err);
          return;
        }
        if (!aliveRef.current) return;
        await checkResultGeneration(generation);
        if (!aliveRef.current) return;
        setSaveResult(buildJoinFailureResult(err, wordId, savedWord, targetBook));
        return;
      }

      if (aliveRef.current && !(await refresh())) {
        if (!aliveRef.current) return;
        await checkResultGeneration(generation);
        if (!aliveRef.current) return;
        setSaveResult({
          kind: 'refresh-failed',
          wordId,
          word: savedWord,
          targetBook,
          message: `词条已保存并加入「${targetBook.name}」。词本列表刷新失败，请在重新打开页面后核对。`,
        });
        return;
      }

      if (!aliveRef.current) return;
      await checkResultGeneration(generation);
      if (!aliveRef.current) return;
      showToast(result.added > 0 ? `已加入「${targetBook.name}」` : `已在「${targetBook.name}」中`);
      void navigate(wordPath(wordId), { replace: true });
    } catch (err: unknown) {
      showSaveError(err);
    } finally {
      savingRef.current = false;
      if (aliveRef.current) setSaving(false);
    }
  });

  async function openSavedWord(wordId: WordId) {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      await checkResultGeneration(generation);
      if (aliveRef.current) void navigate(wordPath(wordId), { replace: true });
    } catch (err: unknown) {
      showSaveError(err);
    } finally {
      savingRef.current = false;
      if (aliveRef.current) setSaving(false);
    }
  }

  const handleSubmit = trackAppWrite(async (event: FormEvent) => {
    event.preventDefault();
    if (saving || savingRef.current) return;

    if (isEditMode) {
      if (!editTarget) return;
      await commitSave(editTarget.word);
      return;
    }

    const trimmed = word.trim();
    if (!trimmed) {
      setError('请输入单词');
      return;
    }

    savingRef.current = true;
    setError(null);
    setConflict(null);
    setSaving(true);
    try {
      const lookup = await lookupWord(trimmed);
      if (!aliveRef.current) return;
      if (lookup.kind !== 'missing') {
        setConflict(lookup);
        savingRef.current = false;
        setSaving(false);
        return;
      }
    } catch (err: unknown) {
      if (!aliveRef.current) return;
      setError(describeError(err));
      savingRef.current = false;
      setSaving(false);
      return;
    }

    await commitSave(trimmed, true);
  });

  if (saveResult) {
    return (
      <>
        <NavBar title={isEditMode ? '编辑自定义词条' : '新建自定义词条'} fallbackPath="/search" />
        <div className={styles.page}>
          <InlineMessage
            tone={
              saveResult.kind === 'reload' || saveResult.kind === 'word-missing'
                ? 'error'
                : 'warning'
            }
          >
            {saveResult.message}
          </InlineMessage>

          {saveResult.kind === 'join-failed' && (
            <Card className={styles.partialCard}>
              <p className={styles.partialHint}>
                词条「{saveResult.word}」已保存在本地自定义词库。以下重试仅执行加入单词本操作，不会重复创建词条或覆盖已有释义。
              </p>
              <div className={styles.conflictActions}>
                {!saveResult.targetMissing && (
                  <Button
                    busy={saving}
                    onClick={() => void retryAddToBook(saveResult.targetBook)}
                  >
                    重试加入「{saveResult.targetBook.name}」
                  </Button>
                )}
                {books.length > 0 && (
                  <Button
                    variant="secondary"
                    disabled={saving}
                    onClick={() => setRetryPickerOpen(true)}
                  >
                    选择其他单词本加入…
                  </Button>
                )}
                <Button
                  variant={saveResult.targetMissing ? 'primary' : 'secondary'}
                  busy={saving}
                  onClick={() => void openSavedWord(saveResult.wordId)}
                >
                  查看已保存词条
                </Button>
              </div>
            </Card>
          )}

          {saveResult.kind === 'word-missing' && (
            <div className={styles.conflictActions}>
              <Button onClick={() => void navigate('/search', { replace: true })}>
                返回查词
              </Button>
              <Button
                variant="secondary"
                onClick={() => void navigate('/books', { replace: true })}
              >
                返回单词本
              </Button>
            </div>
          )}

          {saveResult.kind === 'refresh-failed' && (
            <div className={styles.conflictActions}>
              <Button busy={saving} onClick={() => void openSavedWord(saveResult.wordId)}>
                查看已保存词条
              </Button>
            </div>
          )}

          {saveResult.kind === 'reload' && (
            <div className={styles.conflictActions}>
              <Button onClick={() => window.location.reload()}>重新打开页面</Button>
            </div>
          )}
        </div>

        <WordbookPicker
          open={retryPickerOpen && saveResult.kind === 'join-failed'}
          title="选择目标单词本"
          subtitle="仅将已保存词条加入所选单词本，不会改变当前学习词本。"
          allowCreate={false}
          onSelect={retryAddToBook}
          onClose={() => setRetryPickerOpen(false)}
        />
      </>
    );
  }

  if (loading) {
    return (
      <>
        <NavBar title="编辑自定义词条" fallbackPath="/search" />
        <div className={styles.page}>
          <div className={styles.loadingWrap}>
            <Spinner size={20} />
            <span>正在加载…</span>
          </div>
        </div>
      </>
    );
  }

  if (isEditMode && !editTarget) {
    return (
      <>
        <NavBar title="编辑自定义词条" fallbackPath="/search" />
        <div className={styles.page}>
          <EmptyState
            icon="edit"
            title="找不到这个词条"
            actions={
              <Button variant="secondary" onClick={() => void navigate('/search', { replace: true })}>
                返回查词
              </Button>
            }
          />
        </div>
      </>
    );
  }

  const trimmedWord = word.trim();
  const hasOtherBooks = books.length > 1 || (books.length > 0 && !effectiveActiveBook);

  return (
    <>
      <NavBar
        title={isEditMode ? '编辑自定义词条' : '新建自定义词条'}
        fallbackPath={isEditMode && validWordId ? wordPath(validWordId) : '/search'}
      />

      <div className={styles.page}>
        {error && (
          <InlineMessage tone="error">
            <p>{error}</p>
            {editConflict && (
              <div className={styles.conflictActions}>
                <Button variant="secondary" compact disabled={saving} onClick={() => setReload((n) => n + 1)}>
                  放弃草稿并重新载入
                </Button>
              </div>
            )}
          </InlineMessage>
        )}

        {!isEditMode && conflict?.kind === 'matched' && (
          <InlineMessage tone="warning">
            {conflict.entry.dictionary ? (
              <>
                <p>词典已收录「{conflict.entry.word}」。</p>
                <div className={styles.conflictActions}>
                  <Button
                    variant="secondary"
                    compact
                    onClick={() => void navigate(wordPath(conflict.entry.wordId))}
                  >
                    查看词典词条
                  </Button>
                  {conflict.entry.word !== trimmedWord && (
                    <Button
                      variant="primary"
                      compact
                      busy={saving}
                      onClick={() => void commitSave(trimmedWord)}
                    >
                      继续创建「{trimmedWord}」
                    </Button>
                  )}
                </div>
              </>
            ) : conflict.entry.word === trimmedWord ? (
              <>
                <p>自定义词条「{conflict.entry.word}」已存在。</p>
                <div className={styles.conflictActions}>
                  <Button
                    variant="secondary"
                    compact
                    onClick={() => void navigate(customEditPath(conflict.entry.wordId), { replace: true })}
                  >
                    前往编辑
                  </Button>
                </div>
              </>
            ) : (
              <>
                <p>已存在大小写不同的词条「{conflict.entry.word}」。</p>
                <div className={styles.conflictActions}>
                  <Button
                    variant="secondary"
                    compact
                    onClick={() => void navigate(wordPath(conflict.entry.wordId))}
                  >
                    查看「{conflict.entry.word}」
                  </Button>
                  <Button
                    variant="primary"
                    compact
                    busy={saving}
                    onClick={() => void commitSave(trimmedWord)}
                  >
                    继续创建「{trimmedWord}」
                  </Button>
                </div>
              </>
            )}
          </InlineMessage>
        )}

        {!isEditMode && conflict?.kind === 'ambiguous' && (
          <InlineMessage tone="warning">
            <p>已存在多个大小写不同的词条：</p>
            <div className={styles.conflictActions}>
              {conflict.candidates.map((candidate) => (
                <Button
                  key={candidate.wordId}
                  variant="secondary"
                  compact
                  onClick={() => void navigate(wordPath(candidate.wordId))}
                >
                  查看 {candidate.word}
                </Button>
              ))}
              <Button
                variant="primary"
                compact
                busy={saving}
                onClick={() => void commitSave(trimmedWord)}
              >
                继续创建「{trimmedWord}」
              </Button>
            </div>
          </InlineMessage>
        )}

        <Card>
          <form className={styles.form} onSubmit={(e) => void handleSubmit(e)}>
            <TextField
              label="单词"
              placeholder="输入英文单词或词组"
              value={word}
              readOnly={isEditMode}
              hint={isEditMode ? '编辑时不可修改拼写，避免生成新的词条标识' : undefined}
              onChange={(e) => {
                setWord(e.target.value);
                setConflict(null);
                if (error) setError(null);
              }}
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              disabled={saving}
            />

            <div className={styles.twoCol}>
              <TextField
                label="音标（选填）"
                placeholder="例如：ə'bændən"
                value={phonetic}
                onChange={(e) => setPhonetic(e.target.value)}
                disabled={saving}
              />

              <TextField
                label="词性（选填）"
                placeholder="例如：v. / n."
                value={partOfSpeech}
                onChange={(e) => setPartOfSpeech(e.target.value)}
                disabled={saving}
              />
            </div>

            <TextArea
              label="中文释义（选填）"
              placeholder="输入中文释义，可分行填写"
              value={translation}
              onChange={(e) => setTranslation(e.target.value)}
              disabled={saving}
            />

            <TextArea
              label="英文释义（选填）"
              placeholder="输入英文解释"
              value={definition}
              onChange={(e) => setDefinition(e.target.value)}
              disabled={saving}
            />

            {!isEditMode && (
              <section className={styles.targetBox} aria-label="目标单词本设置">
                <div className={styles.targetHead}>
                  <span className={styles.targetTitle}>加入单词本</span>
                  {targetMode === 'none' && <Tag>暂不加入</Tag>}
                  {targetMode === 'other' && chosenOtherBook && (
                    <Tag tone="primary">不改变当前学习本</Tag>
                  )}
                </div>

                {targetMode === 'other' && chosenOtherBook ? (
                  <>
                    <label className={styles.checkboxRow}>
                      <input
                        type="checkbox"
                        className={styles.checkbox}
                        checked
                        onChange={(e) => {
                          if (!e.target.checked) {
                            setTargetMode('none');
                          }
                        }}
                        disabled={saving}
                      />
                      <span>同时加入目标单词本「{chosenOtherBook.name}」</span>
                    </label>
                    <div className={styles.targetActions}>
                      <Button
                        type="button"
                        variant="secondary"
                        compact
                        disabled={saving}
                        onClick={() => setPickerOpen(true)}
                      >
                        更换目标单词本
                      </Button>
                      {effectiveActiveBook && (
                        <Button
                          type="button"
                          variant="plain"
                          compact
                          disabled={saving}
                          onClick={() => {
                            setChosenOtherBook(null);
                            setTargetMode('active');
                          }}
                        >
                          改回当前本「{effectiveActiveBook.name}」
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="plain"
                        compact
                        disabled={saving}
                        onClick={() => setTargetMode('none')}
                      >
                        暂不加入
                      </Button>
                    </div>
                  </>
                ) : effectiveActiveBook ? (
                  <>
                    <label className={styles.checkboxRow}>
                      <input
                        type="checkbox"
                        className={styles.checkbox}
                        checked={targetMode === 'active'}
                        onChange={(e) =>
                          setTargetMode(e.target.checked ? 'active' : 'none')
                        }
                        disabled={saving}
                      />
                      <span>同时加入当前单词本「{effectiveActiveBook.name}」</span>
                    </label>
                    <div className={styles.targetActions}>
                      {hasOtherBooks && (
                        <Button
                          type="button"
                          variant="secondary"
                          compact
                          disabled={saving}
                          onClick={() => setPickerOpen(true)}
                        >
                          {targetMode === 'none' ? '选择其他单词本…' : '选择其他单词本…'}
                        </Button>
                      )}
                      <span className={styles.targetHint}>
                        {targetMode === 'none'
                          ? '仅保存到自定义词库，暂不加入任何单词本。'
                          : '也可选择其他已有单词本，不会改变当前学习词本。'}
                      </span>
                    </div>
                  </>
                ) : !booksLoading && books.length > 0 ? (
                  <div className={styles.targetActions}>
                    <Button
                      type="button"
                      variant="secondary"
                      compact
                      disabled={saving}
                      onClick={() => setPickerOpen(true)}
                    >
                      选择已有单词本…
                    </Button>
                    <span className={styles.targetHint}>
                      当前未选择学习本，可指定目标词本或暂不加入。
                    </span>
                  </div>
                ) : !booksLoading ? (
                  <p className={styles.targetHint}>
                    当前暂无单词本，创建后将保存到本地自定义词库，不会自动新建单词本。
                  </p>
                ) : null}
              </section>
            )}

            <Button
              type="submit"
              fullWidth
              busy={saving}
              disabled={!isEditMode && !trimmedWord}
            >
              {isEditMode ? '保存修改' : '创建词条'}
            </Button>
          </form>
        </Card>
      </div>

      <WordbookPicker
        open={pickerOpen}
        title="选择目标单词本"
        subtitle="仅将新词条加入所选单词本，不会改变当前学习词本。"
        selectedId={selectedTargetBook?.id ?? null}
        allowCreate={false}
        onSelect={(book) => {
          if (effectiveActiveBook && book.id === effectiveActiveBook.id) {
            setChosenOtherBook(null);
            setTargetMode('active');
          } else {
            setChosenOtherBook(book);
            setTargetMode('other');
          }
        }}
        onClose={() => setPickerOpen(false)}
      />
    </>
  );
}
