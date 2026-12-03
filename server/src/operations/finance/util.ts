import type { Tx } from '../../core/db/client.js';

/** Multi-row insert in chunks. Returns the `returning` rows (if requested) in input order. */
export async function insertRows<T = any>(tx: Tx, table: string, cols: string[], rows: unknown[][], returning?: string): Promise<T[]> {
  const out: T[] = [];
  const chunk = Math.max(1, Math.floor(4000 / cols.length));
  for (let i = 0; i < rows.length; i += chunk) {
    const part = rows.slice(i, i + chunk);
    const params: unknown[] = [];
    const values = part.map((r) => `(${r.map((v) => (params.push(v), `$${params.length}`)).join(',')})`).join(',');
    const res = await tx.query<T>(`insert into ${table} (${cols.join(',')}) values ${values}${returning ? ` returning ${returning}` : ''}`, params);
    if (returning) out.push(...res.rows);
  }
  return out;
}

export const round2 = (n: number) => Math.round(n * 100) / 100;
