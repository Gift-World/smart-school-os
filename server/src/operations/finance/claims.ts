import { createHash } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { audit, can, myStaffId, requireModule, requirePerm, tenant, type Env, type TenantAuth } from '../../core/identity/context.js';
import { body, HttpError, isUniqueViolation, query, zDate, zUuid } from '../../core/lib/http.js';
import { addDays, localDate } from '../../core/lib/time.js';
import type { Tx } from '../../core/db/client.js';
import { queueMessage, smsMoney } from '../../core/messaging/outbox.js';
import { EXPENSE_CATEGORIES } from './routes.js';
import { IMAGE_RE, parseImage, zImage } from './slips.js';
import { readReceipt } from './receipt-reader.js';

/**
 * Staff receipts. Anyone on the staff photographs a receipt with their phone, checks what Owlbrain
 * read and sends it. Someone who manages money (never the same person) approves it: that creates the
 * expense, with the photo attached for good. Every step is audited and tells the other side.
 */
export const claimRoutes = new Hono<Env>();

export async function claimsReady(tx: Tx) {
  return !!(await tx.query<{ t: string | null }>(`select to_regclass('expense_claims')::text as t`)).rows[0]?.t;
}
async function ready(tx: Tx) {
  if (!(await claimsReady(tx))) throw new HttpError(503, 'Receipts need database update 0031.');
}

const claimant = (c: Context<Env>) => {
  const auth = requirePerm(c, 'attendance.clock', 'finance.manage');
  requireModule(auth, 'finance');
  return auth;
};
const approver = (c: Context<Env>) => {
  const auth = requirePerm(c, 'finance.manage');
  requireModule(auth, 'finance');
  return auth;
};

const opt = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => (v ? v : v === undefined ? undefined : null));
const optNum = (max: number) => z.coerce.number().finite().positive('Must be above zero').max(max, 'That looks too large').nullable().optional();
const fieldsSchema = z.object({
  category: z.enum(EXPENSE_CATEGORIES as [string, ...string[]]).nullable().optional(),
  payee: opt(120),
  amount: optNum(10_000_000),
  spentOn: zDate.nullable().optional().or(z.literal('').transform(() => null)),
  receiptNo: opt(60),
  paidFrom: z.enum(['own', 'school']).optional(),
  method: z.enum(['mpesa', 'bank', 'cash', 'cheque']).nullable().optional(),
  vehicleReg: opt(20),
  litres: optNum(5000),
  odometer: optNum(5_000_000).transform((v) => (v == null ? v : Math.round(v))),
  note: opt(300),
});
type Fields = z.infer<typeof fieldsSchema>;
const COLS: Record<keyof Fields, string> = {
  category: 'category', payee: 'payee', amount: 'amount', spentOn: 'spent_on', receiptNo: 'receipt_no', paidFrom: 'paid_from', method: 'method',
  vehicleReg: 'vehicle_reg', litres: 'litres', odometer: 'odometer', note: 'note',
};

const SELECT = `select e.id, e.status, e.category, e.payee, e.amount::float8 as amount, e.spent_on::text as "spentOn", e.receipt_no as "receiptNo",
  e.paid_from as "paidFrom", e.method, e.vehicle_reg as "vehicleReg", e.litres::float8 as litres, e.odometer, e.note, e.staff_note as "staffNote",
  e.ai_provider as "aiProvider", e.ai_confidence::float8 as "aiConfidence", e.ai_warnings as "aiWarnings",
  coalesce((e.ai_read->>'looksEdited')::boolean, false) as "looksEdited", coalesce((e.ai_read->>'unreadable')::boolean, false) as unreadable,
  e.expense_id as "expenseId", e.claimed_by as "claimedById", cu.full_name as "claimedBy",
  (select st.job_title from staff st where st.user_id = e.claimed_by limit 1) as "jobTitle",
  du.full_name as "decidedBy", e.decided_at as "decidedAt", e.repaid_at as "repaidAt", e.submitted_at as "submittedAt", e.created_at as "createdAt"
  from expense_claims e join users cu on cu.id = e.claimed_by left join users du on du.id = e.decided_by`;

