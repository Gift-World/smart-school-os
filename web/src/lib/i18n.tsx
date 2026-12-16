import { say } from './say';
import { createContext, Fragment, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api } from './api';
import { useAuth } from './auth';
import { setDisplayLanguage } from './format';
import { termsFor, type Terms } from './terms';
import { EN, SW, type Key } from './i18n-strings';

/**
 * English and Kiswahili, without a library.
 *
 *   const t = useT();
 *   t('portal.childDay', { name: 'Zawadi' })   // "Zawadi’s day" / "Siku ya Zawadi"
 *   t('tch.myClasses')                          // "My classes" / "Madarasa yangu" (institution words filled in)
 *
 * Signed in, the language is the account's (`users.language`, saved by PUT /me/language).
 * Before sign-in it is the browser's choice (localStorage, else the browser language); a choice
 * made on the sign-in page is saved to the account once the person signs in.
 */
export type Lang = 'en' | 'sw';
export type Vars = Record<string, string | number | null | undefined>;
export type { Key } from './i18n-strings';

const DICTS: Record<Lang, Record<Key, string>> = { en: EN, sw: SW };
const STORE = 'eduos.lang';
const PENDING = 'eduos.lang.pending';

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function initialLang(): Lang {
  const saved = storage()?.getItem(STORE);
  if (saved === 'en' || saved === 'sw') return saved;
  const nav = typeof navigator !== 'undefined' ? [...(navigator.languages ?? []), navigator.language] : [];
  return nav.some((l) => /^sw\b/i.test(l ?? '')) ? 'sw' : 'en';
}

// Module copy of the language for helpers outside React (dates, "2 h ago", due-date words).
let current: Lang = initialLang();
export const currentLang = () => current;

function fill(text: string, vars?: Vars) {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (m, k) => (vars[k] == null ? m : String(vars[k])));
}

function lookup(lang: Lang, key: Key, vars?: Vars) {
  const d = DICTS[lang];
  const one = vars?.count === 1 ? (d as Record<string, string>)[`${key}_one`] : undefined;
  const text = one ?? d[key] ?? EN[key] ?? key;
  return fill(lang === 'en' ? say(text) : text, vars);
}

/** Translate outside a component (uses the active language; no institution words). */
export function tr(key: Key, vars?: Vars) {
  return lookup(current, key, vars);
}

/** The institution's words as {placeholders}: {learners}, {Teacher}, {klass}, {Register}… */
function termVars(t: Terms): Vars {
  return { ...(t as unknown as Vars), Register: t.register[0].toUpperCase() + t.register.slice(1) };
}

interface LangCtx {
  lang: Lang;
  setLang: (l: Lang) => void;
}
const Ctx = createContext<LangCtx>({ lang: 'en', setLang: () => {} });

/** Place inside AuthProvider. Re-mounts the app when the language changes so every word updates. */
export function LanguageProvider({ children }: { children: ReactNode }) {
  const { me } = useAuth();
  const [lang, setLangState] = useState<Lang>(current);
  // A choice made in this browser session wins over the account value until it is saved.
  const chosen = useRef<Lang | null>(null);
  const userId = me?.user?.id ?? null;
  const serverLang = me?.user?.language;

  // Set before children render, so formatters and tr() already speak the new language.
  current = lang;
  setDisplayLanguage(lang);

  useEffect(() => {
    document.documentElement.lang = lang === 'sw' ? 'sw' : 'en';
  }, [lang]);

  useEffect(() => {
    // Signed out: forget this session's choice, so the next person's account language applies
    // (a choice made on the sign-in page itself is carried by the PENDING flag instead).
    if (!userId) {
      chosen.current = null;
      return;
    }
    const store = storage();
    if (store?.getItem(PENDING)) {
      // Chosen on the sign-in or register page: keep it and save it to the account.
      store.removeItem(PENDING);
      chosen.current = lang;
    }
    if (chosen.current) {
      if (serverLang && serverLang !== chosen.current) void api.put('/me/language', { language: chosen.current }).catch(() => {});
      return;
    }
    if (serverLang === 'en' || serverLang === 'sw') {
      if (serverLang !== lang) setLangState(serverLang);
      store?.setItem(STORE, serverLang);
    }
  }, [userId, serverLang]); // eslint-disable-line react-hooks/exhaustive-deps

  const setLang = useCallback(
    (l: Lang) => {
      chosen.current = l;
      setLangState(l);
      const store = storage();
      store?.setItem(STORE, l);
      if (userId) void api.put('/me/language', { language: l }).catch(() => {});
      else store?.setItem(PENDING, '1');
    },
    [userId],
  );

  const value = useMemo(() => ({ lang, setLang }), [lang, setLang]);
  return (
    <Ctx.Provider value={value}>
      <Fragment key={lang}>{children}</Fragment>
    </Ctx.Provider>
  );
}

export const useLang = () => useContext(Ctx);

/** The institution's words (learner, teacher, class…) in the active language. */
export function useLocalTerms(): Terms {
  const { me } = useAuth();
  const { lang } = useLang();
  return termsFor(me?.institution?.type, lang, me?.institution?.divisionWord);
}

/** t(key, vars): words for the active language, with the institution's words filled in. */
export function useT() {
  const { lang } = useLang();
  const terms = useLocalTerms();
  const base = useMemo(() => termVars(terms), [terms]);
  return useCallback((key: Key, vars?: Vars) => lookup(lang, key, vars ? { ...base, ...vars } : base), [lang, base]);
}
