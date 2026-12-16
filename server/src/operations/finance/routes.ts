import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { requirePerm, requireModule, tenant, audit, can, type Env, type TenantAuth } from '../../core/identity/context.js';
import { body, query, HttpError, forbidden, zDate, zUuid, isUniqueViolation } from '../../core/lib/http.js';
import { localDate, addDays } from '../../core/lib/time.js';
import type { Permission } from '../../core/authz/permissions.js';
import type { Tx } from '../../core/db/client.js';
import { queueMessage, smsMoney } from '../../core/messaging/outbox.js';
import { SMS, languagesOf, type Lang } from '../../core/messaging/lang.js';
import { BAL_CTE, confirmPayment, formatDocNo, nextDocNo, paybillNumber, primaryGuardian, reserveNumbers, statement, studentBalance, tzName } from './ledger.js';
import { handleC2bConfirmation, handleStkCallback, mpesaMode, normalizeMpesaPhone, sendStkPush, settleDueSimulation } from './mpesa.js';
import { insertRows, round2 } from './util.js';
import { linkSlips, loadDirectory, matchRows } from './bank-import.js';
import { mpesaSchoolRoutes, schoolMpesaMode, schoolPaybill, sendSchoolStk } from './mpesa-school.js';
import { logDuplicateAttempt, trailRoutes } from './trail.js';
import { reconcileRoutes } from './reconcile.js';
import { recordStatement, slipCandidates } from './slip-checks.js';

export const financeRoutes = new Hono<Env>();
// Per-school M-Pesa (settings, Safaricom callbacks), the payment trail and the daily M-Pesa check.
financeRoutes.route('/', mpesaSchoolRoutes);
financeRoutes.route('/', trailRoutes);
financeRoutes.route('/', reconcileRoutes);

// ───────────────────────── Guards
/** Staff guard: finance module in the plan + one of the permissions. */
function staff(c: Context<Env>, ...perms: Permission[]): TenantAuth {
  const auth = requirePerm(c, ...perms);
  requireModule(auth, 'finance');
  return auth;
}
const VIEW: Permission[] = ['finance.view', 'finance.collect', 'finance.manage'];
const isFinanceStaff = (auth: TenantAuth) => can(auth, ...VIEW);

/** True when the signed-in user is a guardian of the learner. */
async function isGuardianOf(tx: Tx, auth: TenantAuth, studentId: string) {
  return (
    await tx.query(`select 1 from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = $1 and g.user_id = $2`, [studentId, auth.user.id])
  ).rows.length > 0;
}

const zMoney = z.coerce.number({ invalid_type_error: 'Enter an amount' }).positive('Enter an amount above zero').max(10_000_000, 'That amount looks too large');
const zOptText = (max: number) => z.string().trim().max(max).optional().transform((v) => (v ? v : undefined));
const zOptDate = zDate.optional().nullable().or(z.literal('').transform(() => null));
const learnerName = `s.first_name || ' ' || s.last_name`;
const METHOD_LABEL: Record<string, string> = { mpesa: 'M-Pesa', bank: 'Bank', cash: 'Cash', cheque: 'Cheque' };

async function schoolName(tx: Tx, institutionId: string) {
  return (await tx.query<{ name: string; currency: string }>(`select name, currency from institutions where id = $1`, [institutionId])).rows[0];
}

/** `paid_at` for a payment received on a given school-local date (now if today). */
function paidAtFor(paidOn: string | null | undefined): { sql: string; param: string | null } {
  const today = localDate();
  if (!paidOn || paidOn === today) return { sql: 'now()', param: null };
  return { sql: `(($P::date + time '12:00') at time zone '${tzName().replace(/'/g, '')}')`, param: paidOn };
}

// ───────────────────────── Options for forms
financeRoutes.get('/finance/options', async (c) => {
  const auth = staff(c, ...VIEW);
  const data = await tenant(auth, async (tx) => {
    const periods = (
      await tx.query(
        `select p.id, p.name, y.name as "yearName", p.is_current as "isCurrent", p.starts_on as "startsOn", p.ends_on as "endsOn"
         from academic_periods p join academic_years y on y.id = p.academic_year_id order by p.starts_on desc`,
      )
    ).rows;
    const levels = (await tx.query(`select l.id, l.name, l.stage, (select count(*) from students s join classes c on c.id = s.class_id where c.level_id = l.id and s.status = 'active')::int as learners from levels l order by l.sort_order`)).rows;
    const classes = (await tx.query(`select c.id, c.name, c.level_id as "levelId" from classes c join levels l on l.id = c.level_id order by l.sort_order, c.name`)).rows;
    return { periods, levels, classes, currentPeriodId: (periods as any[]).find((p) => p.isCurrent)?.id ?? null, mpesa: await schoolMpesaMode(tx, auth.institutionId), paybill: await schoolPaybill(tx, auth.institutionId), canSms: can(auth, 'messages.send') };
  });
  return c.json(data);
});

// ───────────────────────── Fee structures
const structureSchema = z.object({
  name: zOptText(80),
  academicPeriodId: zUuid,
  levelId: zUuid.nullable().optional().or(z.literal('').transform(() => null)),
  dueDate: zOptDate,
  notes: zOptText(500),
  items: z
    .array(z.object({ name: z.string().trim().min(1, 'Name the fee item').max(60), amount: z.coerce.number().min(0, 'Amount cannot be negative').max(10_000_000) }))
    .min(1, 'Add at least one fee item')
    .max(30),
});

async function structureName(tx: Tx, input: z.infer<typeof structureSchema>) {
  if (input.name) return input.name;
  const period = (await tx.query<{ name: string; year: string }>(`select p.name, y.name as year from academic_periods p join academic_years y on y.id = p.academic_year_id where p.id = $1`, [input.academicPeriodId])).rows[0];
  const level = input.levelId ? (await tx.query<{ name: string }>(`select name from levels where id = $1`, [input.levelId])).rows[0] : null;
  return `${level?.name ?? 'Whole school'} · ${period?.name ?? 'Term'} ${period?.year ?? ''}`.trim();
}

async function checkStructureRefs(tx: Tx, input: z.infer<typeof structureSchema>) {
  if (!(await tx.query('select 1 from academic_periods where id = $1', [input.academicPeriodId])).rows.length) throw new HttpError(422, 'Choose a term', { academicPeriodId: ['Not found'] });
  if (input.levelId && !(await tx.query('select 1 from levels where id = $1', [input.levelId])).rows.length) throw new HttpError(422, 'Choose a level', { levelId: ['Not found'] });
}

financeRoutes.get('/finance/structures', async (c) => {
  const auth = staff(c, ...VIEW);
  const q = query(c, z.object({ periodId: zUuid.optional() }));
  const rows = await tenant(auth, async (tx) => {
    const params: unknown[] = [];
    let where = 'true';
    if (q.periodId) {
      params.push(q.periodId);
      where = `fs.academic_period_id = $1`;
    }
    const list = (
      await tx.query<any>(
        `select fs.id, fs.name, fs.academic_period_id as "academicPeriodId", p.name as "periodName", y.name as "yearName", p.is_current as "isCurrentPeriod",
           fs.level_id as "levelId", l.name as "levelName", fs.due_date as "dueDate", fs.notes, fs.created_at as "createdAt",
           coalesce((select sum(amount) from fee_structure_items i where i.fee_structure_id = fs.id), 0)::float8 as total,
           (select count(*) from invoices i where i.fee_structure_id = fs.id and i.status = 'open')::int as invoiced,
           (select count(*) from students s join classes c on c.id = s.class_id where s.status = 'active' and (fs.level_id is null or c.level_id = fs.level_id))::int as eligible
         from fee_structures fs join academic_periods p on p.id = fs.academic_period_id join academic_years y on y.id = p.academic_year_id
         left join levels l on l.id = fs.level_id
         where ${where} order by p.starts_on desc, l.sort_order nulls first, fs.name`,
        params,
      )
    ).rows;
    const items = list.length
      ? (await tx.query<any>(`select id, fee_structure_id as "structureId", name, amount::float8 as amount from fee_structure_items where fee_structure_id = any($1) order by sort_order, name`, [list.map((r) => r.id)])).rows
      : [];
    return list.map((r) => ({ ...r, items: items.filter((i) => i.structureId === r.id).map(({ structureId: _s, ...i }) => i) }));
  });
  return c.json(rows);
});

financeRoutes.post('/finance/structures', async (c) => {
  const auth = staff(c, 'finance.manage');
  const input = await body(c, structureSchema);
  const result = await tenant(auth, async (tx) => {
    await checkStructureRefs(tx, input);
    const name = await structureName(tx, input);
    const id = (
      await tx.query<{ id: string }>(
        `insert into fee_structures (institution_id, academic_period_id, level_id, name, due_date, notes, created_by) values ($1,$2,$3,$4,$5,$6,$7) returning id`,
        [auth.institutionId, input.academicPeriodId, input.levelId ?? null, name, input.dueDate ?? null, input.notes ?? null, auth.user.id],
      )
    ).rows[0].id;
    await insertRows(tx, 'fee_structure_items', ['institution_id', 'fee_structure_id', 'name', 'amount', 'sort_order'], input.items.map((it, i) => [auth.institutionId, id, it.name, it.amount, i]));
    await audit(tx, auth, 'fee_structure.created', 'fee_structure', id, { name, total: input.items.reduce((a, b) => a + b.amount, 0) });
    return { id, name };
  });
  return c.json(result, 201);
});

