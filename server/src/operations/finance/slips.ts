import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { audit, can, requireModule, requirePerm, tenant, type Env, type TenantAuth } from '../../core/identity/context.js';
import { body, HttpError, isUniqueViolation, query, zDate, zUuid } from '../../core/lib/http.js';
import { localDate } from '../../core/lib/time.js';
import type { Tx } from '../../core/db/client.js';
import { queueMessage, smsMoney } from '../../core/messaging/outbox.js';
import { studentBalance } from './ledger.js';
import { recordManualPayment } from './routes.js';
import { readSlip, type SlipReading } from './slip-reader.js';
import { NOT_IN_BANK_SQL, slipFlags, slipsReady, type SlipFlag } from './slip-checks.js';

/**
 * Deposit slips. A parent sends a photo of a bank slip / bank-app transfer / M-Pesa message for
 * their child; the bursar can also photograph one at the office. Owlbrain reads it (when an AI
 * provider is configured), checks it, and the bursar confirms it into a normal bank payment
 * (receipt + guardian SMS) or rejects it with a reason the parent sees. Every step is audited.
 */
export const slipRoutes = new Hono<Env>();

const MAX_BYTES = 1_500_000;
export const IMAGE_RE = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/;
const OPEN = ['draft', 'pending', 'needs_info'];

export const zImage = z.string({ required_error: 'Add a photo' }).max(2_100_000, 'That photo is too large. Take it again a little further away.');

export function parseImage(dataUrl: string) {
  const m = IMAGE_RE.exec(dataUrl);
  if (!m) throw new HttpError(422, 'Use a JPEG, PNG or WebP photo', { image: ['Use a JPEG, PNG or WebP photo'] });
  const bytes = Buffer.from(m[2], 'base64').length;
  if (bytes > MAX_BYTES) throw new HttpError(422, 'That photo is too large. Take it again a little further away.', { image: ['Too large'] });
  if (bytes < 200) throw new HttpError(422, 'That photo looks empty. Try again.', { image: ['Empty'] });
  return { mediaType: m[1] as 'image/jpeg' | 'image/png' | 'image/webp', base64: m[2] };
}

const zText = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => (v ? v : v === undefined ? undefined : null));
const fieldsSchema = z.object({
  bankName: zText(80),
  branch: zText(80),
  date: zDate.nullable().optional().or(z.literal('').transform(() => null)),
  amount: z.coerce.number().finite().max(10_000_000, 'That amount looks too large').nullable().optional(),
  currency: zText(8),
  slipNo: z.string().trim().max(40).nullable().optional().transform((v) => (v ? v.replace(/\s+/g, '').toUpperCase() : v === undefined ? undefined : null)),
  accountNo: zText(40),
  accountName: zText(120),
  depositorName: zText(120),
  narration: zText(200),
});
type Fields = z.infer<typeof fieldsSchema>;
const COLS: Record<keyof Fields, string> = {
  bankName: 'bank_name', branch: 'branch', date: 'deposit_date', amount: 'amount', currency: 'currency', slipNo: 'slip_no',
  accountNo: 'account_no', accountName: 'account_name', depositorName: 'depositor_name', narration: 'narration',
};

const SELECT = `select s.id, s.student_id as "studentId", s.status, s.source, s.bank_name as "bankName", s.branch, s.deposit_date::text as date,
  s.amount::float8 as amount, s.currency, s.slip_no as "slipNo", s.account_no as "accountNo", s.account_name as "accountName",
  s.depositor_name as "depositorName", s.narration, s.parent_note as "parentNote", s.staff_note as "staffNote", s.flags,
  s.ai_provider as "aiProvider", s.ai_confidence::float8 as "aiConfidence", s.ai_warnings as "aiWarnings", s.ai_read as "aiRead",
  s.payment_id as "paymentId", p.receipt_no as "receiptNo", s.decided_at as "decidedAt", du.full_name as "decidedBy",
  s.submitted_at as "submittedAt", s.seen_in_bank_at as "seenInBankAt", s.bank_reference as "bankReference", s.created_at as "createdAt",
  s.updated_at as "updatedAt", uu.full_name as "uploadedBy", st.first_name || ' ' || st.last_name as "studentName", st.admission_no as "admissionNo",
  c.name as "className", ${NOT_IN_BANK_SQL} as "notInBank"
  from deposit_slips s join students st on st.id = s.student_id left join classes c on c.id = st.class_id
  left join payments p on p.id = s.payment_id left join users du on du.id = s.decided_by left join users uu on uu.id = s.uploaded_by`;

