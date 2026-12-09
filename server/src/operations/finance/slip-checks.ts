import type { Tx } from '../../core/db/client.js';
import { audit, type TenantAuth } from '../../core/identity/context.js';
import { addDays } from '../../core/lib/time.js';
import { admissionCandidates, type BankRowOut, type SlipCandidate } from './bank-import.js';

/**
 * Checks on a deposit slip (duplicate number, school account, date, amount, learner) and the link
 * between confirmed slips and imported bank statements. No route code here so the bank import
 * and the slip routes can both use it.
 */

export interface SlipFlag {
  code: 'duplicate' | 'amount' | 'account' | 'no_school_account' | 'date_future' | 'date_old' | 'date_missing' | 'number_missing' | 'currency' | 'other_learner' | 'edited' | 'unreadable' | 'low_confidence' | 'not_in_bank';
  tone: 'bad' | 'warn';
  message: string;
}

export interface SlipFacts {
  id: string | null;
  studentId: string;
  paymentId?: string | null;
  slipNo: string | null;
  amount: number | null;
  date: string | null;
  currency: string | null;
  accountNo: string | null;
  narration: string | null;
  aiUsed: boolean;
  confidence: number | null;
  looksEdited: boolean;
  unreadable: boolean;
}

/** True when the deposit-slip tables exist (migration 0030). */
export async function slipsReady(tx: Tx) {
  return !!(await tx.query<{ t: string | null }>(`select to_regclass('deposit_slips')::text as t`)).rows[0]?.t;
}

const digits = (s: string) => s.replace(/\D/g, '');
const admKey = (s: string) => s.toUpperCase().replace(/\s+/g, '');
const unpad = (s: string) => admKey(s).replace(/^(?:ADMNO|ADM|ACCNO|ACC|AC|NO|REG|REGNO|STD)[\/\-.:]?/, '').replace(/^0+(?=\d)/, '');

/** Does a slip's account number match one of the school's accounts? Masked numbers compare the last 4 digits. */
export function accountMatches(slipAccount: string, accounts: string[]) {
  const d = digits(slipAccount);
  if (!d) return true; // nothing to compare
  const masked = /[*xX•]/.test(slipAccount);
  return accounts.some((a) => {
    const ad = digits(a);
    return ad === d || (masked && d.length >= 3 && ad.endsWith(d.slice(-4)));
  });
}

