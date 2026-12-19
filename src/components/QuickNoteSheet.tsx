import { useEffect, useRef, useState, type FormEvent } from 'react';
import { trackAppWrite } from '../lib/app-writes';
import {
  DataGenerationError,
  getDataGeneration,
  type DataGeneration,
} from '../services/data-generation';
import { deleteWordNote, getWordDetails, saveWordNote } from '../services/dictionary';
import type { WordId, WordNote } from '../types';
import { Button } from './Button';
import { describeError, splitLines } from './format';
import { InlineMessage } from './InlineMessage';
import { Sheet } from './Sheet';
import { TextArea } from './TextField';
import styles from './StudyPractice.module.css';

function sameNoteSnapshot(left: WordNote | null, right: WordNote | null): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  if (
    left.wordId !== right.wordId ||
    left.text !== right.text ||
    left.updatedAt !== right.updatedAt ||
    left.examples.length !== right.examples.length
  ) {
    return false;
  }
  return left.examples.every((item, index) => item === right.examples[index]);
}

function sameExamples(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((item, index) => item === right[index]);
}

type VerifiedNoteRead =
  | { kind: 'ok'; note: WordNote | null }
  | { kind: 'generation-changed' }
  | { kind: 'error'; message: string };

type ConflictState =
  | { kind: 'read-failed'; message: string }
  | { kind: 'loaded'; note: WordNote | null };

async function readVerifiedLatestNote(
  targetWordId: WordId,
  targetGeneration: DataGeneration,
): Promise<VerifiedNoteRead> {
  try {
    // Always verify persisted generation AFTER the business read completes,
    // never concurrently via Promise.all, so a no-broadcast restore during
    // or before the read is always caught with higher priority than note conflict.
    const latestDetails = await getWordDetails(targetWordId);
    const liveGeneration = await getDataGeneration();
    if (liveGeneration !== targetGeneration) {
      return { kind: 'generation-changed' };
    }
    return { kind: 'ok', note: latestDetails?.note ?? null };
  } catch (err: unknown) {
    if (err instanceof DataGenerationError && err.code === 'generation-changed') {
      return { kind: 'generation-changed' };
    }
    return { kind: 'error', message: describeError(err) };
  }
}

function conflictLoadedMessage(note: WordNote | null): string {
  if (note === null) {
    return '该词条的笔记已在其他页面被删除，已保留当前草稿。可点击「加载最新笔记」确认最新空状态后继续编辑。';
  }
  return '该词条的笔记已在其他页面修改，已保留当前草稿且未覆盖他页更改。请先加载最新笔记后再重新编辑。';
}

export interface QuickNoteSheetProps {
  open: boolean;
  wordId: WordId;
  wordText: string;
  generation: DataGeneration;
  initialNote: WordNote | null;
  onClose: () => void;
  onSaved: (wordId: WordId, note: WordNote | null) => void;
  onConflictRefresh?: (wordId: WordId, latestNote: WordNote | null) => void;
  onGenerationExpired?: () => void;
}