async function load(tx: Tx, id: string) {
  await ready(tx);
  const r = (await tx.query<any>(`${SELECT} where e.id = $1`, [id])).rows[0];
  if (!r) throw new HttpError(404, 'Receipt not found');
  return r;
}
async function loadMine(tx: Tx, auth: TenantAuth, id: string) {
  const r = await load(tx, id);
  if (r.claimedById !== auth.user.id) throw new HttpError(404, 'Receipt not found');
  return r;
}

/** Things the person deciding should look at. They never block a decision. */
async function checks(tx: Tx, c: any) {
  const out: { code: string; detail?: string }[] = [];
  if (c.unreadable) out.push({ code: 'unreadable' });
  if (c.looksEdited) out.push({ code: 'edited' });
  if (c.aiProvider && c.aiConfidence != null && c.aiConfidence < 0.6 && !c.unreadable) out.push({ code: 'unsure' });
  if (c.spentOn && c.spentOn < addDays(localDate(), -60)) out.push({ code: 'old' });
  if (c.amount && (c.receiptNo || (c.payee && c.spentOn))) {
    const dup = (
      await tx.query<any>(
        `select u.full_name as who from expense_claims x join users u on u.id = x.claimed_by
         where x.id <> $1 and x.status in ('pending','needs_info','approved') and x.amount = $2
           and (upper(x.receipt_no) = upper($3::text) or (lower(x.payee) = lower($4::text) and x.spent_on = $5::date)) limit 1`,
        [c.id, c.amount, c.receiptNo, c.payee, c.spentOn],
      )
    ).rows[0];
    if (dup) out.push({ code: 'maybe_twice', detail: dup.who });
    else {
      const exp = (await tx.query<any>(`select payee from expenses where amount = $1 and (upper(reference) = upper($2::text) or (lower(payee) = lower($3::text) and spent_on = $4::date)) limit 1`, [c.amount, c.receiptNo, c.payee, c.spentOn])).rows[0];
      if (exp && c.status !== 'approved') out.push({ code: 'maybe_recorded', detail: exp.payee });
    }
  }
  return out;
}

async function apply(tx: Tx, auth: TenantAuth, id: string, f: Fields) {
  const before = (await tx.query<any>(`select *, spent_on::text as spent_on from expense_claims where id = $1 for update`, [id])).rows[0];
  const sets: string[] = [];
  const params: unknown[] = [id];
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const [k, col] of Object.entries(COLS) as [keyof Fields, string][]) {
    const v = f[k];
    if (v === undefined) continue;
    const old = before[col] == null ? null : ['amount', 'litres', 'odometer'].includes(col) ? Number(before[col]) : before[col];
    if (old === v) continue;
    params.push(v);
    sets.push(`${col} = $${params.length}`);
    changes[k] = { from: old, to: v };
  }
  if (!sets.length) return;
  await tx.query(`update expense_claims set ${sets.join(', ')}, updated_at = now() where id = $1`, params);
  await audit(tx, auth, 'receipt.edited', 'expense_claim', id, { changes });
}

function requireComplete(c: any) {
  const missing: Record<string, string[]> = {};
  if (!(c.amount > 0)) missing.amount = ['Enter the total on the receipt'];
  if (!c.payee) missing.payee = ['Who was paid?'];
  if (!c.spentOn) missing.spentOn = ['Enter the date on the receipt'];
  if (!c.category) missing.category = ['Choose what it was for'];
  if (Object.keys(missing).length) throw new HttpError(422, 'Fill in the missing details', missing);
  if (c.spentOn > localDate()) throw new HttpError(422, 'The date cannot be in the future', { spentOn: ['In the future'] });
}

async function tell(tx: Tx, auth: TenantAuth, userIds: string[], id: string, text: string) {
  for (const u of userIds)
    await queueMessage(tx, { institutionId: auth.institutionId, channel: 'in_app', to: 'in-app', toUserId: u, template: 'expense.receipt', body: text, entity: 'expense_claim', entityId: id, createdBy: auth.user.id });
}
const money = async (tx: Tx, auth: TenantAuth, n: number) => smsMoney(n, (await tx.query<any>(`select currency from institutions where id = $1`, [auth.institutionId])).rows[0].currency);
const sameTwice = () => new HttpError(409, 'This photo has already been sent. The same receipt cannot be sent twice.');

