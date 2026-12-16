import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import { onSchoolChange } from './live';

/** With `live`, a screen left open is never older than this. */
const LIVE_EVERY = 60_000;

/**
 * Minimal data hook: loading / error / data / reload.
 * `live` keeps the data fresh by itself: when anything is saved here or in another tab, when the
 * person comes back to the app, and once a minute while it is on screen. Those refreshes are silent:
 * no spinner, and a lost connection keeps what is already showing.
 */
export function useApi<T>(path: string | null, { live = false }: { live?: boolean } = {}) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [loading, setLoading] = useState(!!path);
  const seq = useRef(0);
  const at = useRef(0);

  const fetchIt = useCallback(
    async (silent: boolean) => {
      if (!path) return;
      const n = ++seq.current;
      at.current = Date.now();
      if (!silent) {
        setLoading(true);
        setError(null);
      }
      try {
        const d = await api.get<T>(path);
        if (n === seq.current) {
          setData(d);
          setError(null);
        }
      } catch (e) {
        if (n === seq.current && !silent) setError(e as Error);
      } finally {
        if (n === seq.current) setLoading(false);
      }
    },
    [path],
  );
  const load = useCallback(() => fetchIt(false), [fetchIt]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (!live || !path) return;
    let soon: ReturnType<typeof setTimeout> | undefined;
    const visible = () => document.visibilityState === 'visible';
    let missed = false; // something was saved while this screen was hidden
    const refresh = () => {
      clearTimeout(soon);
      soon = setTimeout(() => {
        missed = !visible();
        if (!missed) void fetchIt(true);
      }, 500); // several saves in a row: one refresh
    };
    const back = () => visible() && (missed || Date.now() - at.current > 5_000) && refresh();
    const off = onSchoolChange(refresh);
    const every = setInterval(() => visible() && Date.now() - at.current >= LIVE_EVERY - 1_000 && void fetchIt(true), LIVE_EVERY);
    document.addEventListener('visibilitychange', back);
    return () => {
      off();
      clearTimeout(soon);
      clearInterval(every);
      document.removeEventListener('visibilitychange', back);
    };
  }, [live, path, fetchIt]);

  return { data, error, loading, reload: load, setData };
}
