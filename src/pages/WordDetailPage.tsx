import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { EmptyState } from '../components/EmptyState';
import {
  customEditPath,
  describeError,
  isWordId,
  splitLines,
  tagLabel,
} from '../components/format';
import { InlineMessage } from '../components/InlineMessage';
import { NavBar } from '../components/NavBar';
import { PronounceButtons } from '../components/PronounceButtons';
import { Spinner } from '../components/Spinner';
import { Tag } from '../components/Tag';
import { TextArea } from '../components/TextField';
import { useToast } from '../components/Toast';
import { WordbookPicker } from '../components/WordbookPicker';
import { useDictionaryStatus } from '../hooks/useDictionaryStatus';
import { useSettings } from '../hooks/useSettings';
import { useWordbooks } from '../hooks/useWordbooks';
import {
  deleteCustomWord,
  deleteWordNote,
  DictionaryError,
  getWordDetails,
  saveWordNote,
  type WordDetails,
} from '../services/dictionary';
import { addWordbookWords } from '../services/wordbooks';
import type { Wordbook, WordId, WordNote } from '../types';
import styles from './WordDetailPage.module.css';

function renderMeaningLine(line: string, index: number, className: string) {
  const match = /^([a-z]{1,5}\.)\s+(.+)$/i.exec(line);
  if (match) {
    return (
      <p key={`${index}-${line}`} className={className}>
        <span className={styles.posPrefix}>{match[1]}</span>
        <span>{match[2]}</span>
      </p>
    );
  }
  return (
    <p key={`${index}-${line}`} className={className}>
      {line}
    </p>
  );
}

export function WordDetailPage() {
  const { wordId: rawWordId } = useParams();
  const wordId = isWordId(rawWordId) ? rawWordId : null;
  return <WordDetail key={wordId ?? 'invalid'} validWordId={wordId} />;
}