// ───────────────────────── Anyone on the staff: my receipts
claimRoutes.get('/finance/receipts/mine', async (c) => {
  const auth = claimant(c);
  return c.json(
    await tenant(auth, async (tx) => {
      if (!(await claimsReady(tx))) return { available: false, receipts: [], categories: EXPENSE_CATEGORIES, owed: 0, vehicleReg: null };
      const receipts = (await tx.query<any>(`${SELECT} where e.claimed_by = $1 order by e.created_at desc limit 60`, [auth.user.id])).rows;
      const sid = await myStaffId(tx, auth);
      const v = sid ? (await tx.query<any>(`select reg_no from transport_vehicles where driver_staff_id = $1 and active order by created_at limit 1`, [sid])).rows[0] : null;
      const owed = receipts.filter((r) => r.status === 'approved' && r.paidFrom === 'own' && !r.repaidAt).reduce((a, r) => a + r.amount, 0);
      return { available: true, receipts, categories: EXPENSE_CATEGORIES, owed, vehicleReg: v?.reg_no ?? null };
    }),
  );
});

claimRoutes.post('/finance/receipts', async (c) => {
  const auth = claimant(c);
  const input = await body(c, z.object({ image: zImage }));
  const image = parseImage(input.image);
  const hash = createHash('sha256').update(image.base64).digest('hex');
  await tenant(auth, async (tx) => {
    await ready(tx);
    if ((await tx.query(`select 1 from expense_claims where image_hash = $1 and status in ('pending','needs_info','approved')`, [hash])).rows.length) throw sameTwice();
    const n = (await tx.query<{ n: number }>(`select count(*)::int as n from expense_claims where claimed_by = $1 and created_at > now() - interval '1 hour'`, [auth.user.id])).rows[0].n;
    if (n >= 30) throw new HttpError(429, 'That is a lot of receipts in one hour. Try again later.');
  });
  // Reading takes a few seconds: it happens outside any database transaction.
  const read = await readReceipt(image, EXPENSE_CATEGORIES);
  const r = read && 'reading' in read ? read.reading : null;
  const out = await tenant(auth, async (tx) => {
    const sid = await myStaffId(tx, auth);
    const fuel = r?.category === 'Transport & fuel';
    const own = sid && fuel && !r?.vehicleReg ? (await tx.query<any>(`select reg_no from transport_vehicles where driver_staff_id = $1 and active order by created_at limit 1`, [sid])).rows[0]?.reg_no : null;
    const id = (
      await tx.query<{ id: string }>(
        `insert into expense_claims (institution_id, claimed_by, image, image_hash, ai_provider, ai_read, ai_confidence, ai_warnings, category, payee, amount, spent_on, receipt_no, method, vehicle_reg, litres, odometer, note)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) returning id`,
        [
          auth.institutionId, auth.user.id, input.image, hash, read?.provider ?? null, r ? JSON.stringify(r) : null, r?.confidence ?? null,
          JSON.stringify(r?.warnings ?? []), r?.category ?? null, r?.payee ?? null, r?.amount ?? null, r?.date ?? null, r?.receiptNumber ?? null, r?.method ?? null,
          r?.vehicleReg ?? own ?? null, r?.litres ?? null, r?.odometer ?? null, r?.items ?? null,
        ],
      )
    ).rows[0].id;
    await audit(tx, auth, 'receipt.photographed', 'expense_claim', id, read ? ('error' in read ? { provider: read.provider, error: read.error } : { provider: read.provider, confidence: r!.confidence, amount: r!.amount }) : {});
    return { ...(await load(tx, id)), aiUsed: !!r, aiError: !!read && 'error' in read };
  });
  return c.json(out, 201);
});

claimRoutes.post('/finance/receipts/:id/send', async (c) => {
  const auth = claimant(c);
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, fieldsSchema);
  try {
    return c.json(
      await tenant(auth, async (tx) => {
        const before = await loadMine(tx, auth, id);
        if (!['draft', 'needs_info'].includes(before.status)) throw new HttpError(409, 'This receipt is already with the school office.');
        await apply(tx, auth, id, input);
        const now = await load(tx, id);
        requireComplete(now);
        await tx.query(`update expense_claims set status = 'pending', submitted_at = now(), updated_at = now() where id = $1`, [id]);
        await audit(tx, auth, 'receipt.sent', 'expense_claim', id, { amount: now.amount, payee: now.payee, again: before.status === 'needs_info' });
        const who = (
          await tx.query<{ id: string }>(
            `select distinct m.user_id as id from memberships m join roles r on r.id = m.role_id where m.status = 'active' and 'finance.manage' = any(r.permissions) and m.user_id <> $1`,
            [auth.user.id],
          )
        ).rows.map((x) => x.id);
        await tell(tx, auth, who, id, `${now.claimedBy} sent a receipt: ${await money(tx, auth, now.amount)} to ${now.payee}.`);
        return load(tx, id);
      }),
    );
  } catch (e) {
    if (isUniqueViolation(e)) throw sameTwice();
    throw e;
  }
});

