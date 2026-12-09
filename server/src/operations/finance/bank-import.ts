import type { Tx } from '../../core/db/client.js';

/**
 * Bank-statement matching. Every credit on the statement is matched to a learner of THIS school
 * (the queries run inside the tenant transaction, so other schools' learners are invisible):
 *   1. an admission number in the reference or narration ("ADM2284", "#2284", "ACC#2284", "2284"),
 *   2. else the payer name equals exactly one learner's or guardian's name (word order ignored).
 * Rows are matched, unmatched, duplicate (reference already recorded, or repeated in the file)
 * or ignored (debits, zero amounts, no reference, unreadable date).
 */

export interface BankRowIn {
  date?: string | null;
  amount: number;
  reference?: string | null;
  description?: string | null;
  payerName?: string | null;
  /** Learner chosen by the bursar for a row that did not match. */
  studentId?: string | null;
}

export interface MatchedLearner {
  id: string;
  name: string;
  admissionNo: string;
  className: string | null;
}

export interface BankRowOut {
  row: number;
  status: 'matched' | 'unmatched' | 'duplicate' | 'ignored';
  date: string | null;
  amount: number;
  reference: string | null;
  description: string | null;
  payerName: string | null;
  learner: MatchedLearner | null;
  matchedBy: 'admission' | 'name' | 'chosen' | null;
  confidence: 'high' | 'medium' | null;
  reason: string | null;
  /** Confirmed deposit slip this credit proves (the payment already exists; nothing new is posted). */
  slipId?: string | null;
}

const PREFIX = /^(?:ADMNO|ADM|ACCNO|ACC|AC|A\/C|NO|REG|REGNO|STD|STUDENT)[\/\-.:]?/;
export const nameKey = (s: string) => s.toUpperCase().replace(/[^A-Z]+/g, ' ').trim().split(' ').filter(Boolean).sort().join(' ');
const admKey = (s: string) => s.toUpperCase().replace(/\s+/g, '');

const MONTHS: Record<string, number> = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, SEPT: 9, OCT: 10, NOV: 11, DEC: 12 };

/** Bank dates → YYYY-MM-DD. Accepts 2026-12-05, 05/12/2026, 5-12-26, 05.12.2026, 05 Dec 2026, 05-DEC-26. Day comes first (Kenyan banks). */
export function parseBankDate(raw: string | null | undefined): string | null {
  const s = String(raw ?? '').trim().replace(/\s+\d{1,2}:\d{2}(:\d{2})?(\s*[AP]M)?$/i, '');
  if (!s) return null;
  let y: number, m: number, d: number;
  let r = s.match(/^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})/);
  if (r) [y, m, d] = [+r[1], +r[2], +r[3]];
  else if ((r = s.match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{2}|\d{4})$/))) [d, m, y] = [+r[1], +r[2], +r[3]];
  else if ((r = s.match(/^(\d{1,2})[-\s\/.]?([A-Za-z]{3,4})[A-Za-z]*[-\s\/.,]*(\d{2}|\d{4})$/)) && MONTHS[r[2].toUpperCase()]) [d, m, y] = [+r[1], MONTHS[r[2].toUpperCase()], +r[3]];
  else return null;
  if (y < 100) y += 2000;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}

