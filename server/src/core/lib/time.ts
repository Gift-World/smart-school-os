import { currentLocale } from '../locale/context.js';

/** Injectable clock so tests can pin "now". */
export const clock = { now: () => new Date() };

/** The active institution's timezone (falls back to the platform default outside a request). */
export const tz = () => currentLocale().timezone;

/** YYYY-MM-DD for a date in the given timezone. */
export function localDate(d: Date = clock.now(), zone = tz()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

/** Minutes since local midnight in the given timezone. */
export function localMinutes(d: Date = clock.now(), zone = tz()): number {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d);
  const h = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  const m = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  return h * 60 + m;
}

/** "07:30" or "07:30:00" → minutes */
export function timeToMinutes(t: string): number {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
}

export function addDays(date: string, n: number): string {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function isWeekend(date: string): boolean {
  const day = new Date(date + 'T00:00:00Z').getUTCDay();
  return day === 0 || day === 6;
}

/** The last n weekdays up to and including `end` (oldest first). */
export function lastSchoolDays(end: string, n: number): string[] {
  const out: string[] = [];
  let d = end;
  while (out.length < n) {
    if (!isWeekend(d)) out.unshift(d);
    d = addDays(d, -1);
  }
  return out;
}