claimRoutes.delete('/finance/receipts/:id', async (c) => {
  const auth = claimant(c);
  const id = zUuid.parse(c.req.param('id'));
  await tenant(auth, async (tx) => {
    const r = await loadMine(tx, auth, id);
    if (r.status !== 'draft') throw new HttpError(409, 'Only a receipt you have not sent yet can be removed.');
    await tx.query(`delete from expense_claims where id = $1`, [id]);
    await audit(tx, auth, 'receipt.discarded', 'expense_claim', id, {});
  });
  return c.json({ ok: true });
});

// ───────────────────────── The bursar
claimRoutes.get('/finance/receipts', async (c) => {
  const auth = requirePerm(c, 'finance.view', 'finance.manage');
  requireModule(auth, 'finance');
  const q = query(c, z.object({ status: z.enum(['open', 'approved', 'rejected']).default('open') }));
  return c.json(
    await tenant(auth, async (tx) => {
      if (!(await claimsReady(tx))) return { available: false, receipts: [], waiting: 0, toRepay: 0 };
      const where = { open: `e.status in ('pending','needs_info')`, approved: `e.status = 'approved'`, rejected: `e.status = 'rejected'` }[q.status];
      const rows = (await tx.query<any>(`${SELECT} where ${where} order by (e.status = 'pending') desc, coalesce(e.submitted_at, e.created_at) desc limit 200`)).rows;
      const n = (
        await tx.query<any>(
          `select count(*) filter (where status = 'pending')::int as waiting, coalesce(sum(amount) filter (where status = 'approved' and paid_from = 'own' and repaid_at is null), 0)::float8 as "toRepay" from expense_claims`,
        )
      ).rows[0];
      return { available: true, receipts: rows, ...n, categories: EXPENSE_CATEGORIES };
    }),
  );
});

claimRoutes.get('/finance/receipts/:id', async (c) => {
  const auth = requirePerm(c, 'finance.view', 'finance.manage', 'attendance.clock');
  requireModule(auth, 'finance');
  const id = zUuid.parse(c.req.param('id'));
  return c.json(
    await tenant(auth, async (tx) => {
      const money = can(auth, 'finance.view', 'finance.manage');
      const r = money ? await load(tx, id) : await loadMine(tx, auth, id);
      const trail = (
        await tx.query(`select a.action, a.created_at as at, u.full_name as "by" from audit_log a left join users u on u.id = a.actor_user_id where a.entity = 'expense_claim' and a.entity_id = $1::text order by a.created_at, a.id`, [id])
      ).rows;
      return { ...r, checks: money ? await checks(tx, r) : [], trail, mine: r.claimedById === auth.user.id };
    }),
  );
});