async function ready(tx: Tx) {
  if (!(await slipsReady(tx))) throw new HttpError(503, 'Deposit slips need database update 0030.');
}

async function loadSlip(tx: Tx, id: string) {
  const s = (await tx.query<any>(`${SELECT} where s.id = $1`, [id])).rows[0];
  if (!s) throw new HttpError(404, 'Slip not found');
  return s;
}

/** Re-runs the checks on the slip as stored, saves and returns the flags. */
async function refreshFlags(tx: Tx, id: string): Promise<SlipFlag[]> {
  const s = (
    await tx.query<any>(
      `select id, student_id, payment_id, slip_no, amount::float8 as amount, deposit_date::text as date, currency, account_no, narration,
         ai_provider, ai_confidence::float8 as confidence, coalesce((ai_read->>'looksEdited')::boolean, false) as edited,
         coalesce((ai_read->>'unreadable')::boolean, false) as unreadable, status, seen_in_bank_at
       from deposit_slips where id = $1`,
      [id],
    )
  ).rows[0];
  const flags = await slipFlags(
    tx,
    { id: s.id, studentId: s.student_id, paymentId: s.payment_id, slipNo: s.slip_no, amount: s.amount, date: s.date, currency: s.currency, accountNo: s.account_no, narration: s.narration, aiUsed: !!s.ai_provider, confidence: s.confidence, looksEdited: s.edited, unreadable: s.unreadable },
    localDate(),
  );
  // Once confirmed, its own payment is not a duplicate of itself and the checks are history.
  const keep = s.status === 'confirmed' ? flags.filter((f) => f.code !== 'duplicate') : flags;
  await tx.query(`update deposit_slips set flags = $2 where id = $1`, [id, JSON.stringify(keep)]);
  return keep;
}

/** Strips the AI raw reading and internal fields for parents. */
function forParent(s: any) {
  const { aiRead, aiWarnings, decidedBy, uploadedBy, flags, notInBank, seenInBankAt, bankReference, ...rest } = s;
  return { ...rest, flags: (flags as SlipFlag[]).filter((f) => ['duplicate', 'amount', 'date_future', 'date_old', 'other_learner', 'account', 'number_missing', 'date_missing'].includes(f.code)) };
}

/** Creates a draft slip, reading the photo first (outside the transaction: it can take a while). */
async function createSlip(auth: TenantAuth, studentId: string, imageUrl: string, source: 'parent' | 'office', note: string | null, check: (tx: Tx) => Promise<void>) {
  const image = parseImage(imageUrl);
  await tenant(auth, async (tx) => {
    await ready(tx);
    await check(tx);
  });
  const read = await readSlip(image);
  const reading: SlipReading | null = read && 'reading' in read ? read.reading : null;
  return tenant(auth, async (tx) => {
    const id = (
      await tx.query<{ id: string }>(
        `insert into deposit_slips (institution_id, student_id, uploaded_by, source, image, parent_note, ai_provider, ai_read, ai_confidence, ai_warnings,
           bank_name, branch, deposit_date, amount, currency, slip_no, account_no, account_name, depositor_name, narration)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) returning id`,
        [
          auth.institutionId, studentId, auth.user.id, source, imageUrl, note,
          read?.provider ?? null, reading ? JSON.stringify(reading) : null, reading?.confidence ?? null,
          JSON.stringify(reading?.warnings ?? (read && 'error' in read ? ['The photo could not be read automatically. Type the details.'] : [])),
          reading?.bankName ?? null, reading?.branch ?? null, reading?.date ?? null, reading?.amount ?? null, reading?.currency ?? null,
          reading?.slipNumber?.toUpperCase() ?? null, reading?.accountNumber ?? null, reading?.accountName ?? null, reading?.depositorName ?? null, reading?.reference?.slice(0, 200) ?? null,
        ],
      )
    ).rows[0].id;
    await audit(tx, auth, 'slip.uploaded', 'deposit_slip', id, { studentId, source, bytes: Math.round((image.base64.length * 3) / 4) });
    if (read)
      await audit(tx, auth, 'slip.read', 'deposit_slip', id, 'error' in read ? { provider: read.provider, error: read.error } : { provider: read.provider, confidence: reading!.confidence, kind: reading!.kind, amount: reading!.amount, slipNumber: reading!.slipNumber });
    await refreshFlags(tx, id);
    return { ...(await loadSlip(tx, id)), aiUsed: !!reading, aiError: read && 'error' in read ? true : false };
  });
}