export function QuickNoteSheet({
  open,
  wordId,
  wordText,
  generation,
  initialNote,
  onClose,
  onSaved,
  onConflictRefresh,
  onGenerationExpired,
}: QuickNoteSheetProps) {
  const [noteText, setNoteText] = useState(initialNote?.text ?? '');
  const [examplesText, setExamplesText] = useState((initialNote?.examples ?? []).join('\n'));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflictState, setConflictState] = useState<ConflictState | null>(null);
  const [generationExpired, setGenerationExpired] = useState(false);

  const boundRef = useRef<{ wordId: WordId; generation: DataGeneration; initialNote: WordNote | null }>({
    wordId,
    generation,
    initialNote,
  });
  const savingRef = useRef(false);
  const aliveRef = useRef(true);
  const textAreaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const enterGenerationExpired = () => {
    setConflictState(null);
    setGenerationExpired(true);
    setError('学习数据已恢复，当前旧笔记草稿不可提交。请关闭并重新核对后再编辑。');
    onGenerationExpired?.();
  };

  const handleRetryConflictRead = async () => {
    if (savingRef.current || generationExpired || conflictState?.kind !== 'read-failed') return;
    const { wordId: targetWordId, generation: targetGeneration } = boundRef.current;

    savingRef.current = true;
    setSaving(true);
    setError(null);

    try {
      const verified = await readVerifiedLatestNote(targetWordId, targetGeneration);
      if (!aliveRef.current) return;
      if (verified.kind === 'generation-changed') {
        enterGenerationExpired();
        return;
      }
      if (verified.kind === 'error') {
        setConflictState({ kind: 'read-failed', message: verified.message });
        setError(
          `重新读取最新笔记失败：${verified.message}。已保留原草稿与原笔记展示，请稍后重试读取。`,
        );
        return;
      }
      setConflictState({ kind: 'loaded', note: verified.note });
      setError(conflictLoadedMessage(verified.note));
      onConflictRefresh?.(targetWordId, verified.note);
    } finally {
      savingRef.current = false;
      if (aliveRef.current) {
        setSaving(false);
      }
    }
  };

  const handleSubmit = trackAppWrite(async (event?: FormEvent) => {
    event?.preventDefault();
    if (savingRef.current || generationExpired || conflictState !== null) return;

    const { wordId: targetWordId, generation: targetGeneration, initialNote: expectedNote } = boundRef.current;
    const trimmedText = noteText.trim();
    const cleanExamples = splitLines(examplesText);
    const isBlank = trimmedText.length === 0 && cleanExamples.length === 0;

    // Zero writes when nothing actually changed
    const origText = expectedNote?.text.trim() ?? '';
    const origExamples = expectedNote?.examples.map((item) => item.trim()).filter(Boolean) ?? [];
    if (trimmedText === origText && sameExamples(cleanExamples, origExamples)) {
      setError(null);
      onClose();
      return;
    }

    if (isBlank && !expectedNote) {
      setError(null);
      onClose();
      return;
    }

    savingRef.current = true;
    setSaving(true);
    setError(null);
    setConflictState(null);

    try {
      if (isBlank && expectedNote) {
        const deleted = await deleteWordNote(targetWordId, expectedNote, targetGeneration);
        if (!aliveRef.current) return;
        if (!deleted) {
          const verified = await readVerifiedLatestNote(targetWordId, targetGeneration);
          if (!aliveRef.current) return;
          if (verified.kind === 'generation-changed') {
            enterGenerationExpired();
            return;
          }
          if (verified.kind === 'error') {
            setConflictState({ kind: 'read-failed', message: verified.message });
            setError(
              `该词条的笔记已在其他页面修改，本次删除未生效，且重新读取最新笔记失败：${verified.message}。已保留草稿与原笔记展示，请重试读取。`,
            );
            return;
          }
          setConflictState({ kind: 'loaded', note: verified.note });
          setError(conflictLoadedMessage(verified.note));
          onConflictRefresh?.(targetWordId, verified.note);
          return;
        }
        onSaved(targetWordId, null);
        onClose();
        return;
      }

      // Pre-write freshness + generation check before calling saveWordNote.
      const verified = await readVerifiedLatestNote(targetWordId, targetGeneration);
      if (!aliveRef.current) return;
      if (verified.kind === 'generation-changed') {
        enterGenerationExpired();
        return;
      }
      if (verified.kind === 'error') {
        setError(`无法核对最新笔记：${verified.message}。草稿已保留，未覆盖原笔记，可重试保存。`);
        return;
      }
      if (!sameNoteSnapshot(verified.note, expectedNote)) {
        setConflictState({ kind: 'loaded', note: verified.note });
        setError(conflictLoadedMessage(verified.note));
        onConflictRefresh?.(targetWordId, verified.note);
        return;
      }

      const saved = await saveWordNote(
        targetWordId,
        { text: trimmedText, examples: cleanExamples },
        targetGeneration,
      );
      if (!aliveRef.current) return;
      onSaved(targetWordId, saved);
      onClose();
    } catch (err: unknown) {
      if (!aliveRef.current) return;
      if (err instanceof DataGenerationError && err.code === 'generation-changed') {
        enterGenerationExpired();
      } else {
        setError(`笔记保存失败：${describeError(err)}。草稿已保留，可重试保存。`);
      }
    } finally {
      savingRef.current = false;
      if (aliveRef.current) {
        setSaving(false);
      }
    }
  });

  const handleLoadLatest = () => {
    if (conflictState?.kind !== 'loaded' || saving || generationExpired) return;
    boundRef.current = {
      wordId: boundRef.current.wordId,
      generation: boundRef.current.generation,
      initialNote: conflictState.note,
    };
    setNoteText(conflictState.note?.text ?? '');
    setExamplesText((conflictState.note?.examples ?? []).join('\n'));
    setConflictState(null);
    setError(null);
  };

  return (
    <Sheet
      open={open}
      title={`我的笔记 · ${wordText}`}
      busy={saving}
      initialFocus={textAreaRef}
      onClose={() => {
        if (!saving) onClose();
      }}
    >
      <form className={styles.quickNoteForm} onSubmit={(e) => void handleSubmit(e)}>
        {error && <InlineMessage tone="error">{error}</InlineMessage>}
        <TextArea
          textareaRef={textAreaRef}
          label="笔记"
          placeholder="记录助记方法、搭配或易混点…"
          value={noteText}
          onChange={(e) => setNoteText(e.target.value)}
          disabled={saving || generationExpired}
        />
        <TextArea
          label="我的例句（每行一句）"
          placeholder="每行输入一条自己的例句"
          value={examplesText}
          onChange={(e) => setExamplesText(e.target.value)}
          disabled={saving || generationExpired}
        />
        <p className={styles.quickNoteHint}>
          保存或关闭笔记不会推进当前学习队列；清空全部内容并保存将删除该词条笔记。
        </p>
        <div className={styles.quickNoteActions}>
          {conflictState?.kind === 'read-failed' ? (
            <Button
              type="button"
              fullWidth
              busy={saving}
              disabled={generationExpired}
              onClick={() => void handleRetryConflictRead()}
            >
              重新读取最新笔记
            </Button>
          ) : conflictState?.kind === 'loaded' ? (
            <Button
              type="button"
              fullWidth
              disabled={saving || generationExpired}
              onClick={handleLoadLatest}
            >
              加载最新笔记
            </Button>
          ) : (
            <Button
              type="submit"
              fullWidth
              busy={saving}
              disabled={generationExpired}
            >
              {error ? '重试保存' : '保存笔记'}
            </Button>
          )}
          <Button
            type="button"
            variant="secondary"
            fullWidth
            disabled={saving}
            onClick={onClose}
          >
            取消
          </Button>
        </div>
      </form>
    </Sheet>
  );
}
