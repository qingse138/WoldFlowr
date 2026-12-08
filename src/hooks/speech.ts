import { useCallback, useState, useSyncExternalStore } from 'react';

export type Accent = 'en-GB' | 'en-US';

export type SpeakResult =
  | { ok: true }
  | { ok: false; message: string };

const EMPTY_VOICES: readonly SpeechSynthesisVoice[] = Object.freeze([]);

let cachedVoices: readonly SpeechSynthesisVoice[] = EMPTY_VOICES;
const listeners = new Set<() => void>();
let attachedSynthesis: SpeechSynthesis | null = null;

export function isSpeechSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    Boolean(window.speechSynthesis) &&
    'SpeechSynthesisUtterance' in window &&
    typeof window.SpeechSynthesisUtterance === 'function'
  );
}

function readVoicesFromBrowser(): readonly SpeechSynthesisVoice[] {
  if (!isSpeechSupported()) {
    return EMPTY_VOICES;
  }
  try {
    const list = window.speechSynthesis.getVoices();
    return Array.isArray(list) ? list : EMPTY_VOICES;
  } catch {
    return EMPTY_VOICES;
  }
}

function refreshVoices(): readonly SpeechSynthesisVoice[] {
  const next = readVoicesFromBrowser();
  const sameLength = next.length === cachedVoices.length;
  const sameItems =
    sameLength &&
    next.every(
      (voice, index) =>
        voice.voiceURI === cachedVoices[index]?.voiceURI &&
        voice.lang === cachedVoices[index]?.lang &&
        voice.localService === cachedVoices[index]?.localService &&
        voice.default === cachedVoices[index]?.default,
    );

  if (!sameItems) {
    cachedVoices = next.length === 0 ? EMPTY_VOICES : [...next];
    listeners.forEach((listener) => listener());
  }
  return cachedVoices;
}

function handleVoicesChanged() {
  refreshVoices();
}

function detachSynthesis() {
  if (!attachedSynthesis) {
    return;
  }
  if (typeof attachedSynthesis.removeEventListener === 'function') {
    attachedSynthesis.removeEventListener('voiceschanged', handleVoicesChanged);
  }
  attachedSynthesis = null;
}

function ensureAttached() {
  if (!isSpeechSupported()) {
    detachSynthesis();
    return;
  }
  const synth = window.speechSynthesis;
  if (attachedSynthesis && attachedSynthesis !== synth) {
    detachSynthesis();
  }
  if (!attachedSynthesis) {
    attachedSynthesis = synth;
    if (typeof synth.addEventListener === 'function') {
      synth.addEventListener('voiceschanged', handleVoicesChanged);
    }
  }
}

function subscribeVoices(listener: () => void): () => void {
  listeners.add(listener);
  ensureAttached();
  refreshVoices();

  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      detachSynthesis();
    }
  };
}

function getVoicesSnapshot(): readonly SpeechSynthesisVoice[] {
  return cachedVoices;
}

function getServerVoicesSnapshot(): readonly SpeechSynthesisVoice[] {
  return EMPTY_VOICES;
}

/** Test utility to reset module-level voice cache when mocking speechSynthesis. */
export function resetSpeechStore(): void {
  detachSynthesis();
  cachedVoices = EMPTY_VOICES;
}

export function accentDisplayName(accent: Accent): string {
  return accent === 'en-GB' ? '英音（en-GB）' : '美音（en-US）';
}

export function listLocalVoicesForAccent(
  voices: readonly SpeechSynthesisVoice[],
  accent: Accent,
): SpeechSynthesisVoice[] {
  const prefix = accent.toLowerCase();
  return voices
    .filter((voice) => {
      if (voice.localService !== true || typeof voice.lang !== 'string') {
        return false;
      }
      const normalized = voice.lang.replace(/_/gu, '-').toLowerCase();
      return normalized === prefix || normalized.startsWith(`${prefix}-`);
    })
    .sort((a, b) => Number(b.default) - Number(a.default));
}

export function pickLocalVoice(
  voices: readonly SpeechSynthesisVoice[],
  accent: Accent,
): SpeechSynthesisVoice | null {
  return listLocalVoicesForAccent(voices, accent)[0] ?? null;
}

let activeSpeakSeq = 0;

export function useSpeech() {
  const voices = useSyncExternalStore(
    subscribeVoices,
    getVoicesSnapshot,
    getServerVoicesSnapshot,
  );
  const supported = isSpeechSupported();
  const [speakingAccent, setSpeakingAccent] = useState<Accent | null>(null);
  const [error, setError] = useState<string | null>(null);

  const clearError = useCallback(() => setError(null), []);

  const getLocalVoices = useCallback(
    (accent: Accent) => listLocalVoicesForAccent(voices, accent),
    [voices],
  );

  const speak = useCallback((rawText: string, accent: Accent): SpeakResult => {
    const text = rawText.trim();
    if (!text) {
      return { ok: false, message: '没有可朗读的文本。' };
    }

    if (!isSpeechSupported()) {
      const message = '当前浏览器不支持语音朗读。';
      setError(message);
      return { ok: false, message };
    }

    const latestVoices = cachedVoices.length > 0 ? cachedVoices : refreshVoices();
    const voice = pickLocalVoice(latestVoices, accent);
    if (!voice) {
      const message = `本机没有可用的${accentDisplayName(accent)}本地语音。可在系统设置中下载英语语音，或在设置中切换口音。`;
      setSpeakingAccent(null);
      setError(message);
      return { ok: false, message };
    }

    const seq = ++activeSpeakSeq;
    setError(null);
    setSpeakingAccent(accent);

    try {
      const synth = window.speechSynthesis;
      synth.cancel();

      const utterance = new window.SpeechSynthesisUtterance(text);
      utterance.lang = accent;
      utterance.voice = voice;
      utterance.rate = 0.9;
      utterance.onend = () => {
        if (seq === activeSpeakSeq) {
          setSpeakingAccent(null);
        }
      };
      utterance.onerror = (event) => {
        if (seq === activeSpeakSeq) {
          setSpeakingAccent(null);
        }
        const errCode = (event as SpeechSynthesisErrorEvent).error;
        if (errCode !== 'interrupted' && errCode !== 'canceled') {
          setError('发音失败，请稍后重试。');
        }
      };

      synth.speak(utterance);
      return { ok: true };
    } catch {
      if (seq === activeSpeakSeq) {
        setSpeakingAccent(null);
      }
      const message = '发音失败，请稍后重试。';
      setError(message);
      return { ok: false, message };
    }
  }, []);

  return {
    supported,
    voices,
    speakingAccent,
    error,
    clearError,
    getLocalVoices,
    speak,
  };
}
