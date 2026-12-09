import type { Tx } from '../db/client.js';

/** URL of a person's profile photo; the timestamp busts caches when it changes. */
export const photoUrl = (userId: string, updatedAt: string | Date | null | undefined) =>
  updatedAt ? `/api/users/${userId}/photo?v=${new Date(updatedAt).getTime()}` : null;

// Until migration 0027 is applied the column is missing: photos are then simply absent.
let ready = false;
let checkedAt = 0;
export async function photoColumnReady(tx: Tx): Promise<boolean> {
  if (ready) return true;
  if (checkedAt && Date.now() - checkedAt < 60_000) return false;
  const r = await tx.query(`select 1 from pg_attribute where attrelid = to_regclass('users') and attname = 'photo_updated_at' and not attisdropped`);
  ready = r.rows.length > 0;
  checkedAt = Date.now();
  return ready;
}
