// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { playWordPronunciation } from '../../services/pronunciation';
import { resetSpeechStore, useSpeech } from '../speech';

class FakeUtterance {
  text: string;
  lang = '';
  voice: SpeechSynthesisVoice | null = null;
  rate = 1;
  onend: (() => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;

  constructor(text: string) {
    this.text = text;
  }
}

function makeVoice(overrides: Partial<SpeechSynthesisVoice>): SpeechSynthesisVoice {
  return {
    default: false,
    lang: 'en-GB',
    localService: true,
    name: 'Test Voice',
    voiceURI: 'test-uri',
    ...overrides,
  };
}

function installFakeSpeech(initialVoices: SpeechSynthesisVoice[]) {
  let voices = [...initialVoices];
  const listeners = new Set<() => void>();
  const cancel = vi.fn();
  const speak = vi.fn();

  const synth = {
    getVoices: vi.fn(() => voices),
    cancel,
    speak,
    addEventListener: vi.fn((type: string, cb: () => void) => {
      if (type === 'voiceschanged') listeners.add(cb);
    }),
    removeEventListener: vi.fn((type: string, cb: () => void) => {
      if (type === 'voiceschanged') listeners.delete(cb);
    }),
  };

  Object.defineProperty(window, 'speechSynthesis', {
    configurable: true,
    writable: true,
    value: synth,
  });
  Object.defineProperty(window, 'SpeechSynthesisUtterance', {
    configurable: true,
    writable: true,
    value: FakeUtterance,
  });

  return {
    synth,
    cancel,
    speak,
    setVoices(next: SpeechSynthesisVoice[]) {
      voices = [...next];
      listeners.forEach((cb) => cb());
    },
  };
}

describe('useSpeech 本地语音发音', () => {
  const originalSynth = Object.getOwnPropertyDescriptor(window, 'speechSynthesis');
  const originalUtterance = Object.getOwnPropertyDescriptor(window, 'SpeechSynthesisUtterance');

  beforeEach(() => {
    resetSpeechStore();
  });

  it('听写由同一本地语音服务朗读，并可传入其他音源', () => {
    const local = makeVoice({ lang: 'en-US', voiceURI: 'local-us' });
    const fake = installFakeSpeech([makeVoice({ lang: 'en-US', localService: false }), local]);
    const request = { wordId: 'word:v1:Apple', accent: 'en-US' } as const;
    expect(playWordPronunciation(request)).toEqual({ ok: true });
    expect(fake.speak).toHaveBeenCalledWith(expect.objectContaining({ text: 'Apple', voice: local, lang: 'en-US', rate: 0.9 }));
    const other = vi.fn(() => ({ ok: true as const }));
    expect(playWordPronunciation(request, other)).toEqual({ ok: true });
    expect(other).toHaveBeenCalledWith('Apple', 'en-US');
  });

  afterEach(() => {
    cleanup();
    resetSpeechStore();
    if (originalSynth) {
      Object.defineProperty(window, 'speechSynthesis', originalSynth);
    } else {
      delete (window as { speechSynthesis?: unknown }).speechSynthesis;
    }
    if (originalUtterance) {
      Object.defineProperty(window, 'SpeechSynthesisUtterance', originalUtterance);
    } else {
      delete (window as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance;
    }
  });

  it('浏览器不支持 Web Speech API 时给出明确提示', () => {
    delete (window as { speechSynthesis?: unknown }).speechSynthesis;
    delete (window as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance;

    const { result } = renderHook(() => useSpeech());
    expect(result.current.supported).toBe(false);

    let outcome: ReturnType<typeof result.current.speak>;
    act(() => {
      outcome = result.current.speak('abandon', 'en-GB');
    });

    expect(outcome!).toEqual({ ok: false, message: '当前浏览器不支持语音朗读。' });
    expect(result.current.error).toBe('当前浏览器不支持语音朗读。');
  });

  it('支持语音列表通过 voiceschanged 异步加载并仅选取本地匹配口音', () => {
    const fake = installFakeSpeech([]);
    const { result } = renderHook(() => useSpeech());

    expect(result.current.getLocalVoices('en-GB')).toHaveLength(0);

    const onlineGb = makeVoice({
      name: 'Google UK Online',
      lang: 'en-GB',
      localService: false,
      voiceURI: 'online-gb',
      default: true,
    });
    const localUs = makeVoice({
      name: 'Samantha',
      lang: 'en-US',
      localService: true,
      voiceURI: 'local-us',
    });
    const localGb = makeVoice({
      name: 'Daniel',
      lang: 'en_GB',
      localService: true,
      voiceURI: 'local-gb',
    });

    act(() => {
      fake.setVoices([onlineGb, localUs, localGb]);
    });

    expect(result.current.getLocalVoices('en-GB')).toEqual([localGb]);
    expect(result.current.getLocalVoices('en-US')).toEqual([localUs]);

    act(() => {
      const outcome = result.current.speak('abandon', 'en-GB');
      expect(outcome).toEqual({ ok: true });
    });

    expect(fake.speak).toHaveBeenCalledTimes(1);
    const spoken = fake.speak.mock.calls[0][0] as FakeUtterance;
    expect(spoken.voice).toBe(localGb);
    expect(spoken.lang).toBe('en-GB');
    expect(spoken.rate).toBe(0.9);
  });

  it('无可用本地语音时不调用 speak 并返回明确提示', () => {
    const fake = installFakeSpeech([
      makeVoice({ lang: 'en-GB', localService: false, voiceURI: 'remote-only' }),
      makeVoice({ lang: 'en-US', localService: true, voiceURI: 'us-only' }),
    ]);

    const { result } = renderHook(() => useSpeech());

    let outcome: ReturnType<typeof result.current.speak>;
    act(() => {
      outcome = result.current.speak('abandon', 'en-GB');
    });

    expect(outcome!.ok).toBe(false);
    expect(fake.speak).not.toHaveBeenCalled();
    expect(result.current.error).toContain('英音（en-GB）');
  });

  it('重复点击时先 cancel 再 speak', () => {
    const fake = installFakeSpeech([
      makeVoice({ lang: 'en-US', localService: true, voiceURI: 'us-1' }),
    ]);

    const { result } = renderHook(() => useSpeech());

    act(() => {
      result.current.speak('apple', 'en-US');
      result.current.speak('abandon', 'en-US');
    });

    expect(fake.cancel).toHaveBeenCalledTimes(2);
    expect(fake.speak).toHaveBeenCalledTimes(2);
    expect(fake.cancel.mock.invocationCallOrder[0]).toBeLessThan(
      fake.speak.mock.invocationCallOrder[0],
    );
    expect(fake.cancel.mock.invocationCallOrder[1]).toBeLessThan(
      fake.speak.mock.invocationCallOrder[1],
    );
  });
});
