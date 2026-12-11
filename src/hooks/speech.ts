import { useCallback, useState, useSyncExternalStore } from 'react';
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

  const clearError = useCallback(() => setError(null), []);

  const getLocalVoices = useCallback(
    (accent: Accent) => listLocalVoicesForAccent(voices, accent),
    [voices],
  );

  const speak = useCallback((text: string, accent: Accent): SpeakResult => {
    const outcome = speakLocally(text, accent, {
      onStart: () => { setError(null); setSpeakingAccent(accent); },
      onStop: () => setSpeakingAccent(null),
      onError: setError,
    });
    if (!outcome.ok) setError(outcome.message);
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