/** Admission-number candidates in free text, with whether a prefix such as ADM / ACC / # marked it. */
export function admissionCandidates(text: string): { key: string; marked: boolean }[] {
  const out: { key: string; marked: boolean }[] = [];
  const upper = text.toUpperCase();
  // "#2284" and "ACC#2284": the token after a hash is clearly an account number.
  for (const part of upper.split(/[^A-Z0-9\/\-#]+/)) {
    const pieces = part.split('#');
    pieces.forEach((p, i) => {
      if (!p) return;
      const afterHash = i > 0;
      out.push({ key: p, marked: afterHash });
      const stripped = p.replace(PREFIX, '');
      if (stripped && stripped !== p) out.push({ key: stripped, marked: true });
      const unpadded = stripped.replace(/^0+(?=\d)/, '');
      if (unpadded !== stripped) out.push({ key: unpadded, marked: afterHash || stripped !== p });
    });
  }
  return out;
}

export interface Directory {
  byAdm: Map<string, MatchedLearner>;
  byName: Map<string, Set<string>>;
  byId: Map<string, MatchedLearner>;
}

/** This school's learners and guardians (RLS limits the queries to the signed-in tenant). */
export async function loadDirectory(tx: Tx): Promise<Directory> {
  const students = (
    await tx.query<any>(
      `select s.id, s.admission_no, s.first_name, s.last_name, s.other_names, c.name as class_name
       from students s left join classes c on c.id = s.class_id`,
    )
  ).rows;
  const byAdm = new Map<string, MatchedLearner>();
  const byName = new Map<string, Set<string>>();
  const byId = new Map<string, MatchedLearner>();
  const addName = (n: string, id: string) => {
    const k = nameKey(n);
    if (!k.includes(' ')) return; // a single word is never an exact name
    if (!byName.has(k)) byName.set(k, new Set());
    byName.get(k)!.add(id);
  };
  for (const s of students) {
    const l: MatchedLearner = { id: s.id, name: `${s.first_name} ${s.last_name}`, admissionNo: s.admission_no, className: s.class_name };
    byId.set(s.id, l);
    byAdm.set(admKey(s.admission_no), l);
    const unpadded = admKey(s.admission_no).replace(PREFIX, '').replace(/^0+(?=\d)/, '');
    if (unpadded && !byAdm.has(unpadded)) byAdm.set(unpadded, l);
    addName(`${s.first_name} ${s.last_name}`, s.id);
    if (s.other_names) addName(`${s.first_name} ${s.other_names} ${s.last_name}`, s.id);
  }
  const guardians = (await tx.query<any>(`select g.full_name, sg.student_id from guardians g join student_guardians sg on sg.guardian_id = g.id`)).rows;
  for (const g of guardians) addName(g.full_name, g.student_id);
  return { byAdm, byName, byId };
}

/** Matches statement rows. `recorded` holds upper-cased references already recorded for this school. */
export function matchRows(rows: BankRowIn[], dir: Directory, recorded: Set<string>, today: string): BankRowOut[] {
  const seen = new Set<string>();
  return rows.map((r, i) => {
    const reference = r.reference?.trim() || null;
    const description = r.description?.trim() || null;
    const payerName = r.payerName?.trim() || null;
    const date = parseBankDate(r.date);
    const base: BankRowOut = { row: i + 1, status: 'ignored', date, amount: r.amount, reference, description, payerName, learner: null, matchedBy: null, confidence: null, reason: null };
    if (!(r.amount > 0)) return { ...base, reason: 'Not a credit' };
    if (!reference) return { ...base, reason: 'No reference' };
    if (!date || date > today) return { ...base, reason: r.date ? 'Date not recognised' : 'No date' };
    const refKey = reference.toUpperCase();
    if (recorded.has(refKey)) return { ...base, status: 'duplicate', reason: 'Already recorded' };
    if (seen.has(refKey)) return { ...base, status: 'duplicate', reason: 'Repeated in this file' };
    seen.add(refKey);

    if (r.studentId) {
      const l = dir.byId.get(r.studentId);
      if (l) return { ...base, status: 'matched', learner: l, matchedBy: 'chosen', confidence: 'high' };
    }
    // 1. Admission number in the reference or narration.
    const amountKeys = new Set([String(r.amount), String(Math.round(r.amount))]);
    const hits = new Map<string, boolean>();
    for (const c of admissionCandidates(`${reference} ${description ?? ''}`)) {
      if (!c.marked && amountKeys.has(c.key)) continue; // the amount repeated in the narration
      const l = dir.byAdm.get(c.key);
      if (l) hits.set(l.id, (hits.get(l.id) ?? false) || c.marked || /[A-Z\/]/.test(c.key));
    }
    if (hits.size === 1) {
      const [[id, strong]] = [...hits];
      return { ...base, status: 'matched', learner: dir.byId.get(id)!, matchedBy: 'admission', confidence: strong ? 'high' : 'medium' };
    }
    if (hits.size > 1) return { ...base, status: 'unmatched', reason: 'Several admission numbers' };
    // 2. Exact payer name (learner or guardian), only when it points to one learner.
    for (const n of [payerName, description]) {
      if (!n) continue;
      const ids = dir.byName.get(nameKey(n));
      if (ids?.size === 1) return { ...base, status: 'matched', learner: dir.byId.get([...ids][0])!, matchedBy: 'name', confidence: 'medium' };
      if (ids && ids.size > 1) return { ...base, status: 'unmatched', reason: 'Name fits several learners' };
    }
    return { ...base, status: 'unmatched', reason: 'No admission number or name found' };
  });
}

// ───── Deposit slips: a statement credit can prove a slip the bursar already confirmed.
export interface SlipCandidate {
  id: string;
  studentId: string;
  slipNo: string | null;
  /** Reference on the payment the slip became (normally the slip number). */
  paymentReference: string | null;
  amount: number;
  date: string | null;
}

export const SLIP_SEEN_REASON = 'Recorded from a deposit slip';
const dayDiff = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;

/**
 * Links statement credits to confirmed, not-yet-seen deposit slips. A credit links when its
 * reference (or narration) carries the slip / payment reference, or else when exactly one slip
 * has the same amount within 3 days of the credit (and the same learner, if the row matched one).
 * A linked row becomes a duplicate ("already recorded") so the money is never posted twice.
 */
export function linkSlips(rows: BankRowOut[], slips: SlipCandidate[]): BankRowOut[] {
  const free = new Map(slips.map((s) => [s.id, s]));
  const refOf = (s: SlipCandidate) => [s.slipNo, s.paymentReference].filter((x): x is string => !!x).map((x) => x.toUpperCase());
  const link = (r: BankRowOut, s: SlipCandidate): BankRowOut => {
    free.delete(s.id);
    return { ...r, status: 'duplicate', reason: SLIP_SEEN_REASON, slipId: s.id };
  };
  // Pass 1: references (strongest), pass 2: amount + date.
  const out = rows.map((r) => {
    if (r.status === 'ignored' || !(r.amount > 0) || r.reason === 'Repeated in this file') return r;
    const ref = (r.reference ?? '').toUpperCase();
    const text = `${ref} ${(r.description ?? '').toUpperCase()}`;
    const hit = [...free.values()].find((s) => refOf(s).some((x) => x === ref || (x.length >= 6 && text.includes(x))));
    return hit ? link(r, hit) : r;
  });
  return out.map((r) => {
    if (r.slipId || (r.status !== 'matched' && r.status !== 'unmatched') || !r.date) return r;
    const hits = [...free.values()].filter(
      (s) => Math.abs(s.amount - r.amount) < 0.5 && s.date && dayDiff(s.date, r.date!) <= 3 && (!r.learner || r.learner.id === s.studentId),
    );
    return hits.length === 1 ? link(r, hits[0]) : r;
  });
}
