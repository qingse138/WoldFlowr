import { useDataGeneration } from '../hooks/useDataGeneration';
import { trackAppWrite } from '../lib/app-writes';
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
import { TextArea, TextField } from '../components/TextField';
import { useToast } from '../components/Toast';
import { useWordbooks } from '../hooks/useWordbooks';
import { DataGenerationError, getDataGeneration, type DataGeneration } from '../services/data-generation';
import {
  DictionaryError,
  getWordDetails,
  lookupWord,
  saveCustomWord,
  type WordDetails,
  type WordLookupResult,
} from '../services/dictionary';
import { addWordbookWords } from '../services/wordbooks';
import type { WordId } from '../types';
import styles from './CustomWordEditorPage.module.css';

type SaveResult =
  | { kind: 'saved'; wordId: WordId; message: string }
  | { kind: 'reload'; message: string };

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
  const { active, refresh } = useWordbooks();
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
  const [addToActive, setAddToActive] = useState(true);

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

  function showSaveError(err: unknown) {
    if (!aliveRef.current) return;
    if (err instanceof DataGenerationError) {
      setSaveResult({ kind: 'reload', message: err.message });
      return;
    }
    setEditConflict(err instanceof DictionaryError && err.code === 'CUSTOM_WORD_CHANGED');
    setError(describeError(err));
  }

  const commitSave = trackAppWrite(async (spelling: string, ownsLock = false) => {
    if (!ownsLock) {
      if (saving || savingRef.current) return;
      savingRef.current = true;
    }
    setSaving(true);
    setError(null);
    const target = !isEditMode && addToActive ? active : null;
    try {
      const saved = await saveCustomWord(
        { word: spelling, phonetic, partOfSpeech, translation, definition },
        isEditMode ? editTarget?.custom : undefined, generation,
      );

      let message = null;
      if (target) {
        try {
          await addWordbookWords(target.id, [saved.id], generation);
        } catch (err: unknown) {
          if (err instanceof DataGenerationError) throw err;
          message = `词条已保存。加入「${target.name}」失败。${describeError(err)}`;
        }
        if (!message && aliveRef.current && !(await refresh())) {
          message = `词条已保存并加入「${target.name}」。词本列表刷新失败，请在重新打开页面后核对。`;
        }
      }

      if (!aliveRef.current) return;
      await checkResultGeneration(generation);
      if (!aliveRef.current) return;
      if (message) {
        setSaveResult({ kind: 'saved', wordId: saved.id, message });
        return;
      }
      showToast(isEditMode ? '已保存修改' : '已创建自定义词条');
      void navigate(wordPath(saved.id), { replace: true });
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
          <InlineMessage tone={saveResult.kind === 'saved' ? 'warning' : 'error'}>{saveResult.message}</InlineMessage>
          <div className={styles.conflictActions}>
            {saveResult.kind === 'saved' ? (
              <Button busy={saving} onClick={() => void openSavedWord(saveResult.wordId)}>查看已保存词条</Button>
            ) : (
              <Button onClick={() => window.location.reload()}>重新打开页面</Button>
            )}
          </div>
        </div>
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

            {!isEditMode && active && (
              <label className={styles.checkboxRow}>
                <input
                  type="checkbox"
                  className={styles.checkbox}
                  checked={addToActive}
                  onChange={(e) => setAddToActive(e.target.checked)}
                  disabled={saving}
                />
                <span>同时加入当前单词本「{active.name}」</span>
              </label>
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
    </>
  );
}
