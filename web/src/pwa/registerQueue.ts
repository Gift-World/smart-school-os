import { api, ApiError } from '../lib/api';

/**
 * Offline queue for attendance registers. A register saved without a connection is kept on
 * this device and sent automatically when the connection returns. Every entry carries a stable
 * clientRef, so a retry after a half-finished request is idempotent on the server.
 */
export interface QueuedRegister {
  id: string; // classId:date
  classId: string;
  className: string;
  date: string;
  entries: { studentId: string; status: string; note?: string; clientRef: string }[];
  queuedAt: string;
  attempts: number;
  /** Set when the server refused the register (not a connection problem). */
  error?: string;
}

const KEY = 'eduos.registerQueue.v1';
const EVENT = 'eduos:register-queue';

export function readQueue(): QueuedRegister[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function write(q: QueuedRegister[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(q));
  } catch {
    /* storage full or blocked: nothing more we can do on this device */
  }
  window.dispatchEvent(new CustomEvent(EVENT, { detail: q.length }));
}

export function enqueueRegister(r: Omit<QueuedRegister, 'id' | 'queuedAt' | 'attempts'>) {
  const id = `${r.classId}:${r.date}`;
  // A newer save of the same register replaces the older one.
  write([...readQueue().filter((x) => x.id !== id), { ...r, id, queuedAt: new Date().toISOString(), attempts: 0 }]);
}

export function queuedFor(classId: string, date: string) {
  return readQueue().find((x) => x.id === `${classId}:${date}`) ?? null;
}

export function discardQueued(id: string) {
  write(readQueue().filter((x) => x.id !== id));
}

export function onQueueChange(fn: (count: number) => void) {
  const h = () => fn(readQueue().length);
  window.addEventListener(EVENT, h);
  window.addEventListener('storage', h); // other tabs
  return () => {
    window.removeEventListener(EVENT, h);
    window.removeEventListener('storage', h);
  };
}

let flushing: Promise<{ sent: number; failed: number }> | null = null;

/** Sends every queued register. Stops at the first connection error; keeps refused ones with a reason. */
export function flushQueue(): Promise<{ sent: number; failed: number }> {
  if (flushing) return flushing;
  flushing = (async () => {
    let sent = 0;
    let failed = 0;
    for (const item of readQueue()) {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) break;
      try {
        await api.post('/attendance/register', { classId: item.classId, date: item.date, entries: item.entries });
        write(readQueue().filter((x) => x.id !== item.id));
        sent++;
        window.dispatchEvent(new CustomEvent('eduos:register-synced', { detail: { classId: item.classId, date: item.date, className: item.className } }));
      } catch (e) {
        if (e instanceof ApiError && e.status === 0) break; // still offline
        failed++;
        write(readQueue().map((x) => (x.id === item.id ? { ...x, attempts: x.attempts + 1, error: (e as Error).message } : x)));
      }
    }
    return { sent, failed };
  })().finally(() => {
    flushing = null;
  });
  return flushing;
}