/** Applies edited fields, auditing what changed (before → after). */
async function applyFields(tx: Tx, auth: TenantAuth, id: string, f: Fields, extra: Record<string, unknown> = {}) {
  const before = (await tx.query<any>(`select * from deposit_slips where id = $1 for update`, [id])).rows[0];
  const sets: string[] = [];
  const params: unknown[] = [id];
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const [k, col] of Object.entries(COLS) as [keyof Fields, string][]) {
    const v = f[k];
    if (v === undefined) continue;
    const old = before[col] instanceof Date ? (before[col] as Date).toISOString().slice(0, 10) : before[col] == null ? null : col === 'amount' ? Number(before[col]) : String(before[col]);
    if (old === v || (old == null && v == null)) continue;
    params.push(v);
    sets.push(`${col} = $${params.length}`);
    changes[k] = { from: old, to: v };
  }
  for (const [col, v] of Object.entries(extra)) {
    params.push(v);
    sets.push(`${col} = $${params.length}`);
  }
  if (sets.length) await tx.query(`update deposit_slips set ${sets.join(', ')}, updated_at = now() where id = $1`, params);
  if (Object.keys(changes).length) await audit(tx, auth, 'slip.edited', 'deposit_slip', id, { changes });
}

/** Note to the parent who sent the slip: SMS if they agreed to SMS, else in-app. */
async function notifyParent(tx: Tx, auth: TenantAuth, slip: any, text: string) {
  const u = (await tx.query<any>(`select s.uploaded_by, s.source, s.student_id from deposit_slips s where s.id = $1`, [slip.id])).rows[0];
  if (!u?.uploaded_by || u.source !== 'parent') return;
  const g = (
    await tx.query<any>(
      `select g.full_name, g.phone, g.email,
         coalesce((select c.granted from consents c where c.student_id = $2 and c.guardian_id = g.id and c.purpose = 'sms_notifications' order by c.recorded_at desc limit 1), false) as sms_ok
       from guardians g where g.user_id = $1 limit 1`,
      [u.uploaded_by, u.student_id],
    )
  ).rows[0];
  const sms = !!(g?.phone && g.sms_ok);
  await queueMessage(tx, {
    institutionId: auth.institutionId,
    channel: sms ? 'sms' : 'in_app',
    to: sms ? g.phone : g?.email ?? 'in-app',
    toName: g?.full_name ?? null,
    toUserId: u.uploaded_by,
    template: 'fees.slip',
    body: text,
    entity: 'deposit_slip',
    entityId: slip.id,
    createdBy: auth.user.id,
  });
}

// ───────────────────────── Parent
function guardian(c: Context<Env>) {
  const auth = requirePerm(c, 'children.view');
  requireModule(auth, 'finance');
  return auth;
}
async function isGuardianOf(tx: Tx, auth: TenantAuth, studentId: string) {
  return (await tx.query(`select 1 from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = $1 and g.user_id = $2`, [studentId, auth.user.id])).rows.length > 0;
}
async function mySlip(tx: Tx, auth: TenantAuth, id: string) {
  await ready(tx);
  const s = await loadSlip(tx, id);
  if (!(await isGuardianOf(tx, auth, s.studentId))) throw new HttpError(404, 'Slip not found');
  return s;
}