financeRoutes.put('/finance/structures/:id', async (c) => {
  const auth = staff(c, 'finance.manage');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, structureSchema);
  await tenant(auth, async (tx) => {
    if (!(await tx.query('select 1 from fee_structures where id = $1', [id])).rows.length) throw new HttpError(404, 'Fee structure not found');
    await checkStructureRefs(tx, input);
    const name = await structureName(tx, input);
    await tx.query(`update fee_structures set academic_period_id = $2, level_id = $3, name = $4, due_date = $5, notes = $6 where id = $1`, [id, input.academicPeriodId, input.levelId ?? null, name, input.dueDate ?? null, input.notes ?? null]);
    await tx.query(`delete from fee_structure_items where fee_structure_id = $1`, [id]);
    await insertRows(tx, 'fee_structure_items', ['institution_id', 'fee_structure_id', 'name', 'amount', 'sort_order'], input.items.map((it, i) => [auth.institutionId, id, it.name, it.amount, i]));
    await audit(tx, auth, 'fee_structure.updated', 'fee_structure', id, { name });
  });
  return c.json({ ok: true, note: 'Changes apply to invoices generated from now on. Invoices already issued keep their amounts.' });
});

financeRoutes.delete('/finance/structures/:id', async (c) => {
  const auth = staff(c, 'finance.manage');
  const id = zUuid.parse(c.req.param('id'));
  await tenant(auth, async (tx) => {
    const n = (await tx.query<{ n: number }>(`select count(*)::int as n from invoices where fee_structure_id = $1`, [id])).rows[0].n;
    if (n) throw new HttpError(409, `This fee structure has ${n} invoice${n === 1 ? '' : 's'}. Void those invoices first, or edit the structure instead.`);
    const r = await tx.query(`delete from fee_structures where id = $1 returning id`, [id]);
    if (!r.rows.length) throw new HttpError(404, 'Fee structure not found');
    await audit(tx, auth, 'fee_structure.deleted', 'fee_structure', id);
  });
  return c.json({ ok: true });
});

/** Invoices every active learner in the structure's level (or the whole school). Idempotent. */
export async function invoiceStructure(tx: Tx, institutionId: string, structureId: string, opts: { userId: string | null; issuedOn?: string; dueDate?: string | null }) {
  const st = (await tx.query<any>(`select id, name, level_id, due_date from fee_structures where id = $1`, [structureId])).rows[0];
  if (!st) throw new HttpError(404, 'Fee structure not found');
  const items = (await tx.query<{ name: string; amount: number }>(`select name, amount::float8 as amount from fee_structure_items where fee_structure_id = $1 order by sort_order, name`, [structureId])).rows;
  const total = round2(items.reduce((a, b) => a + b.amount, 0));
  const pending = (
    await tx.query<{ id: string }>(
      `select s.id from students s join classes c on c.id = s.class_id
       where s.status = 'active' and ($1::uuid is null or c.level_id = $1)
         and not exists (select 1 from invoices i where i.student_id = s.id and i.fee_structure_id = $2)
       order by c.name, s.admission_no`,
      [st.level_id, structureId],
    )
  ).rows;
  const already = (await tx.query<{ n: number }>(`select count(*)::int as n from invoices where fee_structure_id = $1`, [structureId])).rows[0].n;
  if (!pending.length) return { created: 0, skipped: already, total };
  const issuedOn = opts.issuedOn ?? localDate();
  const year = Number(issuedOn.slice(0, 4));
  const first = await reserveNumbers(tx, institutionId, 'invoice', year, pending.length);
  const due = opts.dueDate ?? st.due_date ?? addDays(issuedOn, 30);
  const inv = await insertRows<{ id: string }>(
    tx,
    'invoices',
    ['institution_id', 'student_id', 'fee_structure_id', 'invoice_no', 'description', 'amount', 'issued_on', 'due_date', 'created_by'],
    pending.map((s, i) => [institutionId, s.id, structureId, formatDocNo('INV', year, first + i), st.name, total, issuedOn, due, opts.userId]),
    'id',
  );
  await insertRows(tx, 'invoice_lines', ['institution_id', 'invoice_id', 'name', 'amount', 'sort_order'], inv.flatMap((r) => items.map((it, k) => [institutionId, r.id, it.name, it.amount, k])));
  return { created: pending.length, skipped: already, total };
}

financeRoutes.post('/finance/structures/:id/invoice', async (c) => {
  const auth = staff(c, 'finance.manage');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ dueDate: zOptDate }).default({}));
  const r = await tenant(auth, async (tx) => {
    const res = await invoiceStructure(tx, auth.institutionId, id, { userId: auth.user.id, dueDate: input.dueDate ?? null });
    if (res.created) await audit(tx, auth, 'invoices.generated', 'fee_structure', id, res);
    return res;
  });
  return c.json(r, r.created ? 201 : 200);
});

// ───────────────────────── Invoices
financeRoutes.get('/finance/invoices', async (c) => {
  const auth = staff(c, ...VIEW);
  const q = query(c, z.object({ q: z.string().trim().max(60).optional(), classId: zUuid.optional(), structureId: zUuid.optional(), status: z.enum(['open', 'void']).optional(), studentId: zUuid.optional() }));
  const rows = await tenant(auth, async (tx) => {
    const params: unknown[] = [];
    const where: string[] = [];
    const add = (sql: string, v: unknown) => (params.push(v), where.push(sql.replaceAll('$?', `$${params.length}`)));
    if (q.classId) add('s.class_id = $?', q.classId);
    if (q.structureId) add('i.fee_structure_id = $?', q.structureId);
    if (q.status) add('i.status = $?', q.status);
    if (q.studentId) add('i.student_id = $?', q.studentId);
    if (q.q) add(`(lower(${learnerName}) like $? or lower(s.admission_no) like $? or lower(i.invoice_no) like $?)`, `%${q.q.toLowerCase()}%`);
    return (
      await tx.query(
        `with ${BAL_CTE}
         select i.id, i.invoice_no as "invoiceNo", i.description, i.amount::float8 as amount, i.issued_on as "issuedOn", i.due_date as "dueDate", i.status,
           s.id as "studentId", ${learnerName} as "studentName", s.admission_no as "admissionNo", c.name as "className", b.balance as "learnerBalance"
         from invoices i join students s on s.id = i.student_id left join classes c on c.id = s.class_id join bal b on b.student_id = s.id
         where ${where.length ? where.join(' and ') : 'true'}
         order by i.issued_on desc, i.invoice_no desc limit 500`,
        params,
      )
    ).rows;
  });
  return c.json(rows);
});

const oneOffSchema = z.object({
  studentId: zUuid,
  description: z.string().trim().min(2, 'Describe what this invoice is for').max(120),
  amount: zMoney.optional(),
  lines: z.array(z.object({ name: z.string().trim().min(1).max(60), amount: z.coerce.number().min(0).max(10_000_000) })).max(30).optional(),
  dueDate: zOptDate,
});

