import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { formatMessage, type MessageVars } from './format-message';
import type { Lang, Messages } from './types';

const STORAGE_KEY = 'cs.lang';

let currentLang: Lang = detectInitialLang();

/** The active language outside React (e.g. the global mutation error toast). */
export function getCurrentLang(): Lang {
  return currentLang;
}

function readStoredLang(): Lang | null {
  try {
    const v = window.localStorage.getItem(STORAGE_KEY);
    return v === 'id' || v === 'en' ? v : null;
  } catch {
    return null;
  }
}

/** Saved choice first, else the browser language (Indonesian browsers get `id`, everything else `en`). */
export function detectInitialLang(): Lang {
  const stored = typeof window === 'undefined' ? null : readStoredLang();
  if (stored) return stored;
  const nav = typeof navigator === 'undefined' ? 'id' : (navigator.languages?.[0] ?? navigator.language ?? 'id');
  return nav.toLowerCase().startsWith('id') || nav.toLowerCase().startsWith('in') ? 'id' : 'en';
}

interface I18nContextValue {
  lang: Lang;
  setLang: (lang: Lang) => void;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children, initialLang }: { children: ReactNode; initialLang?: Lang }) {
  const [lang, setLangState] = useState<Lang>(() => initialLang ?? detectInitialLang());

  useEffect(() => {
    currentLang = lang;
    document.documentElement.lang = lang;
  }, [lang]);

  const setLang = useCallback((next: Lang) => {
    setLangState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // storage unavailable (private mode): the choice lasts for this page only
    }
  }, []);

  const value = useMemo(() => ({ lang, setLang }), [lang, setLang]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

/** `{ lang, setLang }` for the language switcher and locale-aware formatting. */
export function useLang(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useLang must be used inside <I18nProvider>');
  return ctx;
}

export type TFunction<K extends string> = (key: K, vars?: MessageVars) => string;

/**
 * Returns `t(key, vars?)` for a dictionary made with `defineMessages`.
 * Supports `{name}` interpolation and `{count, plural, one {...} other {...}}`.
 */
export function useT<K extends string>(messages: Messages<K>): TFunction<K> {
  const { lang } = useLang();
  return useCallback(
    (key: K, vars?: MessageVars) => {
      const template = messages[lang][key] ?? messages.en[key] ?? key;
      return formatMessage(template, vars, lang);
    },
    [lang, messages],
  );
}

/** Non-hook translation for code outside components. */
export function translate<K extends string>(messages: Messages<K>, key: K, vars?: MessageVars, lang: Lang = currentLang): string {
  return formatMessage(messages[lang][key] ?? key, vars, lang);
}