claimRoutes.post('/finance/receipts/:id/approve', async (c) => {
  const auth = approver(c);
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, fieldsSchema);
  return c.json(
    await tenant(auth, async (tx) => {
      await ready(tx);
      await tx.query(`select 1 from expense_claims where id = $1 for update`, [id]); // two people tapping at once record it once
      const before = await load(tx, id);
      if (!['pending', 'needs_info'].includes(before.status)) throw new HttpError(409, 'This receipt has already been decided.');
      if (before.claimedById === auth.user.id) throw new HttpError(403, 'Someone else must approve your own receipt.');
      await apply(tx, auth, id, input);
      const r = await load(tx, id);
      requireComplete(r);
      const note = [r.note, r.vehicleReg, r.litres ? `${r.litres} L` : null, `Receipt from ${r.claimedBy}`].filter(Boolean).join(' · ').slice(0, 300);
      const expenseId = (
        await tx.query<{ id: string }>(
          `insert into expenses (institution_id, category, payee, amount, spent_on, method, reference, note, recorded_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
          [auth.institutionId, r.category, r.payee, r.amount, r.spentOn, r.method ?? 'cash', r.receiptNo, note, auth.user.id],
        )
      ).rows[0].id;
      await tx.query(`update expense_claims set status = 'approved', expense_id = $2, decided_by = $3, decided_at = now(), updated_at = now() where id = $1`, [id, expenseId, auth.user.id]);
      await audit(tx, auth, 'receipt.approved', 'expense_claim', id, { expenseId, amount: r.amount });
      await audit(tx, auth, 'expense.recorded', 'expense', expenseId, { category: r.category, amount: r.amount, receiptId: id });
      await tell(tx, auth, [r.claimedById], id, `Your receipt of ${await money(tx, auth, r.amount)} (${r.payee}) was approved.${r.paidFrom === 'own' ? ' The school will pay you back.' : ''}`);
      return load(tx, id);
    }),
  );
});

/** Ask a question or say no. The person sees the words. */
claimRoutes.post('/finance/receipts/:id/:what{ask|reject}', async (c) => {
  const auth = approver(c);
  const id = zUuid.parse(c.req.param('id'));
  const ask = c.req.param('what') === 'ask';
  const input = await body(c, z.object({ note: z.string().trim().min(3, 'Write a few words they will see').max(300) }));
  return c.json(
    await tenant(auth, async (tx) => {
      await ready(tx);
      await tx.query(`select 1 from expense_claims where id = $1 for update`, [id]);
      const r = await load(tx, id);
      if (!['pending', 'needs_info'].includes(r.status)) throw new HttpError(409, 'This receipt has already been decided.');
      if (r.claimedById === auth.user.id) throw new HttpError(403, 'Someone else must decide your own receipt.');
      if (ask) await tx.query(`update expense_claims set status = 'needs_info', staff_note = $2, updated_at = now() where id = $1`, [id, input.note]);
      else await tx.query(`update expense_claims set status = 'rejected', staff_note = $2, decided_by = $3, decided_at = now(), updated_at = now() where id = $1`, [id, input.note, auth.user.id]);
      await audit(tx, auth, ask ? 'receipt.asked' : 'receipt.rejected', 'expense_claim', id, { note: input.note });
      await tell(tx, auth, [r.claimedById], id, `${ask ? 'A question about your receipt' : 'Your receipt was not accepted'} (${r.payee}, ${await money(tx, auth, r.amount)}): ${input.note}`);
      return load(tx, id);
    }),
  );
});

/** The person used their own money and has now been paid back. */
claimRoutes.post('/finance/receipts/:id/repaid', async (c) => {
  const auth = approver(c);
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ reference: opt(60) }));
  return c.json(
    await tenant(auth, async (tx) => {
      const r = await load(tx, id);
      if (r.status !== 'approved' || r.paidFrom !== 'own') throw new HttpError(409, 'There is nothing to pay back on this receipt.');
      if (r.claimedById === auth.user.id) throw new HttpError(403, 'Someone else must record paying you back.');
      const done = await tx.query(`update expense_claims set repaid_at = now(), repaid_by = $2, repaid_reference = $3, updated_at = now() where id = $1 and repaid_at is null returning id`, [id, auth.user.id, input.reference ?? null]);
      if (!done.rows.length) throw new HttpError(409, 'This was already paid back.');
      await audit(tx, auth, 'receipt.repaid', 'expense_claim', id, { amount: r.amount, reference: input.reference ?? null });
      await tell(tx, auth, [r.claimedById], id, `You have been paid back ${await money(tx, auth, r.amount)} for ${r.payee}.`);
      return load(tx, id);
    }),
  );
});

// ───────────────────────── The photo (money staff, or the person who took it)
claimRoutes.get('/finance/receipts/:id/image', async (c) => {
  const auth = requirePerm(c, 'finance.view', 'finance.manage', 'attendance.clock');
  requireModule(auth, 'finance');
  const id = zUuid.parse(c.req.param('id'));
  const row = await tenant(auth, async (tx) => {
    await ready(tx);
    return (await tx.query<any>(`select image, claimed_by from expense_claims where id = $1`, [id])).rows[0];
  });
  const m = row && (row.claimed_by === auth.user.id || can(auth, 'finance.view', 'finance.manage')) ? IMAGE_RE.exec(row.image) : null;
  if (!m) throw new HttpError(404, 'Receipt not found');
  return c.body(Buffer.from(m[2], 'base64'), 200, { 'Content-Type': m[1], 'Cache-Control': 'private, max-age=86400' });
});