slipRoutes.get('/finance/my/children/:id/slips', async (c) => {
  const auth = guardian(c);
  const id = zUuid.parse(c.req.param('id'));
  const r = await tenant(auth, async (tx) => {
    if (!(await isGuardianOf(tx, auth, id))) throw new HttpError(404, 'Learner not found');
    if (!(await slipsReady(tx))) return { slips: [], available: false };
    const rows = (await tx.query<any>(`${SELECT} where s.student_id = $1 and (s.status <> 'draft' or s.uploaded_by = $2) order by s.created_at desc limit 20`, [id, auth.user.id])).rows;
    return { slips: rows.map(forParent), available: true };
  });
  return c.json(r);
});

slipRoutes.post('/finance/my/children/:id/slips', async (c) => {
  const auth = guardian(c);
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ image: zImage, note: zText(300) }));
  const s = await createSlip(auth, id, input.image, 'parent', input.note ?? null, async (tx) => {
    if (!(await isGuardianOf(tx, auth, id))) throw new HttpError(404, 'Learner not found');
  });
  return c.json(forParent(s), 201);
});

slipRoutes.patch('/finance/my/slips/:id', async (c) => {
  const auth = guardian(c);
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, fieldsSchema.extend({ note: zText(300) }));
  const r = await tenant(auth, async (tx) => {
    const s = await mySlip(tx, auth, id);
    if (!['draft', 'needs_info'].includes(s.status)) throw new HttpError(409, 'This slip is already with the school and cannot be changed.');
    const { note, ...fields } = input;
    await applyFields(tx, auth, id, fields, note !== undefined ? { parent_note: note } : {});
    await refreshFlags(tx, id);
    return forParent(await loadSlip(tx, id));
  });
  return c.json(r);
});

slipRoutes.post('/finance/my/slips/:id/submit', async (c) => {
  const auth = guardian(c);
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, fieldsSchema.extend({ note: zText(300) }));
  try {
    const r = await tenant(auth, async (tx) => {
      const s = await mySlip(tx, auth, id);
      if (!['draft', 'needs_info'].includes(s.status)) throw new HttpError(409, 'This slip is already with the school.');
      const { note, ...fields } = input;
      await applyFields(tx, auth, id, fields, note !== undefined ? { parent_note: note } : {});
      const now = await loadSlip(tx, id);
      const missing: Record<string, string[]> = {};
      if (!(now.amount > 0)) missing.amount = ['Enter the amount you paid'];
      if (!now.slipNo) missing.slipNo = ['Enter the slip or transaction number'];
      if (!now.date) missing.date = ['Enter the date you paid'];
      if (Object.keys(missing).length) throw new HttpError(422, 'Fill in the amount, slip number and date', missing);
      const flags = await refreshFlags(tx, id);
      const dup = flags.find((f) => f.code === 'duplicate');
      if (dup) throw new HttpError(409, `${dup.message}. The same slip cannot be sent twice.`, { slipNo: ['Already used'] });
      if (now.date > localDate()) throw new HttpError(422, 'The date cannot be in the future', { date: ['In the future'] });
      await tx.query(`update deposit_slips set status = 'pending', submitted_at = now(), updated_at = now() where id = $1`, [id]);
      await audit(tx, auth, 'slip.submitted', 'deposit_slip', id, { amount: now.amount, slipNo: now.slipNo, resubmitted: s.status === 'needs_info' });
      return forParent(await loadSlip(tx, id));
    });
    return c.json(r);
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'This slip number has already been sent. The same slip cannot be sent twice.', { slipNo: ['Already used'] });
    throw e;
  }
});

slipRoutes.delete('/finance/my/slips/:id', async (c) => {
  const auth = guardian(c);
  const id = zUuid.parse(c.req.param('id'));
  await tenant(auth, async (tx) => {
    const s = await mySlip(tx, auth, id);
    if (s.status !== 'draft') throw new HttpError(409, 'Only a slip you have not sent yet can be removed.');
    await tx.query(`delete from deposit_slips where id = $1`, [id]);
    await audit(tx, auth, 'slip.discarded', 'deposit_slip', id, {});
  });
  return c.json({ ok: true });
});