function WordDetail({ validWordId }: { validWordId: WordId | null }) {
  const navigate = useNavigate();
  const location = useLocation();
  const { settings } = useSettings();
  const { view } = useDictionaryStatus();
  const { active } = useWordbooks();
  const { showToast } = useToast();

  const [details, setDetails] = useState<WordDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [addingActive, setAddingActive] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const addingActiveRef = useRef(false);

  const [deleteCustomOpen, setDeleteCustomOpen] = useState(false);
  const [deletingCustom, setDeletingCustom] = useState(false);
  const [customDeleteError, setCustomDeleteError] = useState<string | null>(null);
  const deletingCustomRef = useRef(false);

  const [editingNote, setEditingNote] = useState(false);
  const [noteText, setNoteText] = useState('');
  const [examplesText, setExamplesText] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);
  const [noteToDelete, setNoteToDelete] = useState<WordNote | null>(null);
  const [deletingNote, setDeletingNote] = useState(false);
  const noteActionRef = useRef(false);
  const noteAtEditRef = useRef<WordNote | null>(null);

  const aliveRef = useRef(true);
  const detailSeqRef = useRef(0);
  const editingNoteRef = useRef(false);
  editingNoteRef.current = editingNote;
  const activeVersionRef = useRef<string | null>(view.activeVersion);
  activeVersionRef.current = view.activeVersion;
  const loadedSnapshotRef = useRef<{ wordId: WordId; version: string | null } | null>(null);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const loadDetails = useCallback(async (id: WordId) => {
    const seq = ++detailSeqRef.current;
    const versionAtFetch = activeVersionRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const result = await getWordDetails(id);
      if (!aliveRef.current || seq !== detailSeqRef.current) return;
      loadedSnapshotRef.current = { wordId: id, version: versionAtFetch };
      setDetails(result);
    } catch (err: unknown) {
      if (!aliveRef.current || seq !== detailSeqRef.current) return;
      if (err instanceof DictionaryError && err.code === 'INVALID_INPUT') {
        setDetails(null);
      } else {
        setLoadError(describeError(err));
      }
    } finally {
      if (aliveRef.current && seq === detailSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (validWordId) {
      void loadDetails(validWordId);
    } else {
      setLoading(false);
    }
  }, [validWordId, loadDetails]);

  // Silently refresh builtin dictionary fields when active dictionary version changes,
  // without resetting or overwriting in-progress note editing.
  useEffect(() => {
    if (!validWordId || loading || savingNote || deletingNote || deletingCustom) {
      return;
    }
    const last = loadedSnapshotRef.current;
    if (!last || last.wordId !== validWordId || last.version === view.activeVersion) {
      return;
    }

    const seq = ++detailSeqRef.current;
    const targetVersion = view.activeVersion;
    void getWordDetails(validWordId).then(
      (result) => {
        if (!aliveRef.current || seq !== detailSeqRef.current) return;
        if (!result && editingNoteRef.current) return;
        loadedSnapshotRef.current = { wordId: validWordId, version: targetVersion };
        setDetails((prev) => {
          if (!result) return result;
          if (editingNoteRef.current && prev && prev.wordId === result.wordId) {
            return { ...result, note: prev.note };
          }
          return result;
        });
      },
      () => {
        // Ignore silent background refresh errors; existing loaded details remain intact.
      },
    );
  }, [validWordId, view.activeVersion, loading, editingNote, savingNote, deletingNote, deletingCustom]);

  const handleAddToBook = async (book: Wordbook) => {
    if (!details) return;
    const result = await addWordbookWords(book.id, [details.wordId]);
    if (result.added > 0) {
      showToast(`已加入「${book.name}」`);
    } else {
      showToast(`已在「${book.name}」中`);
    }
  };

  const handleAddActive = async () => {
    if (!active || !details || addingActive || addingActiveRef.current) return;
    addingActiveRef.current = true;
    setAddingActive(true);
    try {
      await handleAddToBook(active);
    } catch (err: unknown) {
      showToast(describeError(err));
    } finally {
      addingActiveRef.current = false;
      if (aliveRef.current) {
        setAddingActive(false);
      }
    }
  };

  const handleConfirmDeleteCustom = async () => {
    if (!details || deletingCustomRef.current || noteActionRef.current) return;
    deletingCustomRef.current = true;
    detailSeqRef.current += 1;
    setDeletingCustom(true);
    setCustomDeleteError(null);
    const targetWordId = details.wordId;
    try {
      const deleted = await deleteCustomWord(targetWordId);
      if (!aliveRef.current) return;
      setDeleteCustomOpen(false);
      if (deleted) {
        const refreshed = await getWordDetails(targetWordId);
        if (!aliveRef.current) return;
        if (!refreshed) {
          showToast('已删除自定义词条');
          if (location.key !== 'default') {
            void navigate(-1);
          } else {
            void navigate('/search', { replace: true });
          }
          return;
        }
        setDetails(refreshed);
        showToast('已删除自定义词条');
      }
    } catch (err: unknown) {
      if (!aliveRef.current) return;
      setDeleteCustomOpen(false);
      const message = describeError(err);
      setCustomDeleteError(message);
      showToast(message);
    } finally {
      deletingCustomRef.current = false;
      if (aliveRef.current) {
        setDeletingCustom(false);
      }
    }
  };

  const startEditNote = () => {
    if (!details || noteActionRef.current || deletingCustomRef.current) return;
    noteAtEditRef.current = details.note;
    setNoteText(details.note?.text ?? '');
    setExamplesText((details.note?.examples ?? []).join('\n'));
    setNoteError(null);
    setEditingNote(true);
  };

  const showChangedNote = async (wordId: WordId) => {
    setEditingNote(false);
    setNoteToDelete(null);
    setNoteError('笔记已在其他页面修改。请查看最新内容后重新操作。');
    await loadDetails(wordId);
  };

  const handleSaveNote = async (event: FormEvent) => {
    event.preventDefault();
    if (!details || noteActionRef.current || deletingCustomRef.current) return;

    const trimmedText = noteText.trim();
    const cleanExamples = splitLines(examplesText);
    const isBlank = trimmedText.length === 0 && cleanExamples.length === 0;

    const targetWordId = details.wordId;
    const note = noteAtEditRef.current;
    if (isBlank && !note) {
      setNoteError(null);
      setEditingNote(false);
      return;
    }

    noteActionRef.current = true;
    detailSeqRef.current += 1;
    setSavingNote(true);
    setNoteError(null);

    try {
      if (isBlank && note) {
        const deleted = await deleteWordNote(targetWordId, note);
        if (!aliveRef.current) return;
        if (!deleted) {
          await showChangedNote(targetWordId);
          return;
        }
        setDetails((prev) =>
          prev && prev.wordId === targetWordId ? { ...prev, note: null } : prev,
        );
        setEditingNote(false);
        showToast('已删除笔记');
      } else {
        const saved = await saveWordNote(targetWordId, {
          text: trimmedText,
          examples: cleanExamples,
        });
        if (!aliveRef.current) return;
        setDetails((prev) =>
          prev && prev.wordId === targetWordId ? { ...prev, note: saved } : prev,
        );
        setEditingNote(false);
        showToast('笔记已保存');
      }
    } catch (err: unknown) {
      if (aliveRef.current) {
        setNoteError(describeError(err));
      }
    } finally {
      noteActionRef.current = false;
      if (aliveRef.current) {
        setSavingNote(false);
      }
    }
  };

  const handleDeleteNote = async () => {
    if (!noteToDelete || noteActionRef.current || deletingCustomRef.current) return;
    noteActionRef.current = true;
    detailSeqRef.current += 1;
    setDeletingNote(true);
    setNoteError(null);
    const targetWordId = noteToDelete.wordId;
    try {
      const deleted = await deleteWordNote(targetWordId, noteToDelete);
      if (!aliveRef.current) return;
      if (!deleted) {
        await showChangedNote(targetWordId);
        return;
      }
      setDetails((prev) =>
        prev && prev.wordId === targetWordId ? { ...prev, note: null } : prev,
      );
      setNoteToDelete(null);
      setEditingNote(false);
      showToast('已删除笔记');
    } catch (err: unknown) {
      if (aliveRef.current) {
        setNoteError(describeError(err));
        setNoteToDelete(null);
      }
    } finally {
      noteActionRef.current = false;
      if (aliveRef.current) {
        setDeletingNote(false);
      }
    }
  };

  if (loading) {
    return (
      <>
        <NavBar title="词条详情" fallbackPath="/search" />
        <div className={styles.page}>
          <div className={styles.loadingWrap}>
            <Spinner size={20} />
            <span>正在加载词条…</span>
          </div>
        </div>
      </>
    );
  }

  if (loadError) {
    return (
      <>
        <NavBar title="词条详情" fallbackPath="/search" />
        <div className={styles.page}>
          <InlineMessage tone="error">{loadError}</InlineMessage>
          {validWordId && (
            <Button variant="secondary" onClick={() => void loadDetails(validWordId)}>
              重试
            </Button>
          )}
        </div>
      </>
    );
  }

  if (!details) {
    return (
      <>
        <NavBar title="词条详情" fallbackPath="/search" />
        <div className={styles.page}>
          <EmptyState
            icon="search"
            title="找不到这个词条"
            description="该词条可能已被删除，或标识格式不正确。"
            actions={
              <Button
                variant="secondary"
                onClick={() => {
                  if (location.key !== 'default') {
                    void navigate(-1);
                  } else {
                    void navigate('/search', { replace: true });
                  }
                }}
              >
                返回
              </Button>
            }
          />
        </div>
      </>
    );
  }

  const dict = details.dictionary;
  const custom = details.custom;
  const note = details.note;
  const headerPhonetic = custom?.phonetic?.trim() || dict?.phonetic || '';
  const hasTags =
    Boolean(dict?.tags.length) ||
    Boolean(dict && dict.collins > 0) ||
    Boolean(dict?.oxford);

  const dictTranslations = dict ? splitLines(dict.translation) : [];
  const dictDefinitions = dict ? splitLines(dict.definition) : [];
  const dictPos = dict?.partOfSpeech.trim() ?? '';
  const dictInflections = dict?.inflections ?? [];

  const customTranslations = custom ? splitLines(custom.translation) : [];
  const customDefinitions = custom?.definition ? splitLines(custom.definition) : [];
  const customPhonetic = custom?.phonetic?.trim() ?? '';
  const customPos = custom?.partOfSpeech?.trim() ?? '';
  const customHasAnyField =
    customTranslations.length > 0 ||
    customDefinitions.length > 0 ||
    Boolean(customPhonetic) ||
    Boolean(customPos);

  const hasNoteRecord = note !== null;
  const noteExamples = note?.examples.filter((example) => example.trim()) ?? [];
  const hasNoteContent = Boolean(
    note && (note.text.trim().length > 0 || noteExamples.length > 0),
  );

  return (
    <>
      <NavBar fallbackPath="/search" />

      <div className={styles.page}>
        <Card className={styles.headerCard}>
          <h1 className={styles.word}>{details.word}</h1>

          {headerPhonetic && (
            <div className={styles.phoneticRow}>
              <span className={styles.phoneticLabel}>音标</span>
              <span>/{headerPhonetic}/</span>
            </div>
          )}

          <PronounceButtons
            word={details.word}
            preferredAccent={settings?.pronunciation ?? 'en-GB'}
          />

          {hasTags && dict && (
            <div className={styles.tagsRow}>
              {dict.tags.map((tag) => (
                <Tag key={tag} tone={tag.toLowerCase() === 'ky' ? 'primary' : 'default'}>
                  {tagLabel(tag)}
                </Tag>
              ))}
              {dict.collins > 0 && <Tag>柯林斯 {dict.collins} 星</Tag>}
              {dict.oxford && <Tag>牛津核心词</Tag>}
            </div>
          )}
        </Card>

        {custom && (
          <Card className={styles.sectionCard}>
            <div className={styles.sectionHead}>
              <h2 className={styles.sectionTitle}>
                <span>自定义释义</span>
                <Tag tone="primary">自定义</Tag>
              </h2>
            </div>

            {customHasAnyField ? (
              <>
                {customPhonetic && (
                  <div className={styles.fieldBlock}>
                    <span className={styles.fieldLabel}>音标</span>
                    <p className={styles.line}>/{customPhonetic}/</p>
                  </div>
                )}
                {customPos && (
                  <div className={styles.fieldBlock}>
                    <span className={styles.fieldLabel}>词性</span>
                    <p className={styles.line}>{customPos}</p>
                  </div>
                )}
                {customTranslations.length > 0 && (
                  <div className={styles.fieldBlock}>
                    <span className={styles.fieldLabel}>中文释义</span>
                    <div className={styles.lines}>
                      {customTranslations.map((line, i) => (
                        <p key={`${i}-${line}`} className={styles.line}>
                          {line}
                        </p>
                      ))}
                    </div>
                  </div>
                )}
                {customDefinitions.length > 0 && (
                  <div className={styles.fieldBlock}>
                    <span className={styles.fieldLabel}>英文释义</span>
                    <div className={styles.lines}>
                      {customDefinitions.map((line, i) => (
                        <p key={`${i}-${line}`} className={styles.enLine}>
                          {line}
                        </p>
                      ))}
                    </div>
                  </div>
                )}
              </>
            ) : (
              <p className={styles.emptyHint}>尚未填写自定义释义。</p>
            )}

            {customDeleteError && (
              <InlineMessage tone="error">{customDeleteError}</InlineMessage>
            )}

            <div className={styles.inlineActions}>
              <Button
                variant="secondary"
                compact
                onClick={() => void navigate(customEditPath(details.wordId))}
              >
                编辑
              </Button>
              <Button
                variant="dangerTint"
                compact
                onClick={() => setDeleteCustomOpen(true)}
              >
                删除自定义词条
              </Button>
            </div>
          </Card>
        )}

        {dict && (
          <Card className={styles.sectionCard}>
            {dictTranslations.length > 0 && (
              <div className={styles.fieldBlock}>
                <h2 className={styles.fieldLabel}>中文释义</h2>
                <div className={styles.lines}>
                  {dictTranslations.map((line, i) => renderMeaningLine(line, i, styles.line))}
                </div>
              </div>
            )}

            {dictDefinitions.length > 0 && (
              <div className={styles.fieldBlock}>
                <h2 className={styles.fieldLabel}>英文释义</h2>
                <div className={styles.lines}>
                  {dictDefinitions.map((line, i) => renderMeaningLine(line, i, styles.enLine))}
                </div>
              </div>
            )}

            {dictPos && (
              <div className={styles.fieldBlock}>
                <h2 className={styles.fieldLabel}>词性</h2>
                <p className={styles.line}>{dictPos}</p>
              </div>
            )}

            {dictInflections.length > 0 && (
              <div className={styles.fieldBlock}>
                <h2 className={styles.fieldLabel}>词形变化</h2>
                <div className={styles.inflections}>
                  {dictInflections.map((item, idx) => (
                    <span
                      key={`${item.label}-${item.form}-${idx}`}
                      className={styles.inflectionChip}
                    >
                      <span className={styles.inflectionLabel}>{item.label}：</span>
                      <span className={styles.inflectionForm}>{item.form}</span>
                    </span>
                  ))}
                </div>
              </div>
            )}
          </Card>
        )}

        {!dict && !custom && (
          <Card className={styles.sectionCard}>
            <p className={styles.emptyHint}>暂无释义</p>
            <div className={styles.inlineActions}>
              <Button
                variant="secondary"
                compact
                onClick={() => void navigate(customEditPath(details.wordId))}
              >
                添加释义
              </Button>
            </div>
          </Card>
        )}

        <Card className={styles.sectionCard} role="region" aria-label="我的笔记">
          <div className={styles.sectionHead}>
            <h2 className={styles.sectionTitle}>我的笔记</h2>
            {!editingNote && (
              <Button variant="plain" compact onClick={startEditNote}>
                {hasNoteContent ? '编辑' : '添加笔记'}
              </Button>
            )}
          </div>

          {noteError && <InlineMessage tone="error">{noteError}</InlineMessage>}

          {editingNote ? (
            <form className={styles.noteForm} onSubmit={(e) => void handleSaveNote(e)}>
              <TextArea
                label="笔记"
                placeholder="记录助记方法、搭配或易混点…"
                value={noteText}
                onChange={(e) => setNoteText(e.target.value)}
                disabled={savingNote}
              />
              <TextArea
                label="我的例句（每行一句）"
                placeholder="每行输入一条自己的例句"
                value={examplesText}
                onChange={(e) => setExamplesText(e.target.value)}
                disabled={savingNote}
              />
              <div className={styles.inlineActions}>
                <Button type="submit" busy={savingNote}>
                  保存笔记
                </Button>
                <Button
                  variant="secondary"
                  disabled={savingNote}
                  onClick={() => setEditingNote(false)}
                >
                  取消
                </Button>
              </div>
            </form>
          ) : hasNoteContent && note ? (
            <>
              {note.text.trim() && (
                <div className={styles.fieldBlock}>
                  <span className={styles.fieldLabel}>笔记</span>
                  <p className={styles.noteText}>{note.text}</p>
                </div>
              )}
              {noteExamples.length > 0 && (
                <div className={styles.fieldBlock}>
                  <span className={styles.fieldLabel}>我的例句</span>
                  <ul className={styles.examples}>
                    {noteExamples.map((example, idx) => (
                      <li key={`${idx}-${example}`} className={styles.exampleItem}>
                        {example}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <div className={styles.inlineActions}>
                <Button
                  variant="dangerTint"
                  compact
                  disabled={savingNote || deletingNote}
                  onClick={() => setNoteToDelete(note)}
                >
                  删除笔记
                </Button>
              </div>
            </>
          ) : hasNoteRecord ? (
            <>
              <p className={styles.emptyHint}>
                存在一条空白笔记记录，清理后即可解除对词条的笔记引用。
              </p>
              <div className={styles.inlineActions}>
                <Button
                  variant="dangerTint"
                  compact
                  disabled={savingNote || deletingNote}
                  onClick={() => setNoteToDelete(note)}
                >
                  清理空白笔记
                </Button>
              </div>
            </>
          ) : (
            <p className={styles.emptyHint}>还没有笔记，可以记录助记法或自己的例句。</p>
          )}
        </Card>

        <div className={styles.bottomActions}>
          {active ? (
            <>
              <Button fullWidth busy={addingActive} onClick={() => void handleAddActive()}>
                加入「{active.name}」
              </Button>
              <Button
                variant="secondary"
                fullWidth
                onClick={() => setPickerOpen(true)}
              >
                加入其他单词本…
              </Button>
            </>
          ) : (
            <Button fullWidth onClick={() => setPickerOpen(true)}>
              加入单词本…
            </Button>
          )}
        </div>
      </div>

      <WordbookPicker
        open={pickerOpen}
        title="选择目标单词本"
        onSelect={handleAddToBook}
        onClose={() => setPickerOpen(false)}
      />

      <ConfirmDialog
        open={deleteCustomOpen}
        title="删除自定义词条"
        description={
          dict
            ? `确定删除「${details.word}」的自定义释义吗？删除后将显示词典释义。`
            : `确定删除自定义词条「${details.word}」吗？若该词仍被单词本、笔记或学习记录引用，将保留词条以保护数据。`
        }
        confirmLabel="删除"
        danger
        busy={deletingCustom}
        onConfirm={() => void handleConfirmDeleteCustom()}
        onCancel={() => setDeleteCustomOpen(false)}
      />

      <ConfirmDialog
        open={noteToDelete !== null}
        title="删除笔记"
        description={`确定删除「${details.word}」的个人笔记和例句吗？此操作无法撤销。`}
        confirmLabel="删除"
        danger
        busy={deletingNote}
        onConfirm={() => void handleDeleteNote()}
        onCancel={() => setNoteToDelete(null)}
      />
    </>
  );
}
