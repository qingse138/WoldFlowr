import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  getServerVoicesSnapshot, getVoicesSnapshot, isSpeechSupported, listLocalVoicesForAccent, speakLocally, subscribeVoices,
  type Accent, type SpeakResult,
} from '../services/pronunciation';

export { accentDisplayName, isSpeechSupported, listLocalVoicesForAccent, pickLocalVoice, resetSpeechStore } from '../services/pronunciation';
export type { Accent, SpeakResult } from '../services/pronunciation';

export function useSpeech(timeoutMs?: number) {
  const voices = useSyncExternalStore(
    subscribeVoices,
    getVoicesSnapshot,
    getServerVoicesSnapshot,
  );
  const supported = isSpeechSupported();
  const [speakingAccent, setSpeakingAccent] = useState<Accent | null>(null);
  const [failure, setFailure] = useState<{ message: string; timedOut?: boolean } | null>(null);
  const playback = useRef(0);
  const expiry = useRef<number | undefined>(undefined);

  const clearExpiry = useCallback(() => {
    window.clearTimeout(expiry.current);
    expiry.current = undefined;
  }, []);
  useEffect(() => () => { playback.current++; clearExpiry(); }, [clearExpiry]);

  const clearError = useCallback(() => setFailure(null), []);

  const getLocalVoices = useCallback(
    (accent: Accent) => listLocalVoicesForAccent(voices, accent),
    [voices],
  );

  const speak = useCallback((text: string, accent: Accent): SpeakResult => {
    const attempt = ++playback.current;
    clearExpiry();
    const outcome = speakLocally(text, accent, {
      onStart: () => {
        setFailure(null);
        setSpeakingAccent(accent);
        if (timeoutMs !== undefined) expiry.current = window.setTimeout(() => {
          if (attempt !== playback.current) return;
          playback.current++;
          expiry.current = undefined;
          setSpeakingAccent(null);
          setFailure({ message: '未收到发音结束确认，请再次点击播放发音。', timedOut: true });
        }, timeoutMs);
      },
      onStop: () => {
        if (attempt !== playback.current) return;
        clearExpiry();
        setSpeakingAccent(null);
      },
      onError: message => { if (attempt === playback.current) setFailure({ message }); },
    });
    if (!outcome.ok) {
      setSpeakingAccent(null);
      setFailure({ message: outcome.message });
    }
    return outcome;
  }, [clearExpiry, timeoutMs]);

  return {
    supported,
    voices,
    speakingAccent,
    error: failure?.message ?? null,
    timedOut: failure?.timedOut ?? false,
    clearError,
    getLocalVoices,
    speak,
  };
}
