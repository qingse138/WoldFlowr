import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  getSettings,
  updateSettings,
  type AppSettingsPatch,
} from '../services/settings';
import type { AppSettings } from '../types';
import { trackAppWrite } from '../lib/app-writes';

export interface SettingsContextValue {
  settings: AppSettings | null;
  error: unknown;
  update: (patch: AppSettingsPatch) => Promise<AppSettings>;
}

const SettingsContext = createContext<SettingsContextValue | null>(null);
const saveSettings = trackAppWrite(updateSettings);

function applyResolvedTheme(resolved: 'light' | 'dark') {
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.style.colorScheme = resolved;
  const themeMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (themeMeta) {
    themeMeta.content = resolved === 'dark' ? '#0b1211' : '#f2f6f6';
  }
}

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    let alive = true;
    void getSettings().then(
      (loaded) => {
        if (alive) {
          setSettings(loaded);
          setError(null);
        }
      },
      (err: unknown) => {
        if (alive) {
          setError(err);
        }
      },
    );
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!settings) {
      return;
    }

    if (settings.theme !== 'system') {
      applyResolvedTheme(settings.theme);
      return;
    }

    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      applyResolvedTheme('light');
      return;
    }

    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const sync = () => {
      applyResolvedTheme(media.matches ? 'dark' : 'light');
    };
    sync();

    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', sync);
      return () => {
        media.removeEventListener('change', sync);
      };
    }

    if (typeof media.addListener === 'function') {
      media.addListener(sync);
      return () => {
        media.removeListener(sync);
      };
    }

    return undefined;
  }, [settings]);

  const update = useCallback(async (patch: AppSettingsPatch): Promise<AppSettings> => {
    const next = await saveSettings(patch);
    setSettings(next);
    setError(null);
    return next;
  }, []);

  const value = useMemo<SettingsContextValue>(
    () => ({ settings, error, update }),
    [settings, error, update],
  );

  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useSettings(): SettingsContextValue {
  const ctx = useContext(SettingsContext);
  if (!ctx) {
    throw new Error('useSettings must be used within SettingsProvider.');
  }
  return ctx;
}
