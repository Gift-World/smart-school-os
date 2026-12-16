import { useCallback, useEffect, useRef, useState } from 'react';
import { useLang } from './i18n';

/**
 * Speaking instead of typing, using the phone's or browser's own speech reader (Chrome, Edge,
 * Safari). Where there is none, `ready` is false and the microphone button is simply not shown.
 * The words land in the box as text; the person still sends and approves them.
 */
export function useDictation(onText: (text: string, done: boolean) => void) {
  const { lang } = useLang();
  const Reader = typeof window === 'undefined' ? null : ((window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition ?? null);
  const live = useRef<any>(null);
  const cb = useRef(onText);
  cb.current = onText;
  const [on, setOn] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => () => live.current?.abort?.(), []);
  const toggle = useCallback(() => {
    if (live.current) return live.current.stop();
    setError(false);
    const r = new Reader();
    let said = '';
    r.lang = lang === 'sw' ? 'sw-KE' : 'en-KE';
    r.interimResults = true;
    r.onresult = (e: any) => {
      said = Array.from(e.results as ArrayLike<any>).map((x) => x[0].transcript).join(' ').replace(/\s+/g, ' ').trim();
      cb.current(said, false);
    };
    r.onerror = (e: any) => { if (e.error !== 'no-speech' && e.error !== 'aborted') setError(true); };
    r.onend = () => {
      live.current = null;
      setOn(false);
      if (said) cb.current(said, true);
    };
    live.current = r;
    try {
      r.start();
      setOn(true);
    } catch {
      live.current = null;
      setError(true);
    }
  }, [Reader, lang]);
  return { ready: !!Reader, on, error, toggle };
}
