import { Hono } from 'hono';
import { z } from 'zod';
import { requirePerm, requireModule, tenant, audit, can, myStaffId, type Env } from '../../core/identity/context.js';
import { body, query, HttpError, zDate, zUuid } from '../../core/lib/http.js';
import { addDays, localDate } from '../../core/lib/time.js';
import { queueMessage } from '../../core/messaging/outbox.js';
import type { Tx } from '../../core/db/client.js';
import { workingDays } from '../timetable/engine.js';

export const leaveRoutes = new Hono<Env>();

export const LEAVE_KINDS = ['annual', 'sick', 'maternity', 'paternity', 'compassionate', 'study', 'other'] as const;
type Kind = (typeof LEAVE_KINDS)[number];
export const LEAVE_LABELS: Record<Kind, string> = {
  annual: 'Annual leave', sick: 'Sick leave', maternity: 'Maternity leave', paternity: 'Paternity leave', compassionate: 'Compassionate leave', study: 'Study leave', other: 'Other leave',
};
/** Working days per year (null = not tracked). Kenya Employment Act baselines; schools can change them. */
export const DEFAULT_ENTITLEMENTS: Record<Kind, number | null> = { annual: 21, sick: 30, maternity: 65, paternity: 10, compassionate: 5, study: 10, other: null };

const fmtDay = (date: string) => new Intl.DateTimeFormat('en-KE', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(date + 'T00:00:00Z'));
const range = (a: string, b: string) => (a === b ? fmtDay(a) : `${fmtDay(a)} to ${fmtDay(b)}`);

const leaveCols = `l.id, l.staff_id as "staffId", s.full_name as "staffName", s.job_title as "jobTitle", l.kind, l.starts_on::text as "startsOn", l.ends_on::text as "endsOn",
  l.working_days as "workingDays", l.reason, l.status, l.decision_note as "decisionNote", l.decided_at as "decidedAt", du.full_name as "decidedBy", l.created_at as "createdAt"`;
const leaveFrom = `from leave_requests l join staff s on s.id = l.staff_id left join users du on du.id = l.decided_by`;

async function entitlements(tx: Tx): Promise<Record<Kind, number | null>> {
  const out = { ...DEFAULT_ENTITLEMENTS };
  for (const r of (await tx.query<{ kind: Kind; days: number | null }>('select kind, days_per_year as days from leave_entitlements')).rows) out[r.kind] = r.days;
  return out;
}

/** Working days of approved/pending leave per kind that fall inside `year`. */
async function balances(tx: Tx, staffId: string, year: number) {
  const ent = await entitlements(tx);
  const from = `${year}-01-01`, to = `${year}-12-31`;
  const rows = (
    await tx.query<{ kind: Kind; status: string; s: string; e: string }>(
      `select kind, status, starts_on::text as s, ends_on::text as e from leave_requests where staff_id = $1 and status in ('approved','pending') and starts_on <= $3 and ends_on >= $2`,
      [staffId, from, to],
    )
  ).rows;
  return LEAVE_KINDS.map((kind) => {
    let used = 0, pending = 0;
    for (const r of rows.filter((x) => x.kind === kind)) {
      const n = workingDays(r.s < from ? from : r.s, r.e > to ? to : r.e);
      if (r.status === 'approved') used += n;
      else pending += n;
    }
    const entitled = ent[kind];
    return { kind, label: LEAVE_LABELS[kind], entitled, used, pending, remaining: entitled === null ? null : Math.max(0, entitled - used) };
  });
}

leaveRoutes.get('/leave/mine', async (c) => {
  const auth = requirePerm(c, 'leave.request', 'leave.manage');
  requireModule(auth, 'staff');
  const year = Number(localDate().slice(0, 4));
  const data = await tenant(auth, async (tx) => {
    const staffId = await myStaffId(tx, auth);
    if (!staffId) return { staffId: null, year, balances: [], requests: [] };
    return {
      staffId,
      year,
      balances: await balances(tx, staffId, year),
      requests: (await tx.query(`select ${leaveCols} ${leaveFrom} where l.staff_id = $1 order by l.starts_on desc limit 50`, [staffId])).rows,
    };
  });
  return c.json(data);
});