// ───────────────────────── Bursar
function collector(c: Context<Env>) {
  const auth = requirePerm(c, 'finance.collect');
  requireModule(auth, 'finance');
  return auth;
}

slipRoutes.get('/finance/slips', async (c) => {
  const auth = requirePerm(c, 'finance.view', 'finance.collect', 'finance.manage');
  requireModule(auth, 'finance');
  const q = query(c, z.object({ status: z.enum(['open', 'confirmed', 'rejected', 'all']).default('open') }));
  const r = await tenant(auth, async (tx) => {
    if (!(await slipsReady(tx))) return { slips: [], counts: { waiting: 0, notInBank: 0 }, notInBank: [], available: false };
    const where = { open: `s.status in ('pending','needs_info') or (s.status = 'draft' and s.source = 'office')`, confirmed: `s.status = 'confirmed'`, rejected: `s.status = 'rejected'`, all: `s.status <> 'draft'` }[q.status];
    const rows = (await tx.query<any>(`${SELECT} where ${where} order by coalesce(s.submitted_at, s.created_at) desc limit 200`)).rows;
    for (const s of rows) if (OPEN.includes(s.status)) s.flags = await refreshFlags(tx, s.id);
    const notInBank = (await tx.query<any>(`${SELECT} where ${NOT_IN_BANK_SQL} order by s.deposit_date limit 50`)).rows;
    const waiting = Number((await tx.query<{ n: number }>(`select count(*)::int as n from deposit_slips where status = 'pending'`)).rows[0].n);
    return { slips: rows.map(({ aiRead, ...s }: any) => s), counts: { waiting, notInBank: notInBank.length }, notInBank: notInBank.map(({ aiRead, ...s }: any) => s), available: true };
  });
  return c.json(r);
});

slipRoutes.post('/finance/slips', async (c) => {
  const auth = collector(c);
  const input = await body(c, z.object({ studentId: zUuid, image: zImage }));
  const s = await createSlip(auth, input.studentId, input.image, 'office', null, async (tx) => {
    if (!(await tx.query(`select 1 from students where id = $1`, [input.studentId])).rows.length) throw new HttpError(422, 'Choose a learner', { studentId: ['Not found'] });
  });
  return c.json(s, 201);
});

slipRoutes.get('/finance/slips/:id', async (c) => {
  const auth = requirePerm(c, 'finance.view', 'finance.collect', 'finance.manage');
  requireModule(auth, 'finance');
  const id = zUuid.parse(c.req.param('id'));
  const r = await tenant(auth, async (tx) => {
    await ready(tx);
    const s = await loadSlip(tx, id);
    if (OPEN.includes(s.status)) s.flags = await refreshFlags(tx, id);
    const trail = (
      await tx.query<any>(
        `select a.action, a.data, a.created_at as at, u.full_name as "by" from audit_log a left join users u on u.id = a.actor_user_id
         where (a.entity = 'deposit_slip' and a.entity_id = $1::text) or (a.entity = 'payment' and a.entity_id = $2::text) order by a.created_at, a.id`,
        [id, s.paymentId ?? ''],
      )
    ).rows;
    const balance = (await studentBalance(tx, s.studentId)).balance;
    return { ...s, trail, balance };
  });
  return c.json(r);
});

slipRoutes.patch('/finance/slips/:id', async (c) => {
  const auth = collector(c);
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, fieldsSchema);
  const r = await tenant(auth, async (tx) => {
    await ready(tx);
    const s = await loadSlip(tx, id);
    if (!OPEN.includes(s.status)) throw new HttpError(409, 'This slip has already been decided.');
    await applyFields(tx, auth, id, input);
    await refreshFlags(tx, id);
    return loadSlip(tx, id);
  });
  return c.json(r);
});

