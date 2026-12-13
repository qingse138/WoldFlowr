import type { BrowserContext } from '@playwright/test';

declare global {
  interface Window {
    wordFlowTestSpeech: {
      calls: SpeechSynthesisUtterance[];
      active: SpeechSynthesisUtterance | null;
      cancels: number;
      finish(index: number, error?: SpeechSynthesisErrorCode): void;
    };
  }
}

export function installSpeechEngine(context: BrowserContext) {
  return context.addInitScript(() => {
    const state: Window['wordFlowTestSpeech'] = {
      calls: [],
      active: null,
      cancels: 0,
      finish(index, error) {
        const call = state.calls[index];
        if (!call) throw new Error(`No speech call at index ${index}`);
        if (state.active === call) state.active = null;
        if (error) call.onerror?.call(call, { error } as SpeechSynthesisErrorEvent);
        else call.onend?.call(call, new Event('end') as SpeechSynthesisEvent);
      },
    };
    const voices = ['en-GB', 'en-US'].map(lang => ({
      lang, voiceURI: lang, name: lang, localService: true, default: true,
    }));
    const synthesis = Object.assign(new EventTarget(), {
      getVoices: () => voices,
      speak: (call: SpeechSynthesisUtterance) => {
        state.calls.push(call);
        state.active = call;
      },
      cancel: () => { state.cancels++; state.active = null; },
    });
    Object.defineProperties(window, {
      wordFlowTestSpeech: { value: state },
      speechSynthesis: { configurable: true, value: synthesis },
      SpeechSynthesisUtterance: {
        configurable: true,
        value: class { constructor(readonly text: string) {} },
      },
    });
  });
}