leaveRoutes.post('/leave', async (c) => {
  const auth = requirePerm(c, 'leave.request', 'leave.manage');
  requireModule(auth, 'staff');
  const input = await body(
    c,
    z.object({
      kind: z.enum(LEAVE_KINDS),
      startsOn: zDate,
      endsOn: zDate,
      reason: z.string().trim().max(500).optional(),
      staffId: zUuid.optional(), // managers may record leave for someone else
    }),
  );
  if (input.endsOn < input.startsOn) throw new HttpError(422, 'The last day must be on or after the first day', { endsOn: ['Before the first day'] });
  if (input.endsOn > addDays(input.startsOn, 366)) throw new HttpError(422, 'Leave can be at most one year at a time', { endsOn: ['Too long'] });
  const days = workingDays(input.startsOn, input.endsOn);
  if (!days) throw new HttpError(422, 'Those dates fall on a weekend. Choose at least one working day.', { startsOn: ['No working days'] });
  const result = await tenant(auth, async (tx) => {
    const mine = await myStaffId(tx, auth);
    const staffId = input.staffId ?? mine;
    if (!staffId) throw new HttpError(422, 'Your account is not linked to a staff record');
    if (staffId !== mine && !can(auth, 'leave.manage')) throw new HttpError(403, 'You can only request leave for yourself');
    const staff = (await tx.query<{ full_name: string }>(`select full_name from staff where id = $1 and status <> 'exited'`, [staffId])).rows[0];
    if (!staff) throw new HttpError(404, 'Staff member not found');
    const overlap = (
      await tx.query<{ s: string; e: string }>(
        `select starts_on::text as s, ends_on::text as e from leave_requests where staff_id = $1 and status in ('pending','approved') and starts_on <= $3 and ends_on >= $2 limit 1`,
        [staffId, input.startsOn, input.endsOn],
      )
    ).rows[0];
    if (overlap) throw new HttpError(409, `There is already a leave request for ${range(overlap.s, overlap.e)}`);
    const year = Number(input.startsOn.slice(0, 4));
    const bal = (await balances(tx, staffId, year)).find((b) => b.kind === input.kind)!;
    if (bal.entitled !== null && bal.used + bal.pending + days > bal.entitled)
      throw new HttpError(422, `This needs ${days} working days but only ${Math.max(0, bal.entitled - bal.used - bal.pending)} ${bal.label.toLowerCase()} days are left for ${year}`, { kind: ['Not enough days left'] });
    const row = (
      await tx.query<{ id: string }>(
        `insert into leave_requests (institution_id, staff_id, kind, starts_on, ends_on, working_days, reason, requested_by) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
        [auth.institutionId, staffId, input.kind, input.startsOn, input.endsOn, days, input.reason || null, auth.user.id],
      )
    ).rows[0];
    await audit(tx, auth, 'leave.requested', 'leave_request', row.id, { staffId, kind: input.kind, startsOn: input.startsOn, endsOn: input.endsOn, days });
    return { id: row.id, workingDays: days, status: 'pending' };
  });
  return c.json(result, 201);
});

leaveRoutes.post('/leave/:id/cancel', async (c) => {
  const auth = requirePerm(c, 'leave.request', 'leave.manage');
  requireModule(auth, 'staff');
  const id = zUuid.parse(c.req.param('id'));
  await tenant(auth, async (tx) => {
    const l = (await tx.query<any>(`select id, staff_id, status, starts_on::text as s from leave_requests where id = $1`, [id])).rows[0];
    if (!l) throw new HttpError(404, 'Leave request not found');
    if (l.staff_id !== (await myStaffId(tx, auth)) && !can(auth, 'leave.manage')) throw new HttpError(403, 'You can only cancel your own leave');
    if (l.status === 'declined' || l.status === 'cancelled') throw new HttpError(422, 'This request is already closed');
    if (l.status === 'approved' && l.s <= localDate() && !can(auth, 'leave.manage')) throw new HttpError(422, 'This leave has started. Ask the office to change it.');
    await tx.query(`update leave_requests set status = 'cancelled' where id = $1`, [id]);
    await audit(tx, auth, 'leave.cancelled', 'leave_request', id);
  });
  return c.json({ ok: true });
});

leaveRoutes.get('/leave/requests', async (c) => {
  const auth = requirePerm(c, 'leave.manage');
  requireModule(auth, 'staff');
  const q = query(c, z.object({ status: z.enum(['pending', 'approved', 'declined', 'cancelled', 'all']).default('pending') }));
  const rows = await tenant(auth, async (tx) => {
    const list = (
      await tx.query<any>(
        `select ${leaveCols} ${leaveFrom} ${q.status === 'all' ? '' : 'where l.status = $1'} order by ${q.status === 'pending' ? 'l.starts_on asc' : 'l.created_at desc'} limit 200`,
        q.status === 'all' ? [] : [q.status],
      )
    ).rows;
    // Show what each pending request would leave in the balance.
    const year = Number(localDate().slice(0, 4));
    for (const r of list) if (r.status === 'pending') r.balance = (await balances(tx, r.staffId, year)).find((b) => b.kind === r.kind);
    return list;
  });
  return c.json(rows);
});

leaveRoutes.post('/leave/:id/decide', async (c) => {
  const auth = requirePerm(c, 'leave.manage');
  requireModule(auth, 'staff');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ decision: z.enum(['approve', 'decline']), note: z.string().trim().max(300).optional() }));
  const result = await tenant(auth, async (tx) => {
    const l = (
      await tx.query<any>(
        `select l.id, l.staff_id, l.kind, l.status, l.starts_on::text as s, l.ends_on::text as e, l.working_days, s.full_name, s.phone, s.email, s.user_id
         from leave_requests l join staff s on s.id = l.staff_id where l.id = $1`,
        [id],
      )
    ).rows[0];
    if (!l) throw new HttpError(404, 'Leave request not found');
    if (l.status !== 'pending') throw new HttpError(409, `This request has already been ${l.status}`);
    if (l.staff_id === (await myStaffId(tx, auth))) throw new HttpError(403, 'Someone else needs to decide on your own leave');
    const status = input.decision === 'approve' ? 'approved' : 'declined';
    await tx.query(`update leave_requests set status = $2, decided_by = $3, decided_at = now(), decision_note = $4 where id = $1`, [id, status, auth.user.id, input.note || null]);
    const label = LEAVE_LABELS[l.kind as Kind].toLowerCase();
    const text = `Your ${label} for ${range(l.s, l.e)} (${l.working_days} working day${l.working_days === 1 ? '' : 's'}) has been ${status}.${input.note ? ` Note: ${input.note}` : ''}`;
    await queueMessage(tx, {
      institutionId: auth.institutionId,
      channel: l.phone ? 'sms' : 'in_app',
      to: l.phone ?? l.email ?? l.full_name,
      toName: l.full_name,
      toUserId: l.user_id,
      template: `leave_${status}`,
      body: text,
      entity: 'leave_request',
      entityId: id,
      createdBy: auth.user.id,
    });
    await audit(tx, auth, `leave.${status}`, 'leave_request', id, { staffId: l.staff_id, note: input.note ?? null });
    return { id, status };
  });
  return c.json(result);
});

/** Approved (and pending) leave overlapping the next `days` days. */
leaveRoutes.get('/leave/away', async (c) => {
  const auth = requirePerm(c, 'leave.manage', 'timetable.manage');
  requireModule(auth, 'staff');
  const q = query(c, z.object({ from: zDate.optional(), days: z.coerce.number().int().min(1).max(120).default(30) }));
  const from = q.from ?? localDate();
  const to = addDays(from, q.days - 1);
  const rows = await tenant(auth, async (tx) => (
    await tx.query(`select ${leaveCols} ${leaveFrom} where l.status in ('approved','pending') and l.starts_on <= $2 and l.ends_on >= $1 order by l.starts_on, s.full_name`, [from, to])
  ).rows);
  return c.json({ from, to, items: rows });
});

leaveRoutes.get('/leave/entitlements', async (c) => {
  const auth = requirePerm(c, 'leave.request', 'leave.manage');
  requireModule(auth, 'staff');
  const ent = await tenant(auth, entitlements);
  return c.json(LEAVE_KINDS.map((kind) => ({ kind, label: LEAVE_LABELS[kind], daysPerYear: ent[kind], isDefault: ent[kind] === DEFAULT_ENTITLEMENTS[kind] })));
});

leaveRoutes.put('/leave/entitlements', async (c) => {
  const auth = requirePerm(c, 'leave.manage');
  requireModule(auth, 'staff');
  const input = await body(c, z.object({ entitlements: z.array(z.object({ kind: z.enum(LEAVE_KINDS), daysPerYear: z.number().int().min(0).max(365).nullable() })).min(1) }));
  await tenant(auth, async (tx) => {
    for (const e of input.entitlements)
      await tx.query(
        `insert into leave_entitlements (institution_id, kind, days_per_year) values ($1,$2,$3) on conflict (institution_id, kind) do update set days_per_year = excluded.days_per_year`,
        [auth.institutionId, e.kind, e.daysPerYear],
      );
    await audit(tx, auth, 'leave.entitlements_updated', 'institution', auth.institutionId, input);
  });
  return c.json({ ok: true });
});

/** Staff picker for managers recording leave on someone's behalf. */
leaveRoutes.get('/leave/staff', async (c) => {
  const auth = requirePerm(c, 'leave.manage');
  requireModule(auth, 'staff');
  return c.json(await tenant(auth, async (tx) => (await tx.query(`select id, full_name as name, job_title as "jobTitle" from staff where status <> 'exited' order by full_name`)).rows));
});
