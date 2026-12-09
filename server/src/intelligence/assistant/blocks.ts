/**
 * Rich in-chat content: small, phone-friendly cards the chat panel renders under an answer,
 * so the user gets the numbers in the conversation instead of being sent to another page.
 * Both engines produce them; sanitizeBlocks() is the single schema both go through.
 */
export type Tone = 'good' | 'warn' | 'bad' | 'neutral';

export interface StatsBlock {
  type: 'stats';
  title?: string;
  items: { label: string; value: string; hint?: string; tone?: Tone }[];
}
export interface TableBlock {
  type: 'table';
  title?: string;
  columns: string[];
  rows: (string | number)[][];
  /** How many rows were left out. */
  more?: number;
}
export interface ListBlock {
  type: 'list';
  title?: string;
  items: { primary: string; secondary?: string; tone?: Tone }[];
}
export type Block = StatsBlock | TableBlock | ListBlock;

export const MAX_BLOCKS = 4;
export const MAX_ROWS = 8;
const MAX_STATS = 8;
const MAX_ITEMS = 10;
const MAX_COLS = 5;
const TONES: Tone[] = ['good', 'warn', 'bad', 'neutral'];

const txt = (v: unknown, max: number): string | undefined => {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v).slice(0, max);
  if (typeof v !== 'string') return undefined;
  const s = v.replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, max) : undefined;
};
const tone = (v: unknown): Tone | undefined => (TONES.includes(v as Tone) ? (v as Tone) : undefined);
const cell = (v: unknown): string | number => (typeof v === 'number' && Number.isFinite(v) ? v : (txt(v, 80) ?? ''));
const clean = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

function one(b: any): Block | null {
  if (!b || typeof b !== 'object') return null;
  const title = txt(b.title, 80);
  if (b.type === 'stats' && Array.isArray(b.items)) {
    const items = b.items
      .map((i: any) => {
        const label = txt(i?.label, 40);
        const value = txt(i?.value, 40);
        return label && value ? clean({ label, value, hint: txt(i.hint, 60), tone: tone(i.tone) }) : null;
      })
      .filter(Boolean)
      .slice(0, MAX_STATS);
    return items.length ? clean({ type: 'stats' as const, title, items }) : null;
  }
  if (b.type === 'table' && Array.isArray(b.columns) && Array.isArray(b.rows)) {
    const columns = b.columns.map((c: unknown) => txt(c, 30) ?? '').slice(0, MAX_COLS);
    if (!columns.length || columns.every((c: string) => !c)) return null;
    const all = b.rows.filter(Array.isArray).map((r: unknown[]) => columns.map((_: string, i: number) => cell(r[i])));
    if (!all.length) return null;
    const extra = typeof b.more === 'number' && b.more > 0 ? Math.floor(b.more) : 0;
    const more = Math.max(0, all.length - MAX_ROWS) + extra;
    return clean({ type: 'table' as const, title, columns, rows: all.slice(0, MAX_ROWS), more: more || undefined });
  }
  if (b.type === 'list' && Array.isArray(b.items)) {
    const items = b.items
      .map((i: any) => {
        const primary = txt(i?.primary, 100);
        return primary ? clean({ primary, secondary: txt(i.secondary, 120), tone: tone(i.tone) }) : null;
      })
      .filter(Boolean)
      .slice(0, MAX_ITEMS);
    return items.length ? clean({ type: 'list' as const, title, items }) : null;
  }
  return null;
}

/** Validates untrusted block input (e.g. from the model) against the schema; drops anything invalid. */
export function sanitizeBlocks(input: unknown): Block[] {
  if (!Array.isArray(input)) return [];
  return input.map(one).filter((b): b is Block => !!b).slice(0, MAX_BLOCKS);
}

/** Table helper for the built-in engine: caps rows and records how many were left out. */
export function table(title: string | undefined, columns: string[], rows: (string | number)[][], total = rows.length): TableBlock {
  const shown = rows.slice(0, MAX_ROWS);
  const more = Math.max(0, total - shown.length);
  return clean({ type: 'table' as const, title, columns, rows: shown, more: more || undefined });
}

export const pct = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? '—' : `${Math.round(n)}%`);
/** good at/above `good`, warn at/above `warn`, else bad. */
export const rateTone = (n: number | null | undefined, good = 90, warn = 80): Tone => (n == null ? 'neutral' : n >= good ? 'good' : n >= warn ? 'warn' : 'bad');