export async function slipFlags(tx: Tx, s: SlipFacts, today: string): Promise<SlipFlag[]> {
  const flags: SlipFlag[] = [];
  if (s.slipNo) {
    const dup = (
      await tx.query<{ receipt_no: string | null }>(
        `select receipt_no from payments where upper(reference) = upper($1) and status <> 'reversed' and id is distinct from $2::uuid
         union all
         select null from deposit_slips where upper(slip_no) = upper($1) and status in ('pending','needs_info','confirmed') and id is distinct from $3::uuid
         limit 1`,
        [s.slipNo, s.paymentId ?? null, s.id],
      )
    ).rows[0];
    if (dup) flags.push({ code: 'duplicate', tone: 'bad', message: `Slip number ${s.slipNo.toUpperCase()} is already used${dup.receipt_no ? ` (receipt ${dup.receipt_no})` : ''}` });
  } else flags.push({ code: 'number_missing', tone: 'warn', message: 'No slip or transaction number' });
  if (s.amount == null || !(s.amount > 0)) flags.push({ code: 'amount', tone: 'bad', message: 'The amount is missing or not above zero' });
  if (!s.date) flags.push({ code: 'date_missing', tone: 'warn', message: 'No deposit date' });
  else if (s.date > today) flags.push({ code: 'date_future', tone: 'warn', message: 'The date is in the future' });
  else if (s.date < addDays(today, -60)) flags.push({ code: 'date_old', tone: 'warn', message: 'The deposit is more than 60 days old' });

  const school = (await tx.query<{ currency: string }>(`select currency from institutions where id = app_institution_id()`)).rows[0];
  if (s.currency && school?.currency && s.currency.toUpperCase() !== school.currency.toUpperCase()) flags.push({ code: 'currency', tone: 'warn', message: `Paid in ${s.currency}, not ${school.currency}` });

  if (s.accountNo && digits(s.accountNo)) {
    const accounts = (await tx.query<{ account_number: string }>(`select account_number from school_bank_accounts`)).rows.map((r) => r.account_number);
    if (!accounts.length) flags.push({ code: 'no_school_account', tone: 'warn', message: "The school's bank account is not on file, so the account could not be checked" });
    else if (!accountMatches(s.accountNo, accounts)) flags.push({ code: 'account', tone: 'warn', message: `Paid into account ${s.accountNo}, which is not one of the school's accounts` });
  }

  if (s.narration) {
    const own = (await tx.query<{ admission_no: string }>(`select admission_no from students where id = $1`, [s.studentId])).rows[0];
    const keys = [...new Set(admissionCandidates(s.narration).map((c) => c.key))].filter((k) => /\d/.test(k));
    const ownKeys = own ? new Set([admKey(own.admission_no), unpad(own.admission_no)]) : new Set<string>();
    if (keys.length && !keys.some((k) => ownKeys.has(k))) {
      const other = (
        await tx.query<{ name: string; admission_no: string }>(
          `select first_name || ' ' || last_name as name, admission_no from students
           where id <> $1 and (upper(replace(admission_no, ' ', '')) = any($2::text[])
             or regexp_replace(regexp_replace(upper(replace(admission_no, ' ', '')), '^(ADMNO|ADM|ACCNO|ACC|AC|NO|REG|REGNO|STD)[/.:-]?', ''), '^0+(?=[0-9])', '') = any($2::text[]))
           limit 1`,
          [s.studentId, keys],
        )
      ).rows[0];
      if (other) flags.push({ code: 'other_learner', tone: 'warn', message: `The reference shows ${other.admission_no} (${other.name}), not this learner` });
    }
  }
  if (s.looksEdited) flags.push({ code: 'edited', tone: 'warn', message: 'The slip may have been edited' });
  if (s.unreadable) flags.push({ code: 'unreadable', tone: 'warn', message: 'The photo is hard to read or may not be a payment slip' });
  else if (s.aiUsed && s.confidence != null && s.confidence < 0.6) flags.push({ code: 'low_confidence', tone: 'warn', message: 'The reading is uncertain: check every field against the photo' });
  return flags;
}

// ───── Bank statements
/** Confirmed slips whose payment still stands and that no statement has shown yet. */
export async function slipCandidates(tx: Tx): Promise<SlipCandidate[]> {
  if (!(await slipsReady(tx))) return [];
  return (
    await tx.query<any>(
      `select s.id, s.student_id as "studentId", s.slip_no as "slipNo", p.reference as "paymentReference", s.amount::float8 as amount, s.deposit_date::text as date
       from deposit_slips s left join payments p on p.id = s.payment_id
       where s.status = 'confirmed' and s.seen_in_bank_at is null and (p.id is null or p.status = 'confirmed')`,
    )
  ).rows;
}

/** After a statement is posted: mark linked slips "seen in bank" and remember which dates it covered. */
export async function recordStatement(tx: Tx, auth: TenantAuth, rows: BankRowOut[]) {
  if (!(await slipsReady(tx))) return;
  for (const r of rows) {
    if (!r.slipId) continue;
    await tx.query(`update deposit_slips set seen_in_bank_at = now(), bank_reference = $2, updated_at = now() where id = $1 and seen_in_bank_at is null`, [r.slipId, r.reference]);
    await audit(tx, auth, 'slip.seen_in_bank', 'deposit_slip', r.slipId, { reference: r.reference, amount: r.amount, date: r.date });
  }
  const dates = rows.map((r) => r.date).filter((d): d is string => !!d).sort();
  if (dates.length)
    await tx.query(`insert into bank_statement_imports (institution_id, from_date, to_date, rows, imported_by) values ($1,$2,$3,$4,$5)`, [
      auth.institutionId, dates[0], dates[dates.length - 1], rows.length, auth.user.id,
    ]);
}

/** SQL condition (alias s) for a confirmed slip that a later statement covering its date did not show. */
export const NOT_IN_BANK_SQL = `(s.status = 'confirmed' and s.seen_in_bank_at is null and s.deposit_date is not null and exists (
  select 1 from bank_statement_imports b where b.created_at > s.decided_at and s.deposit_date between b.from_date and b.to_date))`;
