import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../../lib/api';
import type { Content, PaperFull } from './types';

export interface Doc { title: string; content: Content }
export type SaveState = 'saved' | 'saving' | 'waiting' | 'offline' | 'conflict' | 'error';

/** Saves straight to the API: this runs every second or so, and must not make every open screen refresh. */
async function put(id: string, version: number, doc: Doc): Promise<{ version: number }> {
  let res: Response;
  try {
    res = await fetch(`/api/papers/${id}/content`, { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ version, ...doc }) });
  } catch {
    throw new ApiError(0, 'You appear to be offline.');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.error ?? 'This could not be saved.', data?.fields);
  return data;
}

/**
 * The paper being written. Every change shows at once and saves by itself a moment later, one save
 * at a time. If the paper was changed somewhere else the person chooses which copy to keep.
 */
export function usePaper(paper: PaperFull) {
  const [doc, setDoc] = useState<Doc>({ title: paper.title, content: paper.content });
  const [state, setState] = useState<SaveState>('saved');
  const [problem, setProblem] = useState<string | null>(null);
  const now = useRef(doc);
  const version = useRef(paper.version);
  const saved = useRef(doc);
  const busy = useRef<Promise<boolean> | null>(null);
  const stopped = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const id = paper.id;

  const saveNow = useCallback(async (): Promise<boolean> => {
    clearTimeout(timer.current);
    while (busy.current) await busy.current;
    if (stopped.current) return false;
    if (saved.current === now.current) return true;
    // A title still being typed: keep the last good one until it has two letters.
    const next = now.current;
    const send = next.title.trim().length < 2 ? { ...next, title: saved.current.title } : { ...next, title: next.title.trim() };
    const run = (async () => {
      setState('saving');
      try {
        version.current = (await put(id, version.current, send)).version;
        saved.current = next;
        setProblem(null);
        if (now.current === next) setState('saved');
        else later();
        return true;
      } catch (e) {
        const err = e as ApiError;
        if (err.status === 409 && err.fields?.version) {
          stopped.current = true;
          setState('conflict');
        } else if (err.status === 0 || err.status >= 500) {
          setState('offline');
          timer.current = setTimeout(() => void saveNow(), 5000);
        } else {
          // Not ours to save any more (sent, or given to someone else), or something to fix first.
          if (err.status === 403 || err.status === 404 || err.status === 409 || err.status === 401) stopped.current = true;
          setProblem(err.fields ? Object.values(err.fields).flat()[0] ?? err.message : err.message);
          setState('error');
        }
        return false;
      }
    })();
    busy.current = run;
    const ok = await run;
    if (busy.current === run) busy.current = null;
    return ok;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  const later = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void saveNow(), 900);
  }, [saveNow]);

  const change = useCallback(
    (fn: (d: Doc) => Doc) => {
      const next = fn(now.current);
      if (next === now.current) return;
      now.current = next;
      setDoc(next);
      if (stopped.current) return;
      setState('waiting');
      later();
    },
    [later],
  );
  const setContent = useCallback((fn: (c: Content) => Content) => change((d) => {
    const content = fn(d.content);
    return content === d.content ? d : { ...d, content };
  }), [change]);

  /** Take a fresh copy from the server (after a template, or "use the other copy"). */
  const take = useCallback((p: PaperFull) => {
    clearTimeout(timer.current);
    const next = { title: p.title, content: p.content };
    now.current = saved.current = next;
    version.current = p.version;
    stopped.current = false;
    setDoc(next);
    setProblem(null);
    setState('saved');
  }, []);
  const useTheirs = useCallback(async () => take(await api.get<PaperFull>(`/papers/${id}`)), [id, take]);
  const keepMine = useCallback(async () => {
    version.current = (await api.get<PaperFull>(`/papers/${id}`)).version;
    stopped.current = false;
    await saveNow();
  }, [id, saveNow]);

  useEffect(() => {
    const hide = () => document.visibilityState === 'hidden' && void saveNow();
    const leave = (e: BeforeUnloadEvent) => {
      if (saved.current === now.current) return;
      void saveNow();
      e.preventDefault();
    };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('beforeunload', leave);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('beforeunload', leave);
      if (saved.current !== now.current) void saveNow(); // leaving the page inside the app
      clearTimeout(timer.current);
    };
  }, [saveNow]);

  return { doc, change, setContent, state, problem, saveNow, take, useTheirs, keepMine, version };
}