financeRoutes.post('/finance/invoices', async (c) => {
  const auth = staff(c, 'finance.manage');
  const input = await body(c, oneOffSchema);
  const lines = input.lines?.length ? input.lines : input.amount ? [{ name: input.description, amount: input.amount }] : null;
  if (!lines) throw new HttpError(422, 'Enter an amount', { amount: ['Required'] });
  const total = round2(lines.reduce((a, b) => a + b.amount, 0));
  if (!(total > 0)) throw new HttpError(422, 'The invoice total must be above zero', { amount: ['Must be above zero'] });
  const r = await tenant(auth, async (tx) => {
    if (!(await tx.query(`select 1 from students where id = $1`, [input.studentId])).rows.length) throw new HttpError(422, 'Choose a learner', { studentId: ['Not found'] });
    const issuedOn = localDate();
    const year = Number(issuedOn.slice(0, 4));
    const invoiceNo = formatDocNo('INV', year, await reserveNumbers(tx, auth.institutionId, 'invoice', year));
    const id = (
      await tx.query<{ id: string }>(
        `insert into invoices (institution_id, student_id, invoice_no, description, amount, issued_on, due_date, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
        [auth.institutionId, input.studentId, invoiceNo, input.description, total, issuedOn, input.dueDate ?? addDays(issuedOn, 14), auth.user.id],
      )
    ).rows[0].id;
    await insertRows(tx, 'invoice_lines', ['institution_id', 'invoice_id', 'name', 'amount', 'sort_order'], lines.map((l, i) => [auth.institutionId, id, l.name, l.amount, i]));
    await audit(tx, auth, 'invoice.created', 'invoice', id, { invoiceNo, total, studentId: input.studentId });
    return { id, invoiceNo, amount: total };
  });
  return c.json(r, 201);
});

financeRoutes.get('/finance/invoices/:id', async (c) => {
  const auth = staff(c, ...VIEW);
  const id = zUuid.parse(c.req.param('id'));
  const r = await tenant(auth, async (tx) => {
    const inv = (
      await tx.query<any>(
        `select i.id, i.invoice_no as "invoiceNo", i.description, i.amount::float8 as amount, i.issued_on as "issuedOn", i.due_date as "dueDate", i.status,
           s.id as "studentId", ${learnerName} as "studentName", s.admission_no as "admissionNo", c.name as "className"
         from invoices i join students s on s.id = i.student_id left join classes c on c.id = s.class_id where i.id = $1`,
        [id],
      )
    ).rows[0];
    if (!inv) throw new HttpError(404, 'Invoice not found');
    inv.lines = (await tx.query(`select name, amount::float8 as amount from invoice_lines where invoice_id = $1 order by sort_order`, [id])).rows;
    inv.school = (await schoolName(tx, auth.institutionId)).name;
    return inv;
  });
  return c.json(r);
});

financeRoutes.post('/finance/invoices/:id/void', async (c) => {
  const auth = staff(c, 'finance.manage');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ reason: z.string().trim().min(3, 'Give a short reason').max(200) }));
  await tenant(auth, async (tx) => {
    const r = await tx.query(`update invoices set status = 'void' where id = $1 and status = 'open' returning id`, [id]);
    if (!r.rows.length) throw new HttpError(404, 'Open invoice not found');
    await audit(tx, auth, 'invoice.voided', 'invoice', id, { reason: input.reason });
  });
  return c.json({ ok: true });
});

// ───────────────────────── Learners & statements
financeRoutes.get('/finance/learners', async (c) => {
  const auth = staff(c, ...VIEW);
  const q = query(
    c,
    z.object({
      q: z.string().trim().max(60).optional(),
      classId: zUuid.optional(),
      filter: z.enum(['all', 'owing', 'cleared', 'credit', 'unbilled']).default('all'),
      minBalance: z.coerce.number().min(0).optional(),
      sort: z.enum(['balance', 'name']).default('name'),
    }),
  );
  const rows = await tenant(auth, async (tx) => {
    const params: unknown[] = [];
    const where: string[] = [`s.status = 'active'`];
    const add = (sql: string, v: unknown) => (params.push(v), where.push(sql.replaceAll('$?', `$${params.length}`)));
    if (q.classId) add('s.class_id = $?', q.classId);
    if (q.q) add(`(lower(${learnerName}) like $? or lower(s.admission_no) like $?)`, `%${q.q.toLowerCase()}%`);
    if (q.minBalance !== undefined) add('b.balance >= $?', q.minBalance);
    if (q.filter === 'owing') where.push('b.balance > 0');
    if (q.filter === 'cleared') where.push('b.billed > 0 and b.balance <= 0');
    if (q.filter === 'credit') where.push('b.balance < 0');
    if (q.filter === 'unbilled') where.push('b.billed = 0');
    return (
      await tx.query(
        `with ${BAL_CTE}
         select s.id, s.admission_no as "admissionNo", ${learnerName} as name, c.id as "classId", c.name as "className",
           b.billed, b.paid, b.balance, g.full_name as "guardianName", g.phone as "guardianPhone",
           (select max(paid_at) from payments p where p.student_id = s.id and p.status = 'confirmed') as "lastPaymentAt"
         from students s join bal b on b.student_id = s.id left join classes c on c.id = s.class_id
         left join lateral (select g.full_name, g.phone from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = s.id order by sg.is_primary desc limit 1) g on true
         where ${where.join(' and ')}
         order by ${q.sort === 'balance' ? 'b.balance desc, s.first_name' : 'c.name nulls last, s.first_name, s.last_name'} limit 1000`,
        params,
      )
    ).rows;
  });
  return c.json(rows);
});

async function learnerAccount(tx: Tx, studentId: string, opts: { staff: boolean }) {
  const s = (
    await tx.query<any>(
      `select s.id, s.admission_no as "admissionNo", s.first_name as "firstName", s.last_name as "lastName", ${learnerName} as name, s.status,
         c.id as "classId", c.name as "className"
       from students s left join classes c on c.id = s.class_id where s.id = $1`,
      [studentId],
    )
  ).rows[0];
  if (!s) throw new HttpError(404, 'Learner not found');
  const g = await primaryGuardian(tx, studentId);
  const bal = await studentBalance(tx, studentId);
  const rows = await statement(tx, studentId);
  const invoices = (
    await tx.query(
      `select id, invoice_no as "invoiceNo", description, amount::float8 as amount, issued_on as "issuedOn", due_date as "dueDate", status
       from invoices where student_id = $1 order by issued_on desc, invoice_no desc`,
      [studentId],
    )
  ).rows;
  const payments = (
    await tx.query(
      `select p.id, p.method, p.channel, p.status, p.amount::float8 as amount, p.reference, p.receipt_no as "receiptNo", p.phone, p.failure_reason as "failureReason",
         p.paid_at as "paidAt", p.created_at as "createdAt", u.full_name as "recordedBy",
         (select json_build_object('id', r.id, 'status', r.status, 'reasonCode', r.reason_code, 'reversalNo', r.reversal_no) from payment_reversals r
           where r.payment_id = p.id and r.status <> 'rejected' limit 1) as reversal
       from payments p left join users u on u.id = p.recorded_by
       where p.student_id = $1 ${opts.staff ? '' : `and (p.status in ('confirmed','reversed') or p.created_at > now() - interval '2 days')`}
       order by coalesce(p.paid_at, p.created_at) desc limit 100`,
      [studentId],
    )
  ).rows;
  const refunds = opts.staff
    ? (
        await tx.query(
          `select f.id, f.refund_no as "refundNo", f.amount::float8 as amount, f.method, f.reference, f.paid_to as "paidTo", f.reason, f.refunded_at as "refundedAt", u.full_name as "recordedBy"
           from finance_refunds f left join users u on u.id = f.recorded_by where f.student_id = $1 order by f.refunded_at desc`,
          [studentId],
        )
      ).rows
    : [];
  return {
    learner: s,
    guardian: g ? { name: g.name, phone: g.phone, mpesaPhone: normalizeMpesaPhone(g.phone), smsOk: g.smsOk } : null,
    ...bal,
    statement: rows,
    invoices,
    payments,
    refunds,
  };
}

financeRoutes.get('/finance/learners/:id', async (c) => {
  const auth = staff(c, ...VIEW);
  const id = zUuid.parse(c.req.param('id'));
  const r = await tenant(auth, async (tx) => ({ ...(await learnerAccount(tx, id, { staff: true })), school: (await schoolName(tx, auth.institutionId)).name, mpesa: await schoolMpesaMode(tx, auth.institutionId), paybill: await schoolPaybill(tx, auth.institutionId) }));
  return c.json(r);
});

// ───────────────────────── Payments
financeRoutes.get('/finance/payments', async (c) => {
  const auth = staff(c, ...VIEW);
  const q = query(
    c,
    z.object({
      q: z.string().trim().max(60).optional(),
      method: z.enum(['mpesa', 'bank', 'cash', 'cheque']).optional(),
      status: z.enum(['pending', 'confirmed', 'failed', 'unmatched', 'reversed', 'not_ours']).optional(),
      classId: zUuid.optional(),
      from: zDate.optional(),
      to: zDate.optional(),
    }),
  );
  const rows = await tenant(auth, async (tx) => {
    const params: unknown[] = [];
    const where: string[] = [];
    const add = (sql: string, v: unknown) => (params.push(v), where.push(sql.replaceAll('$?', `$${params.length}`)));
    // The time zone is bound only when a date filter uses it: an unused parameter makes Postgres refuse the query.
    let zone = '';
    const tz = () => (zone ||= `$${params.push(tzName())}`);
    if (q.method) add('p.method = $?', q.method);
    if (q.status) add('p.status = $?', q.status);
    if (q.classId) add('s.class_id = $?', q.classId);
    if (q.from) add(`(coalesce(p.paid_at, p.created_at) at time zone ${tz()})::date >= $?`, q.from);
    if (q.to) add(`(coalesce(p.paid_at, p.created_at) at time zone ${tz()})::date <= $?`, q.to);
    if (q.q) add(`(lower(coalesce(${learnerName}, '')) like $? or lower(coalesce(s.admission_no, '')) like $? or lower(coalesce(p.reference, '')) like $? or lower(coalesce(p.receipt_no, '')) like $? or lower(coalesce(p.payer_name, '')) like $?)`, `%${q.q.toLowerCase()}%`);
    return (
      await tx.query(
        `select p.id, p.method, p.channel, p.status, p.amount::float8 as amount, p.reference, p.receipt_no as "receiptNo", p.phone, p.payer_name as "payerName",
           p.failure_reason as "failureReason", p.paid_at as "paidAt", p.created_at as "createdAt",
           s.id as "studentId", ${learnerName} as "studentName", s.admission_no as "admissionNo", c.name as "className", u.full_name as "recordedBy"
         from payments p left join students s on s.id = p.student_id left join classes c on c.id = s.class_id left join users u on u.id = p.recorded_by
         where ${where.length ? where.join(' and ') : 'true'}
         order by coalesce(p.paid_at, p.created_at) desc limit 400`,
        params,
      )
    ).rows;
  });
  return c.json(rows);
});

const paymentSchema = z
  .object({
    studentId: zUuid,
    amount: zMoney,
    method: z.enum(['cash', 'bank', 'cheque', 'mpesa']),
    reference: zOptText(40),
    paidOn: zOptDate,
    payerName: zOptText(120),
    note: zOptText(300),
  })
  .superRefine((v, ctx) => {
    if (v.method !== 'cash' && !v.reference) {
      const what = { bank: 'bank slip or transaction reference', cheque: 'cheque number', mpesa: 'M-Pesa transaction code', cash: '' }[v.method];
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['reference'], message: `Enter the ${what}` });
    }
    if (v.method === 'mpesa' && v.reference && !/^[A-Z0-9]{8,12}$/i.test(v.reference)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['reference'], message: 'M-Pesa codes look like TLK4H2J9QX (10 letters and numbers)' });
  });

export async function duplicateMessage(tx: Tx, reference: string) {
  const d = (
    await tx.query<any>(
      `select p.receipt_no, p.status, ${learnerName} as name from payments p left join students s on s.id = p.student_id where upper(p.reference) = upper($1) and p.status <> 'reversed' limit 1`,
      [reference],
    )
  ).rows[0];
  if (!d) return null;
  return `Reference ${reference.toUpperCase()} is already recorded${d.receipt_no ? ` as receipt ${d.receipt_no}` : ''}${d.name ? ` for ${d.name}` : d.status === 'unmatched' ? ' in the unmatched Paybill queue' : ''}. Nothing was saved twice.`;
}

/**
 * Records a confirmed manual payment (cash, bank, cheque, M-Pesa code): receipt number, guardian
 * SMS and audit entry. Shared by the Record payment form and the bank-statement import.
 */
export async function recordManualPayment(
  tx: Tx,
  auth: TenantAuth,
  input: { studentId: string; amount: number; method: string; reference: string | null; paidOn?: string | null; payerName?: string | null; note?: string | null },
  auditExtra: Record<string, unknown> = {},
) {
  const { reference } = input;
  if (!(await tx.query(`select 1 from students where id = $1`, [input.studentId])).rows.length) throw new HttpError(422, 'Choose a learner', { studentId: ['Not found'] });
  if (reference) {
    const msg = await duplicateMessage(tx, reference);
    if (msg) throw new HttpError(409, msg, { reference: ['Already recorded'] });
  }
  const at = paidAtFor(input.paidOn);
  const params: unknown[] = [auth.institutionId, input.studentId, input.method, input.amount, reference, input.payerName ?? null, input.note ?? null, auth.user.id];
  let paidSql = at.sql;
  if (at.param) {
    params.push(at.param);
    paidSql = at.sql.replace('$P', `$${params.length}`);
  }
  const id = (
    await tx.query<{ id: string }>(
      `insert into payments (institution_id, student_id, method, channel, status, amount, reference, payer_name, note, recorded_by, paid_at)
       values ($1,$2,$3,'manual','pending',$4,$5,$6,$7,$8, ${paidSql}) returning id`,
      params,
    )
  ).rows[0].id;
  const { receiptNo } = await confirmPayment(tx, auth.institutionId, id, { createdBy: auth.user.id });
  await audit(tx, auth, 'payment.recorded', 'payment', id, { amount: input.amount, method: input.method, reference, receiptNo, ...auditExtra });
  return { id, receiptNo };
}

financeRoutes.post('/finance/payments', async (c) => {
  const auth = staff(c, 'finance.collect');
  const input = await body(c, paymentSchema);
  if (input.paidOn && input.paidOn > localDate()) throw new HttpError(422, 'The payment date cannot be in the future', { paidOn: ['In the future'] });
  const reference = input.reference ? (input.method === 'mpesa' ? input.reference.toUpperCase() : input.reference) : null;
  try {
    const r = await tenant(auth, async (tx) => {
      const { id, receiptNo } = await recordManualPayment(tx, auth, { ...input, reference });
      const bal = await studentBalance(tx, input.studentId);
      return { id, receiptNo, balance: bal.balance };
    });
    return c.json(r, 201);
  } catch (e) {
    if (reference && ((e instanceof HttpError && e.status === 409) || isUniqueViolation(e))) await logDuplicateAttempt(auth, reference, 'manual').catch(() => {}); // shown as a flag on the original
    if (isUniqueViolation(e)) throw new HttpError(409, `Reference ${reference} is already recorded. Nothing was saved twice.`, { reference: ['Already recorded'] });
    throw e;
  }
});

// ───────────────────────── Bank statement import
const zBankAmount = z.preprocess((v) => (typeof v === 'string' ? Number(v.replace(/[^0-9.\-]/g, '') || 'NaN') : v), z.number().finite().catch(0));
const bankImportSchema = z.object({
  dryRun: z.boolean().default(true),
  rows: z
    .array(
      z.object({
        date: z.string().trim().max(40).optional().nullable(),
        amount: zBankAmount,
        reference: z.string().trim().max(60).optional().nullable(),
        description: z.string().trim().max(300).optional().nullable(),
        payerName: z.string().trim().max(120).optional().nullable(),
        studentId: zUuid.optional().nullable(),
      }),
    )
    .min(1, 'The statement has no rows')
    .max(1000, 'Import at most 1,000 rows at a time'),
});

/**
 * Check (dryRun, the default) or post a bank statement. Matched rows are posted as bank payments
 * through the same path as Record payment; unmatched rows come back for the bursar to assign a
 * learner (send `studentId` on the row). A reference is never posted twice.
 */
financeRoutes.post('/finance/bank-import', async (c) => {
  const auth = staff(c, 'finance.collect');
  const input = await body(c, bankImportSchema);
  try {
    const r = await tenant(auth, async (tx) => {
      const dir = await loadDirectory(tx);
      const refs = input.rows.map((x) => x.reference?.trim().toUpperCase()).filter((x): x is string => !!x);
      const recorded = new Set(
        refs.length
          ? (await tx.query<{ r: string }>(`select upper(reference) as r from payments where upper(reference) = any($1::text[]) and status <> 'reversed'`, [refs])).rows.map((x) => x.r)
          : [],
      );
      // Credits that prove an already-confirmed deposit slip are not posted again.
      const rows = linkSlips(matchRows(input.rows, dir, recorded, localDate()), await slipCandidates(tx));
      const posted = new Map<number, { id: string; receiptNo: string | null }>();
      if (!input.dryRun) {
        let total = 0;
        for (const r of rows) {
          if (r.status !== 'matched' || !r.learner) continue;
          const narration = [r.payerName, r.description].filter(Boolean).join(' · ');
          const p = await recordManualPayment(
            tx,
            auth,
            { studentId: r.learner.id, amount: round2(r.amount), method: 'bank', reference: r.reference, paidOn: r.date, payerName: r.payerName, note: `Bank statement${narration ? `: ${narration}` : ''}`.slice(0, 300) },
            { source: 'bank_import', matchedBy: r.matchedBy },
          );
          posted.set(r.row, p);
          total += r.amount;
        }
        if (posted.size) await audit(tx, auth, 'payment.bank_import', 'institution', auth.institutionId, { rows: rows.length, posted: posted.size, total: round2(total) });
        await recordStatement(tx, auth, rows);
      }
      const count = (s: string) => rows.filter((r) => r.status === s).length;
      return {
        dryRun: input.dryRun,
        rows: rows.map((r) => ({ ...r, posted: posted.has(r.row), paymentId: posted.get(r.row)?.id ?? null, receiptNo: posted.get(r.row)?.receiptNo ?? null })),
        summary: {
          matched: count('matched'),
          unmatched: count('unmatched'),
          duplicate: count('duplicate'),
          ignored: count('ignored'),
          matchedTotal: round2(rows.filter((r) => r.status === 'matched').reduce((a, r) => a + r.amount, 0)),
          posted: posted.size,
        },
      };
    });
    return c.json(r, input.dryRun ? 200 : 201);
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'Someone recorded one of these references a moment ago. Check the statement again.');
    throw e;
  }
});

/** Receipt / status view. Finance staff see any payment; guardians only their children's. */
financeRoutes.get('/finance/payments/:id', async (c) => {
  const auth = requirePerm(c, 'finance.view', 'finance.collect', 'finance.manage', 'children.view');
  requireModule(auth, 'finance');
  const id = zUuid.parse(c.req.param('id'));
  await settleDueSimulation(id); // serverless-safe completion of simulated M-Pesa requests
  const r = await tenant(auth, async (tx) => {
    const p = (
      await tx.query<any>(
        `select p.id, p.method, p.channel, p.status, p.amount::float8 as amount, p.reference, p.receipt_no as "receiptNo", p.phone, p.payer_name as "payerName",
           p.account_ref as "accountRef", p.failure_reason as "failureReason", p.paid_at as "paidAt", p.created_at as "createdAt", p.note,
           s.id as "studentId", ${learnerName} as "studentName", s.admission_no as "admissionNo", c.name as "className", u.full_name as "recordedBy"
         from payments p left join students s on s.id = p.student_id left join classes c on c.id = s.class_id left join users u on u.id = p.recorded_by
         where p.id = $1`,
        [id],
      )
    ).rows[0];
    if (!p) throw new HttpError(404, 'Payment not found');
    if (!isFinanceStaff(auth) && !(p.studentId && (await isGuardianOf(tx, auth, p.studentId)))) throw new HttpError(404, 'Payment not found');
    const school = await schoolName(tx, auth.institutionId);
    const balance = p.studentId ? (await studentBalance(tx, p.studentId)).balance : null;
    const reversal = (await tx.query<any>(`${REVERSAL_SELECT} where r.payment_id = $1 and r.status <> 'rejected' limit 1`, [id])).rows[0] ?? null;
    const staffView = isFinanceStaff(auth);
    return {
      ...p,
      methodLabel: METHOD_LABEL[p.method],
      school: school.name,
      balance,
      // Guardians see that a payment was reversed and why in plain words, never who asked.
      reversal: reversal ? (staffView ? reversal : { status: reversal.status, reasonLabel: reversal.reasonLabel, reversalNo: reversal.reversalNo, decidedAt: reversal.decidedAt }) : null,
      canReverse: can(auth, 'finance.manage') && p.status === 'confirmed' && !reversal,
    };
  });
  return c.json(r);
});

// ───────────────────────── M-Pesa STK Push
const stkSchema = z.object({
  amount: z.coerce.number({ invalid_type_error: 'Enter an amount' }).int('M-Pesa amounts are whole shillings').min(1, 'Enter at least KES 1').max(250_000, 'M-Pesa allows up to KES 250,000 per request'),
  phone: z.string().trim().min(9, 'Enter the M-Pesa phone number').max(16),
});

async function startStk(auth: TenantAuth, studentId: string, input: z.infer<typeof stkSchema>) {
  const phone = normalizeMpesaPhone(input.phone);
  if (!phone) throw new HttpError(422, 'Enter a Safaricom number, e.g. 0712 345 678', { phone: ['Enter a valid M-Pesa number'] });
  const pay = await tenant(auth, async (tx) => {
    const s = (await tx.query<{ admission_no: string; status: string }>(`select admission_no, status from students where id = $1`, [studentId])).rows[0];
    if (!s) throw new HttpError(404, 'Learner not found');
    const id = (
      await tx.query<{ id: string }>(
        `insert into payments (institution_id, student_id, method, channel, status, amount, phone, account_ref, recorded_by) values ($1,$2,'mpesa','stk','pending',$3,$4,$5,$6) returning id`,
        [auth.institutionId, studentId, input.amount, phone, s.admission_no, auth.user.id],
      )
    ).rows[0].id;
    await audit(tx, auth, 'payment.stk_requested', 'payment', id, { amount: input.amount, phone: phone.replace(/\d{3}(\d{3})$/, '***$1') });
    return { id, accountRef: s.admission_no };
  });
  const res = await sendSchoolStk(auth.institutionId, { paymentId: pay.id, phone, amount: input.amount, accountRef: pay.accountRef, description: 'School fees' });
  return { id: pay.id, status: 'pending', phone, checkoutRequestId: res.checkoutRequestId, mode: res.mode, message: `Check the phone ${phone.replace(/^254/, '0')} and enter the M-Pesa PIN to pay.` };
}

financeRoutes.post('/finance/mpesa/stk', async (c) => {
  const auth = staff(c, 'finance.collect');
  const input = await body(c, stkSchema.extend({ studentId: zUuid }));
  return c.json(await startStk(auth, input.studentId, input), 201);
});

/** Public: Daraja STK callback. The token in the path must match MPESA_CALLBACK_SECRET. */
financeRoutes.post('/finance/mpesa/callback/:token', async (c) => {
  let payload: unknown;
  try {
    payload = await c.req.json();
  } catch {
    throw new HttpError(400, 'Invalid JSON');
  }
  return c.json(await handleStkCallback(c.req.param('token'), payload));
});

/** Public: Paybill (C2B) confirmation for one institution. Unmatched account numbers go to reconciliation. */
financeRoutes.post('/finance/paybill/:token/:institutionId', async (c) => {
  const institutionId = zUuid.parse(c.req.param('institutionId'));
  let payload: unknown;
  try {
    payload = await c.req.json();
  } catch {
    throw new HttpError(400, 'Invalid JSON');
  }
  return c.json(await handleC2bConfirmation(c.req.param('token'), institutionId, payload));
});

// ───────────────────────── Reconciliation (unmatched Paybill payments)
financeRoutes.get('/finance/unmatched', async (c) => {
  const auth = staff(c, ...VIEW);
  const rows = await tenant(auth, async (tx) => {
    const list = (
      await tx.query<any>(
        `select id, amount::float8 as amount, reference, phone, payer_name as "payerName", account_ref as "accountRef", paid_at as "paidAt"
         from payments where status = 'unmatched' order by paid_at desc`,
      )
    ).rows;
    for (const p of list) {
      const words = String(p.accountRef ?? '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w: string) => w.length >= 3);
      const phone = p.phone ? `+${String(p.phone).replace(/^\+/, '')}` : null;
      p.suggestions = (
        await tx.query(
          `select distinct s.id, ${learnerName} as name, s.admission_no as "admissionNo", c.name as "className",
             case when g.phone = $1 then 'Payer phone matches the guardian' else 'Account name looks similar' end as reason
           from students s left join classes c on c.id = s.class_id
           left join student_guardians sg on sg.student_id = s.id left join guardians g on g.id = sg.guardian_id
           where s.status = 'active' and (g.phone = $1 or lower(s.first_name) = any($2) or lower(s.last_name) = any($2) or s.admission_no = any($2))
           order by reason desc limit 4`,
          [phone, words],
        )
      ).rows;
    }
    return list;
  });
  return c.json(rows);
});

/** Gives money that has no learner yet to a learner, and confirms it: once, because of the row lock. */
export async function assignUnmatched(tx: Tx, auth: TenantAuth, paymentId: string, studentId: string, opts: { sms?: boolean; audit?: Record<string, unknown> } = {}) {
  const p = (await tx.query<{ status: string }>(`select status from payments where id = $1 for update`, [paymentId])).rows[0];
  if (!p) throw new HttpError(404, 'Payment not found');
  if (p.status !== 'unmatched') throw new HttpError(409, 'This payment has already been assigned');
  if (!(await tx.query(`select 1 from students where id = $1`, [studentId])).rows.length) throw new HttpError(422, 'Choose a learner', { studentId: ['Not found'] });
  await tx.query(`update payments set student_id = $2, status = 'pending', matched_by = $3, matched_at = now() where id = $1`, [paymentId, studentId, auth.user.id]);
  const { receiptNo } = await confirmPayment(tx, auth.institutionId, paymentId, { createdBy: auth.user.id, sms: opts.sms });
  await audit(tx, auth, 'payment.matched', 'payment', paymentId, { studentId, receiptNo, ...opts.audit });
  return receiptNo;
}

financeRoutes.post('/finance/unmatched/:id/assign', async (c) => {
  const auth = staff(c, 'finance.collect');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ studentId: zUuid }));
  const r = await tenant(auth, async (tx) => {
    const receiptNo = await assignUnmatched(tx, auth, id, input.studentId);
    return { id, receiptNo, balance: (await studentBalance(tx, input.studentId)).balance };
  });
  return c.json(r);
});

// ───────────────────────── Reversals & refunds
// A confirmed payment is never deleted. Reversing it records a reversal entry (REV-…) and marks the
// payment 'reversed', so the statement shows both and every balance, summary and arrears list
// (which count only confirmed payments) updates. A school may require a second approver.
export const REVERSAL_REASONS = {
  bounced_cheque: 'Bounced cheque',
  wrong_learner: 'Paid to the wrong learner',
  duplicate: 'Duplicate payment',
  data_entry: 'Recording error',
  other: 'Other',
} as const;
type ReasonCode = keyof typeof REVERSAL_REASONS;
const REASON_LABEL_SQL = `case r.reason_code ${Object.entries(REVERSAL_REASONS).map(([k, v]) => `when '${k}' then '${v}'`).join(' ')} end`;
const REVERSAL_SELECT = `select r.id, r.payment_id as "paymentId", r.reversal_no as "reversalNo", r.reason_code as "reasonCode", ${REASON_LABEL_SQL} as "reasonLabel",
    r.reason, r.status, r.requested_at as "requestedAt", r.decided_at as "decidedAt", r.decision_note as "decisionNote",
    r.requested_by as "requestedById", rq.full_name as "requestedBy", dc.full_name as "decidedBy",
    r.reassign_to_student_id as "reassignToStudentId", (select rs.first_name || ' ' || rs.last_name from students rs where rs.id = r.reassign_to_student_id) as "reassignToName",
    r.new_payment_id as "newPaymentId", (select np.receipt_no from payments np where np.id = r.new_payment_id) as "newReceiptNo"
  from payment_reversals r left join users rq on rq.id = r.requested_by left join users dc on dc.id = r.decided_by`;

async function financeSettings(tx: Tx) {
  const r = (await tx.query<{ reversal_needs_approval: boolean }>(`select reversal_needs_approval from finance_settings limit 1`)).rows[0];
  return { reversalNeedsApproval: !!r?.reversal_needs_approval };
}

financeRoutes.get('/finance/settings', async (c) => {
  const auth = staff(c, ...VIEW);
  return c.json(await tenant(auth, async (tx) => ({ ...(await financeSettings(tx)), canManage: can(auth, 'finance.manage') })));
});

financeRoutes.put('/finance/settings', async (c) => {
  const auth = staff(c, 'finance.manage');
  const input = await body(c, z.object({ reversalNeedsApproval: z.boolean() }));
  return c.json(
    await tenant(auth, async (tx) => {
      await tx.query(
        `insert into finance_settings (institution_id, reversal_needs_approval, updated_by) values ($1,$2,$3)
         on conflict (institution_id) do update set reversal_needs_approval = excluded.reversal_needs_approval, updated_by = excluded.updated_by, updated_at = now()`,
        [auth.institutionId, input.reversalNeedsApproval, auth.user.id],
      );
      await audit(tx, auth, 'finance.settings_updated', 'finance_settings', null, input);
      return financeSettings(tx);
    }),
  );
});

/** Applies a pending reversal: marks the payment reversed and, for a wrong learner, re-records it for the right one. */
async function applyReversal(tx: Tx, auth: TenantAuth, reversalId: string, decidedBy: string, note: string | null) {
  const r = (await tx.query<any>(`select id, payment_id, reason_code, reason, reassign_to_student_id from payment_reversals where id = $1 and status = 'pending' for update`, [reversalId])).rows[0];
  if (!r) throw new HttpError(409, 'This reversal has already been decided');
  const p = (await tx.query<any>(`select id, status, student_id, method, amount::float8 as amount, reference, receipt_no, phone, payer_name, paid_at from payments where id = $1 for update`, [r.payment_id])).rows[0];
  if (!p || p.status !== 'confirmed') throw new HttpError(409, 'Only a confirmed payment can be reversed');
  const reversalNo = await nextDocNo(tx, auth.institutionId, 'reversal');
  await tx.query(`update payments set status = 'reversed' where id = $1`, [p.id]);
  await tx.query(`update payment_reversals set status = 'approved', reversal_no = $2, decided_by = $3, decided_at = now(), decision_note = $4 where id = $1`, [r.id, reversalNo, decidedBy, note]);
  let newPayment: { id: string; receiptNo: string | null } | null = null;
  if (r.reassign_to_student_id) {
    const id = (
      await tx.query<{ id: string }>(
        `insert into payments (institution_id, student_id, method, channel, status, amount, reference, phone, payer_name, note, recorded_by, paid_at)
         values ($1,$2,$3,'manual','pending',$4,$5,$6,$7,$8,$9,$10) returning id`,
        [auth.institutionId, r.reassign_to_student_id, p.method, p.amount, p.reference, p.phone, p.payer_name, `Reassigned from ${p.receipt_no ?? 'an earlier payment'} (${reversalNo})`, decidedBy, p.paid_at],
      )
    ).rows[0].id;
    const { receiptNo } = await confirmPayment(tx, auth.institutionId, id, { createdBy: decidedBy });
    await tx.query(`update payment_reversals set new_payment_id = $2 where id = $1`, [r.id, id]);
    newPayment = { id, receiptNo };
  }
  await audit(tx, auth, 'payment.reversed', 'payment', p.id, {
    reversalId: r.id, reversalNo, reasonCode: r.reason_code, reason: r.reason, amount: p.amount, receiptNo: p.receipt_no,
    reassignedTo: r.reassign_to_student_id, newPaymentId: newPayment?.id ?? null, approvedBy: decidedBy,
  });
  return { reversalNo, newPayment, studentId: p.student_id as string };
}

const reverseSchema = z
  .object({
    reasonCode: z.enum(Object.keys(REVERSAL_REASONS) as [ReasonCode, ...ReasonCode[]]),
    reason: z.string().trim().min(3, 'Say briefly why this payment is reversed').max(500),
    reassignToStudentId: zUuid.optional().nullable(),
  })
  .superRefine((v, ctx) => {
    if (v.reasonCode === 'wrong_learner' && !v.reassignToStudentId) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['reassignToStudentId'], message: 'Choose the learner the money belongs to' });
  });

financeRoutes.post('/finance/payments/:id/reverse', async (c) => {
  const auth = staff(c, 'finance.manage');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, reverseSchema);
  const r = await tenant(auth, async (tx) => {
    const p = (await tx.query<{ status: string; student_id: string | null }>(`select status, student_id from payments where id = $1 for update`, [id])).rows[0];
    if (!p) throw new HttpError(404, 'Payment not found');
    if (p.status === 'reversed') throw new HttpError(409, 'This payment is already reversed');
    if (p.status !== 'confirmed') throw new HttpError(409, 'Only a confirmed payment can be reversed');
    if ((await tx.query(`select 1 from payment_reversals where payment_id = $1 and status = 'pending'`, [id])).rows.length) throw new HttpError(409, 'A reversal for this payment is already waiting for approval');
    if (input.reassignToStudentId) {
      if (input.reassignToStudentId === p.student_id) throw new HttpError(422, 'Choose a different learner', { reassignToStudentId: ['This is the same learner'] });
      if (!(await tx.query(`select 1 from students where id = $1`, [input.reassignToStudentId])).rows.length) throw new HttpError(422, 'Choose a learner', { reassignToStudentId: ['Not found'] });
    }
    const settings = await financeSettings(tx);
    const reversalId = (
      await tx.query<{ id: string }>(
        `insert into payment_reversals (institution_id, payment_id, reason_code, reason, reassign_to_student_id, requested_by) values ($1,$2,$3,$4,$5,$6) returning id`,
        [auth.institutionId, id, input.reasonCode, input.reason, input.reassignToStudentId ?? null, auth.user.id],
      )
    ).rows[0].id;
    if (settings.reversalNeedsApproval) {
      await audit(tx, auth, 'payment.reversal_requested', 'payment', id, { reversalId, reasonCode: input.reasonCode, reason: input.reason, reassignTo: input.reassignToStudentId ?? null });
      return { id: reversalId, status: 'pending' as const, message: 'Sent for approval. A second finance manager must approve before the balance changes.' };
    }
    const done = await applyReversal(tx, auth, reversalId, auth.user.id, null);
    return {
      id: reversalId,
      status: 'approved' as const,
      reversalNo: done.reversalNo,
      newPayment: done.newPayment,
      balance: (await studentBalance(tx, done.studentId)).balance,
      message: `Payment reversed (${done.reversalNo}).${done.newPayment ? ` Re-recorded for the right learner as ${done.newPayment.receiptNo}.` : ''}`,
    };
  });
  return c.json(r, r.status === 'pending' ? 202 : 200);
});

financeRoutes.get('/finance/reversals', async (c) => {
  const auth = staff(c, ...VIEW);
  const q = query(c, z.object({ status: z.enum(['pending', 'approved', 'rejected']).optional() }));
  return c.json(
    await tenant(auth, async (tx) => {
      const reversals = (
        await tx.query<any>(
          `select x.*, p.amount::float8 as amount, p.method, p.reference, p.receipt_no as "receiptNo", p.paid_at as "paidAt",
             s.id as "studentId", s.first_name || ' ' || s.last_name as "studentName", s.admission_no as "admissionNo"
           from (${REVERSAL_SELECT}) x join payments p on p.id = x."paymentId" left join students s on s.id = p.student_id
           where ($1::text is null or x.status = $1) order by x.status = 'pending' desc, coalesce(x."decidedAt", x."requestedAt") desc limit 200`,
          [q.status ?? null],
        )
      ).rows.map((r) => ({ ...r, canDecide: r.status === 'pending' && can(auth, 'finance.manage') && r.requestedById !== auth.user.id, isMine: r.requestedById === auth.user.id }));
      const refunds = (
        await tx.query(
          `select f.id, f.refund_no as "refundNo", f.amount::float8 as amount, f.method, f.reference, f.paid_to as "paidTo", f.reason, f.refunded_at as "refundedAt",
             s.id as "studentId", s.first_name || ' ' || s.last_name as "studentName", s.admission_no as "admissionNo", u.full_name as "recordedBy"
           from finance_refunds f join students s on s.id = f.student_id left join users u on u.id = f.recorded_by order by f.refunded_at desc limit 100`,
        )
      ).rows;
      return { reversals, refunds, settings: await financeSettings(tx), canManage: can(auth, 'finance.manage') };
    }),
  );
});

financeRoutes.post('/finance/reversals/:id/approve', async (c) => {
  const auth = staff(c, 'finance.manage');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ note: z.string().trim().max(300).optional() }));
  const r = await tenant(auth, async (tx) => {
    const rv = (await tx.query<{ requested_by: string | null; status: string }>(`select requested_by, status from payment_reversals where id = $1`, [id])).rows[0];
    if (!rv) throw new HttpError(404, 'Reversal not found');
    if (rv.status !== 'pending') throw new HttpError(409, 'This reversal has already been decided');
    if (rv.requested_by === auth.user.id) throw forbidden('A second finance manager must approve a reversal you requested');
    const done = await applyReversal(tx, auth, id, auth.user.id, input.note || null);
    return { id, status: 'approved', reversalNo: done.reversalNo, newPayment: done.newPayment, balance: (await studentBalance(tx, done.studentId)).balance };
  });
  return c.json(r);
});

/** Reject (another manager) or withdraw (the requester) a pending reversal. The payment stays as it was. */
financeRoutes.post('/finance/reversals/:id/reject', async (c) => {
  const auth = staff(c, 'finance.manage');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ note: z.string().trim().max(300).optional() }));
  await tenant(auth, async (tx) => {
    const rv = (await tx.query<{ payment_id: string; requested_by: string | null }>(`update payment_reversals set status = 'rejected', decided_by = $2, decided_at = now(), decision_note = $3 where id = $1 and status = 'pending' returning payment_id, requested_by`, [id, auth.user.id, input.note || null])).rows[0];
    if (!rv) throw new HttpError(409, 'This reversal is not waiting for a decision');
    await audit(tx, auth, rv.requested_by === auth.user.id ? 'payment.reversal_withdrawn' : 'payment.reversal_rejected', 'payment', rv.payment_id, { reversalId: id, note: input.note ?? null });
  });
  return c.json({ ok: true });
});

const refundSchema = z
  .object({
    amount: zMoney,
    method: z.enum(['cash', 'bank', 'cheque', 'mpesa']),
    reference: zOptText(40),
    paidTo: zOptText(120),
    reason: z.string().trim().min(3, 'Say briefly why the credit is refunded').max(500),
    refundedOn: zOptDate,
  })
  .superRefine((v, ctx) => {
    if (v.method !== 'cash' && !v.reference) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['reference'], message: 'Enter the transaction, cheque or slip reference' });
  });

/** Refund of a learner's credit balance: an outgoing movement that brings the credit back towards zero. */
financeRoutes.post('/finance/learners/:id/refunds', async (c) => {
  const auth = staff(c, 'finance.manage');
  const studentId = zUuid.parse(c.req.param('id'));
  const input = await body(c, refundSchema);
  if (input.refundedOn && input.refundedOn > localDate()) throw new HttpError(422, 'The refund date cannot be in the future', { refundedOn: ['In the future'] });
  const r = await tenant(auth, async (tx) => {
    if (!(await tx.query(`select 1 from students where id = $1 for update`, [studentId])).rows.length) throw new HttpError(404, 'Learner not found');
    const bal = await studentBalance(tx, studentId);
    const credit = round2(-bal.balance);
    if (credit <= 0) throw new HttpError(409, 'This learner has no credit balance to refund');
    if (input.amount > credit + 0.001) throw new HttpError(422, `The refund cannot be more than the credit of ${credit.toLocaleString('en-KE')}`, { amount: ['More than the credit balance'] });
    const refundNo = await nextDocNo(tx, auth.institutionId, 'refund');
    const at = paidAtFor(input.refundedOn);
    const params: unknown[] = [auth.institutionId, studentId, refundNo, input.amount, input.method, input.reference ?? null, input.paidTo ?? null, input.reason, auth.user.id];
    let atSql = at.sql;
    if (at.param) {
      params.push(at.param);
      atSql = at.sql.replace('$P', `$${params.length}`);
    }
    const id = (
      await tx.query<{ id: string }>(
        `insert into finance_refunds (institution_id, student_id, refund_no, amount, method, reference, paid_to, reason, recorded_by, refunded_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9, ${atSql}) returning id`,
        params,
      )
    ).rows[0].id;
    await audit(tx, auth, 'refund.recorded', 'student', studentId, { refundId: id, refundNo, amount: input.amount, method: input.method, reference: input.reference ?? null });
    return { id, refundNo, balance: (await studentBalance(tx, studentId)).balance };
  });
  return c.json(r, 201);
});

// ───────────────────────── Expenses
export const EXPENSE_CATEGORIES = ['Salaries & wages', 'Food & catering', 'Utilities', 'Transport & fuel', 'Repairs & maintenance', 'Teaching materials', 'Stationery & printing', 'ICT & internet', 'Cleaning & sanitation', 'Events & activities', 'Bank charges', 'Other'];

/** True once migration 0031 (staff receipts) is applied. */
const hasReceipts = async (tx: Tx) => !!(await tx.query<{ t: string | null }>(`select to_regclass('expense_claims')::text as t`)).rows[0]?.t;

financeRoutes.get('/finance/expenses', async (c) => {
  const auth = staff(c, ...VIEW);
  const q = query(c, z.object({ from: zDate.optional(), to: zDate.optional(), category: z.string().trim().max(60).optional() }));
  const r = await tenant(auth, async (tx) => {
    const params: unknown[] = [];
    const where: string[] = [];
    const add = (sql: string, v: unknown) => (params.push(v), where.push(sql.replaceAll('$?', `$${params.length}`)));
    if (q.from) add('e.spent_on >= $?', q.from);
    if (q.to) add('e.spent_on <= $?', q.to);
    if (q.category) add('e.category = $?', q.category);
    const w = where.length ? where.join(' and ') : 'true';
    const receipts = await hasReceipts(tx);
    const rows = (
      await tx.query(
        `select e.id, e.category, e.payee, e.amount::float8 as amount, e.spent_on as "spentOn", e.method, e.reference, e.note, u.full_name as "recordedBy", e.created_at as "createdAt"${receipts ? `, (select x.id from expense_claims x where x.expense_id = e.id limit 1) as "receiptId"` : ''}
         from expenses e left join users u on u.id = e.recorded_by where ${w} order by e.spent_on desc, e.created_at desc limit 500`,
        params,
      )
    ).rows;
    const byCategory = (await tx.query(`select category, sum(amount)::float8 as amount, count(*)::int as count from expenses e where ${w} group by category order by 2 desc`, params)).rows;
    const total = (byCategory as any[]).reduce((a, b) => a + b.amount, 0);
    return { rows, byCategory, total, categories: EXPENSE_CATEGORIES };
  });
  return c.json(r);
});

const expenseSchema = z.object({
  category: z.string().trim().min(2, 'Choose a category').max(60),
  payee: z.string().trim().min(2, 'Who was paid?').max(120),
  amount: zMoney,
  spentOn: zDate,
  method: z.enum(['mpesa', 'bank', 'cash', 'cheque']).default('bank'),
  reference: zOptText(60),
  note: zOptText(300),
});

financeRoutes.post('/finance/expenses', async (c) => {
  const auth = staff(c, 'finance.manage');
  const input = await body(c, expenseSchema);
  if (input.spentOn > localDate()) throw new HttpError(422, 'The date cannot be in the future', { spentOn: ['In the future'] });
  const id = await tenant(auth, async (tx) => {
    const id = (
      await tx.query<{ id: string }>(
        `insert into expenses (institution_id, category, payee, amount, spent_on, method, reference, note, recorded_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
        [auth.institutionId, input.category, input.payee, input.amount, input.spentOn, input.method, input.reference ?? null, input.note ?? null, auth.user.id],
      )
    ).rows[0].id;
    await audit(tx, auth, 'expense.recorded', 'expense', id, { category: input.category, amount: input.amount });
    return id;
  });
  return c.json({ id }, 201);
});

financeRoutes.delete('/finance/expenses/:id', async (c) => {
  const auth = staff(c, 'finance.manage');
  const id = zUuid.parse(c.req.param('id'));
  await tenant(auth, async (tx) => {
    if (await hasReceipts(tx)) {
      // An expense made from a staff receipt: the receipt and its photo go back to waiting, never lost.
      const x = (await tx.query<any>(`select id, repaid_at from expense_claims where expense_id = $1 for update`, [id])).rows[0];
      if (x?.repaid_at) throw new HttpError(409, 'The staff member has already been paid back for this receipt, so it cannot be deleted.');
      if (x) {
        await tx.query(`update expense_claims set status = 'pending', expense_id = null, decided_by = null, decided_at = null, updated_at = now() where id = $1`, [x.id]);
        await audit(tx, auth, 'receipt.reopened', 'expense_claim', x.id, { expenseId: id });
      }
    }
    const r = await tx.query<any>(`delete from expenses where id = $1 returning category, amount::float8 as amount, payee`, [id]);
    if (!r.rows.length) throw new HttpError(404, 'Expense not found');
    await audit(tx, auth, 'expense.deleted', 'expense', id, r.rows[0]);
  });
  return c.json({ ok: true });
});

// ───────────────────────── Summary / dashboard
financeRoutes.get('/finance/summary', async (c) => {
  const auth = staff(c, 'finance.view');
  const zone = tzName();
  const today = localDate();
  const dow = new Date(today + 'T00:00:00Z').getUTCDay();
  const weekStart = addDays(today, -((dow + 6) % 7));
  // Independent reads run in parallel, each in its own tenant transaction (RLS applies to each).
  const all = <T = any,>(sql: string, params: unknown[] = []) => tenant(auth, async (t) => (await t.query<T>(sql, params)).rows);
  const one = <T = any,>(sql: string, params: unknown[] = []) => all<T>(sql, params).then((rows) => rows[0]);
  const [totals, recent, byMethod, byClassRows, trend, exp, expByCategory, arrears, queue, term] = await Promise.all([
    one(
      `with ${BAL_CTE}
       select coalesce(sum(b.billed), 0)::float8 as billed, coalesce(sum(b.paid), 0)::float8 as collected,
         coalesce(sum(greatest(b.balance, 0)), 0)::float8 as outstanding,
         count(*) filter (where b.balance > 0)::int as "learnersOwing",
         count(*) filter (where b.billed > 0 and b.balance <= 0)::int as "learnersCleared",
         count(*) filter (where b.billed > 0)::int as "learnersBilled"
       from bal b join students s on s.id = b.student_id where s.status = 'active' or b.billed > 0 or b.paid > 0`,
    ),
    one(
      `select coalesce(sum(amount) filter (where (paid_at at time zone $1)::date = $2), 0)::float8 as today,
         count(*) filter (where (paid_at at time zone $1)::date = $2)::int as "todayCount",
         coalesce(sum(amount) filter (where (paid_at at time zone $1)::date >= $3), 0)::float8 as week
       from payments where status = 'confirmed' and student_id is not null`,
      [zone, today, weekStart],
    ),
    all(`select method, sum(amount)::float8 as amount, count(*)::int as count from payments where status = 'confirmed' and student_id is not null group by method order by 2 desc`),
    all(
      `with ${BAL_CTE}
       select c.id, c.name, count(*)::int as learners, sum(b.billed)::float8 as billed, sum(b.paid)::float8 as collected,
         sum(greatest(b.balance, 0))::float8 as outstanding, count(*) filter (where b.balance > 0)::int as owing
       from bal b join students s on s.id = b.student_id join classes c on c.id = s.class_id join levels l on l.id = c.level_id
       where s.status = 'active' group by c.id, c.name, l.sort_order order by l.sort_order, c.name`,
    ),
    all(
      `select d::date::text as date, coalesce(sum(p.amount), 0)::float8 as amount, count(p.id)::int as count
       from generate_series($2::date - 29, $2::date, interval '1 day') d
       left join payments p on p.status = 'confirmed' and p.student_id is not null and (p.paid_at at time zone $1)::date = d::date
       group by d order by d`,
      [zone, today],
    ),
    one(`select coalesce(sum(amount), 0)::float8 as total, coalesce(sum(amount) filter (where spent_on >= $1::date - 29), 0)::float8 as "last30" from expenses`, [today]),
    all(`select category, sum(amount)::float8 as amount from expenses group by category order by 2 desc limit 8`),
    all(
      `with ${BAL_CTE}
       select s.id, ${learnerName} as name, s.admission_no as "admissionNo", c.name as "className", b.billed, b.paid, b.balance,
         g.phone as "guardianPhone", (select max(paid_at) from payments p where p.student_id = s.id and p.status = 'confirmed') as "lastPaymentAt"
       from bal b join students s on s.id = b.student_id left join classes c on c.id = s.class_id
       left join lateral (select g.phone from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = s.id order by sg.is_primary desc limit 1) g on true
       where s.status = 'active' and b.balance > 0 order by b.balance desc, s.first_name limit 10`,
    ),
    one(
      `select count(*) filter (where status = 'unmatched')::int as unmatched, coalesce(sum(amount) filter (where status = 'unmatched'), 0)::float8 as "unmatchedAmount",
         count(*) filter (where status = 'pending' and created_at > now() - interval '1 hour')::int as "pendingStk",
         count(*) filter (where status = 'reversed')::int as reversed, coalesce(sum(amount) filter (where status = 'reversed'), 0)::float8 as "reversedAmount",
         (select count(*) from payment_reversals where status = 'pending')::int as "pendingReversals",
         (select coalesce(sum(amount), 0) from finance_refunds)::float8 as refunded
       from payments`,
    ),
    one(`select p.name, y.name as year from academic_periods p join academic_years y on y.id = p.academic_year_id where p.is_current limit 1`),
  ]);
  const byClass = byClassRows.map((r: any) => ({ ...r, rate: r.billed ? Math.round((100 * Math.min(r.collected, r.billed)) / r.billed) : null }));
  return c.json({
    term: term ? `${term.name} ${term.year}` : null,
    ...totals,
    collectionRate: totals.billed ? Math.round((1000 * Math.min(totals.collected, totals.billed)) / totals.billed) / 10 : null,
    collectedToday: recent.today,
    paymentsToday: recent.todayCount,
    collectedThisWeek: recent.week,
    byMethod,
    byClass,
    trend,
    expenses: { total: exp.total, last30: exp.last30, byCategory: expByCategory },
    net: round2(totals.collected - exp.total),
    arrears,
    ...queue,
    mpesa: mpesaMode(),
  });
});

// ───────────────────────── Fee reminders (SMS)
const reminderSchema = z.object({
  classId: zUuid.optional().or(z.literal('').transform(() => undefined)),
  minBalance: z.coerce.number().min(0).default(1),
  studentIds: z.array(zUuid).max(2000).optional(),
  note: zOptText(160),
});

async function reminderTargets(tx: Tx, input: z.infer<typeof reminderSchema>) {
  const params: unknown[] = [Math.max(input.minBalance, 0.01)];
  const where = [`s.status = 'active'`, `b.balance >= $1`];
  if (input.classId) {
    params.push(input.classId);
    where.push(`s.class_id = $${params.length}`);
  }
  if (input.studentIds?.length) {
    params.push(input.studentIds);
    where.push(`s.id = any($${params.length})`);
  }
  return (
    await tx.query<any>(
      `with ${BAL_CTE}
       select s.id, s.first_name, s.last_name, s.admission_no, b.balance, g.id as guardian_id, g.full_name as guardian_name, g.phone, g.user_id,
         coalesce((select c.granted from consents c where c.student_id = s.id and c.guardian_id = g.id and c.purpose = 'sms_notifications' order by c.recorded_at desc limit 1), false) as sms_ok
       from students s join bal b on b.student_id = s.id
       left join lateral (select g.* from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = s.id order by sg.is_primary desc limit 1) g on true
       where ${where.join(' and ')} order by b.balance desc`,
      params,
    )
  ).rows;
}

function reminderText(t: any, school: { name: string; currency: string; paybill?: string | null }, note?: string, lang: Lang = 'en') {
  return SMS.feeReminder(lang, {
    guardian: String(t.guardian_name).split(' ')[0],
    learner: `${t.first_name} ${t.last_name}`,
    balance: smsMoney(t.balance, school.currency),
    admissionNo: t.admission_no,
    paybill: school.paybill ?? (paybillNumber() || null),
    note,
    school: school.name,
  });
}

financeRoutes.post('/finance/reminders/preview', async (c) => {
  const auth = staff(c, 'finance.manage', 'finance.collect');
  const input = await body(c, reminderSchema);
  const r = await tenant(auth, async (tx) => {
    const t = await reminderTargets(tx, input);
    const school = { ...(await schoolName(tx, auth.institutionId)), paybill: await schoolPaybill(tx, auth.institutionId) };
    const ok = t.filter((x) => x.sms_ok && x.phone);
    return { learners: t.length, willSend: ok.length, noConsent: t.filter((x) => !x.sms_ok).length, noPhone: t.filter((x) => x.sms_ok && !x.phone).length, totalBalance: round2(t.reduce((a, b) => a + b.balance, 0)), sample: ok[0] ? reminderText(ok[0], school, input.note) : null };
  });
  return c.json(r);
});

financeRoutes.post('/finance/reminders', async (c) => {
  const auth = staff(c, 'finance.manage', 'finance.collect');
  if (!can(auth, 'messages.send')) throw forbidden('You need permission to send messages');
  const input = await body(c, reminderSchema);
  const r = await tenant(auth, async (tx) => {
    const targets = await reminderTargets(tx, input);
    const school = { ...(await schoolName(tx, auth.institutionId)), paybill: await schoolPaybill(tx, auth.institutionId) };
    let sent = 0, noConsent = 0, noPhone = 0;
    const langs = await languagesOf(tx, targets.map((t) => t.user_id));
    for (const t of targets) {
      if (!t.sms_ok) {
        noConsent++;
        continue;
      }
      if (!t.phone) {
        noPhone++;
        continue;
      }
      await queueMessage(tx, { institutionId: auth.institutionId, to: t.phone, toName: t.guardian_name, toUserId: t.user_id, template: 'fees.reminder', body: reminderText(t, school, input.note, langs.get(t.user_id)), entity: 'student', entityId: t.id, createdBy: auth.user.id });
      sent++;
    }
    await audit(tx, auth, 'fees.reminders_sent', 'finance', null, { sent, noConsent, noPhone, classId: input.classId ?? null, minBalance: input.minBalance });
    return { learners: targets.length, sent, skipped: noConsent + noPhone, noConsent, noPhone };
  });
  return c.json(r);
});

// ───────────────────────── Parent portal (own children only)
function guardian(c: Context<Env>) {
  const auth = requirePerm(c, 'children.view');
  requireModule(auth, 'finance');
  return auth;
}

async function myPhone(tx: Tx, auth: TenantAuth) {
  return (await tx.query<{ phone: string }>(`select phone from guardians where user_id = $1 limit 1`, [auth.user.id])).rows[0]?.phone ?? null;
}

financeRoutes.get('/finance/my/children', async (c) => {
  const auth = guardian(c);
  const r = await tenant(auth, async (tx) => {
    const kids = (
      await tx.query<any>(
        `with ${BAL_CTE}
         select distinct s.id, ${learnerName} as name, s.first_name as "firstName", s.admission_no as "admissionNo", c.name as "className", b.billed, b.paid, b.balance
         from guardians g join student_guardians sg on sg.guardian_id = g.id join students s on s.id = sg.student_id
         join bal b on b.student_id = s.id left join classes c on c.id = s.class_id
         where g.user_id = $1 and s.status = 'active' order by name`,
        [auth.user.id],
      )
    ).rows;
    for (const k of kids)
      k.recentPayments = (
        await tx.query(`select id, method, amount::float8 as amount, receipt_no as "receiptNo", reference, paid_at as "paidAt" from payments where student_id = $1 and status = 'confirmed' order by paid_at desc limit 3`, [k.id])
      ).rows;
    const phone = await myPhone(tx, auth);
    return { children: kids, phone: normalizeMpesaPhone(phone), mpesa: await schoolMpesaMode(tx, auth.institutionId) };
  });
  return c.json(r);
});

financeRoutes.get('/finance/my/children/:id', async (c) => {
  const auth = guardian(c);
  const id = zUuid.parse(c.req.param('id'));
  const r = await tenant(auth, async (tx) => {
    if (!(await isGuardianOf(tx, auth, id))) throw new HttpError(404, 'Learner not found');
    const acc = await learnerAccount(tx, id, { staff: false });
    return { ...acc, guardian: undefined, phone: normalizeMpesaPhone(await myPhone(tx, auth)), school: (await schoolName(tx, auth.institutionId)).name, mpesa: await schoolMpesaMode(tx, auth.institutionId), paybill: await schoolPaybill(tx, auth.institutionId) };
  });
  return c.json(r);
});

financeRoutes.post('/finance/my/children/:id/mpesa', async (c) => {
  const auth = guardian(c);
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, stkSchema);
  const mine = await tenant(auth, (tx) => isGuardianOf(tx, auth, id));
  if (!mine) throw new HttpError(404, 'Learner not found');
  return c.json(await startStk(auth, id, input), 201);
});
