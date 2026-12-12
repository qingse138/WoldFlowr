import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  getServerVoicesSnapshot, getVoicesSnapshot, isSpeechSupported, listLocalVoicesForAccent, speakLocally, subscribeVoices,
  type Accent, type SpeakResult,
} from '../services/pronunciation';

export { accentDisplayName, isSpeechSupported, listLocalVoicesForAccent, pickLocalVoice, resetSpeechStore } from '../services/pronunciation';
export type { Accent, SpeakResult } from '../services/pronunciation';

export function useSpeech() {
  const voices = useSyncExternalStore(
    subscribeVoices,
    getVoicesSnapshot,
    getServerVoicesSnapshot,
  );
  const supported = isSpeechSupported();
  const [speakingAccent, setSpeakingAccent] = useState<Accent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const playback = useRef(0);

  useEffect(() => () => { playback.current++; }, []);

  const clearError = useCallback(() => setError(null), []);

  const getLocalVoices = useCallback(
    (accent: Accent) => listLocalVoicesForAccent(voices, accent),
    [voices],
  );

  const speak = useCallback((text: string, accent: Accent): SpeakResult => {
    const attempt = ++playback.current;
    const outcome = speakLocally(text, accent, {
      onStart: () => { setError(null); setSpeakingAccent(accent); },
      onStop: () => { if (attempt === playback.current) setSpeakingAccent(null); },
      onError: message => { if (attempt === playback.current) setError(message); },
    });
    if (!outcome.ok) {
      setSpeakingAccent(null);
      setError(outcome.message);
    }
    return outcome;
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