slipRoutes.post('/finance/slips/:id/confirm', async (c) => {
  const auth = collector(c);
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, fieldsSchema);
  try {
    const r = await tenant(auth, async (tx) => {
      await ready(tx);
      const s0 = await loadSlip(tx, id);
      if (s0.status === 'confirmed') throw new HttpError(409, `Already confirmed${s0.receiptNo ? ` as receipt ${s0.receiptNo}` : ''}.`);
      if (s0.status === 'rejected') throw new HttpError(409, 'This slip was rejected.');
      await applyFields(tx, auth, id, input);
      const s = await loadSlip(tx, id);
      const missing: Record<string, string[]> = {};
      if (!(s.amount > 0)) missing.amount = ['Enter an amount above zero'];
      if (!s.slipNo) missing.slipNo = ['Enter the slip or transaction number'];
      if (!s.date) missing.date = ['Enter the deposit date'];
      if (Object.keys(missing).length) throw new HttpError(422, 'Fill in the amount, slip number and date first', missing);
      if (s.date > localDate()) throw new HttpError(422, 'The deposit date cannot be in the future', { date: ['In the future'] });
      const flags = await refreshFlags(tx, id);
      const dup = flags.find((f) => f.code === 'duplicate');
      if (dup) throw new HttpError(409, `${dup.message}. Nothing was recorded twice.`, { slipNo: ['Already used'] });
      const note = ['Deposit slip', s.bankName, s.depositorName ? `by ${s.depositorName}` : null, s.narration].filter(Boolean).join(' · ').slice(0, 300);
      const p = await recordManualPayment(
        tx,
        auth,
        { studentId: s.studentId, amount: Math.round(s.amount * 100) / 100, method: 'bank', reference: s.slipNo, paidOn: s.date, payerName: s.depositorName, note },
        { source: 'deposit_slip', slipId: id, flags: flags.map((f) => f.code) },
      );
      await tx.query(`update deposit_slips set status = 'confirmed', payment_id = $2, decided_by = $3, decided_at = now(), updated_at = now() where id = $1`, [id, p.id, auth.user.id]);
      await refreshFlags(tx, id);
      await audit(tx, auth, 'slip.confirmed', 'deposit_slip', id, { paymentId: p.id, receiptNo: p.receiptNo, amount: s.amount, slipNo: s.slipNo, flags: flags.map((f) => f.code) });
      const bal = await studentBalance(tx, s.studentId);
      return { ...(await loadSlip(tx, id)), balance: bal.balance };
    });
    return c.json(r);
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'This slip number is already recorded. Nothing was recorded twice.', { slipNo: ['Already used'] });
    throw e;
  }
});

const decideSchema = z.object({ reason: z.string().trim().min(3, 'Write a short reason the parent will see').max(300) });

slipRoutes.post('/finance/slips/:id/reject', async (c) => {
  const auth = collector(c);
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, decideSchema);
  const r = await tenant(auth, async (tx) => {
    await ready(tx);
    const s = await loadSlip(tx, id);
    if (!OPEN.includes(s.status)) throw new HttpError(409, 'This slip has already been decided.');
    await tx.query(`update deposit_slips set status = 'rejected', staff_note = $2, decided_by = $3, decided_at = now(), updated_at = now() where id = $1`, [id, input.reason, auth.user.id]);
    await audit(tx, auth, 'slip.rejected', 'deposit_slip', id, { reason: input.reason });
    const school = (await tx.query<any>(`select name, currency from institutions where id = $1`, [auth.institutionId])).rows[0];
    await notifyParent(tx, auth, s, `${school.name}: your deposit slip${s.amount ? ` of ${smsMoney(s.amount, school.currency)}` : ''} for ${s.studentName} was not accepted. Reason: ${input.reason}`);
    return loadSlip(tx, id);
  });
  return c.json(r);
});

