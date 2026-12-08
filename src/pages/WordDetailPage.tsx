import { useCallback, useEffect, useState, type FormEvent } from 'react';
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
import type { Wordbook, WordId } from '../types';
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
  const navigate = useNavigate();
  const location = useLocation();
  const { settings } = useSettings();
  const { active } = useWordbooks();
  const { showToast } = useToast();

  const validWordId: WordId | null = isWordId(rawWordId) ? rawWordId : null;

  const [details, setDetails] = useState<WordDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [addingActive, setAddingActive] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);

  const [deleteCustomOpen, setDeleteCustomOpen] = useState(false);
  const [deletingCustom, setDeletingCustom] = useState(false);
  const [customDeleteError, setCustomDeleteError] = useState<string | null>(null);

  const [editingNote, setEditingNote] = useState(false);
  const [noteText, setNoteText] = useState('');
  const [examplesText, setExamplesText] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);
  const [deleteNoteOpen, setDeleteNoteOpen] = useState(false);
  const [deletingNote, setDeletingNote] = useState(false);

  const loadDetails = useCallback(async (id: WordId) => {
    setLoading(true);
    setLoadError(null);
    try {
      const result = await getWordDetails(id);
      setDetails(result);
    } catch (err: unknown) {
      if (err instanceof DictionaryError && err.code === 'INVALID_INPUT') {
        setDetails(null);
      } else {
        setLoadError(describeError(err));
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setEditingNote(false);
    setCustomDeleteError(null);
    setNoteError(null);

    if (!validWordId) {
      setDetails(null);
      setLoading(false);
      return;
    }

    let alive = true;
    setLoading(true);
    setLoadError(null);
    void getWordDetails(validWordId).then(
      (result) => {
        if (alive) {
          setDetails(result);
          setLoading(false);
        }
      },
      (err: unknown) => {
        if (alive) {
          if (err instanceof DictionaryError && err.code === 'INVALID_INPUT') {
            setDetails(null);
          } else {
            setLoadError(describeError(err));
          }
          setLoading(false);
        }
      },
    );

    return () => {
      alive = false;
    };
  }, [validWordId]);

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
    if (!active || !details || addingActive) return;
    setAddingActive(true);
    try {
      await handleAddToBook(active);
    } catch (err: unknown) {
      showToast(describeError(err));
    } finally {
      setAddingActive(false);
    }
  };

  const handleConfirmDeleteCustom = async () => {
    if (!details || deletingCustom) return;
    setDeletingCustom(true);
    setCustomDeleteError(null);
    try {
      const deleted = await deleteCustomWord(details.wordId);
      setDeleteCustomOpen(false);
      if (deleted) {
        const refreshed = await getWordDetails(details.wordId);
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
      setDeleteCustomOpen(false);
      const message = describeError(err);
      setCustomDeleteError(message);
      showToast(message);
    } finally {
      setDeletingCustom(false);
    }
  };

  const startEditNote = () => {
    setNoteText(details?.note?.text ?? '');
    setExamplesText((details?.note?.examples ?? []).join('\n'));
    setNoteError(null);
    setEditingNote(true);
  };

  const handleSaveNote = async (event: FormEvent) => {
    event.preventDefault();
    if (!details || savingNote) return;
    setSavingNote(true);
    setNoteError(null);
    try {
      const saved = await saveWordNote(details.wordId, {
        text: noteText,
        examples: splitLines(examplesText),
      });
      setDetails({ ...details, note: saved });
      setEditingNote(false);
      showToast('笔记已保存');
    } catch (err: unknown) {
      setNoteError(describeError(err));
    } finally {
      setSavingNote(false);
    }
  };

  const handleDeleteNote = async () => {
    if (!details || deletingNote) return;
    setDeletingNote(true);
    try {
      await deleteWordNote(details.wordId);
      setDetails({ ...details, note: null });
      setDeleteNoteOpen(false);
      setEditingNote(false);
      showToast('已删除笔记');
    } catch (err: unknown) {
      setNoteError(describeError(err));
      setDeleteNoteOpen(false);
    } finally {
      setDeletingNote(false);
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
  const headerPhonetic = dict?.phonetic || custom?.phonetic || '';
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

  const hasNoteContent = Boolean(
    note && (note.text.trim().length > 0 || note.examples.length > 0),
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

        <Card className={styles.sectionCard}>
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
              {note.examples.length > 0 && (
                <div className={styles.fieldBlock}>
                  <span className={styles.fieldLabel}>我的例句</span>
                  <ul className={styles.examples}>
                    {note.examples.map((example, idx) => (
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
                  onClick={() => setDeleteNoteOpen(true)}
                >
                  删除笔记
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
        open={deleteNoteOpen}
        title="删除笔记"
        description={`确定删除「${details.word}」的个人笔记和例句吗？此操作无法撤销。`}
        confirmLabel="删除"
        danger
        busy={deletingNote}
        onConfirm={() => void handleDeleteNote()}
        onCancel={() => setDeleteNoteOpen(false)}
      />
    </>
  );
}