slipRoutes.post('/finance/slips/:id/ask', async (c) => {
  const auth = collector(c);
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ note: z.string().trim().min(3, 'Write what you need from the parent').max(300) }));
  const r = await tenant(auth, async (tx) => {
    await ready(tx);
    const s = await loadSlip(tx, id);
    if (!['pending', 'needs_info'].includes(s.status) || s.source !== 'parent') throw new HttpError(409, 'You can only ask the parent about a slip they sent.');
    await tx.query(`update deposit_slips set status = 'needs_info', staff_note = $2, updated_at = now() where id = $1`, [id, input.note]);
    await audit(tx, auth, 'slip.asked', 'deposit_slip', id, { note: input.note });
    const school = (await tx.query<any>(`select name from institutions where id = $1`, [auth.institutionId])).rows[0];
    await notifyParent(tx, auth, s, `${school.name}: about your deposit slip for ${s.studentName}: ${input.note} Open the app to reply.`);
    return loadSlip(tx, id);
  });
  return c.json(r);
});

// ───────────────────────── Photo (finance staff, or a guardian of the learner)
slipRoutes.get('/finance/slips/:id/image', async (c) => {
  const auth = requirePerm(c, 'finance.view', 'finance.collect', 'finance.manage', 'children.view');
  requireModule(auth, 'finance');
  const id = zUuid.parse(c.req.param('id'));
  const img = await tenant(auth, async (tx) => {
    await ready(tx);
    const row = (await tx.query<{ image: string; student_id: string }>(`select image, student_id from deposit_slips where id = $1`, [id])).rows[0];
    if (!row) return null;
    if (!can(auth, 'finance.view', 'finance.collect', 'finance.manage') && !(await isGuardianOf(tx, auth, row.student_id))) return null;
    return row.image;
  });
  const m = img ? IMAGE_RE.exec(img) : null;
  if (!m) throw new HttpError(404, 'Slip not found');
  return c.body(Buffer.from(m[2], 'base64'), 200, { 'Content-Type': m[1], 'Cache-Control': 'private, max-age=86400' });
});

// ───────────────────────── The school's bank accounts (checked against each slip)
slipRoutes.get('/finance/bank-accounts', async (c) => {
  const auth = requirePerm(c, 'finance.view', 'finance.collect', 'finance.manage', 'children.view');
  requireModule(auth, 'finance');
  const rows = await tenant(auth, async (tx) => {
    if (!(await slipsReady(tx))) return [];
    return (
      await tx.query(`select id, bank_name as "bankName", branch, account_number as "accountNumber", account_name as "accountName" from school_bank_accounts order by created_at`)
    ).rows;
  });
  return c.json(rows);
});

slipRoutes.post('/finance/bank-accounts', async (c) => {
  const auth = requirePerm(c, 'finance.manage');
  requireModule(auth, 'finance');
  const input = await body(
    c,
    z.object({
      bankName: z.string().trim().min(1, 'Enter the bank').max(80),
      branch: zText(80),
      accountNumber: z.string().trim().min(3, 'Enter the account number').max(40),
      accountName: zText(120),
    }),
  );
  try {
    const r = await tenant(auth, async (tx) => {
      await ready(tx);
      const row = (
        await tx.query<{ id: string }>(
          `insert into school_bank_accounts (institution_id, bank_name, branch, account_number, account_name, created_by) values ($1,$2,$3,$4,$5,$6) returning id`,
          [auth.institutionId, input.bankName, input.branch ?? null, input.accountNumber, input.accountName ?? null, auth.user.id],
        )
      ).rows[0];
      await audit(tx, auth, 'finance.bank_account_added', 'school_bank_account', row.id, { bankName: input.bankName, accountNumber: input.accountNumber });
      return row;
    });
    return c.json(r, 201);
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'That account is already on file', { accountNumber: ['Already on file'] });
    throw e;
  }
});

slipRoutes.delete('/finance/bank-accounts/:id', async (c) => {
  const auth = requirePerm(c, 'finance.manage');
  requireModule(auth, 'finance');
  const id = zUuid.parse(c.req.param('id'));
  await tenant(auth, async (tx) => {
    await ready(tx);
    const row = (await tx.query<any>(`delete from school_bank_accounts where id = $1 returning bank_name, account_number`, [id])).rows[0];
    if (!row) throw new HttpError(404, 'Account not found');
    await audit(tx, auth, 'finance.bank_account_removed', 'school_bank_account', id, { bankName: row.bank_name, accountNumber: row.account_number });
  });
  return c.json({ ok: true });
});
