import { Hono } from 'hono';
import { z } from 'zod';
import type { Tx } from '../../core/db/client.js';
import { audit, can, requirePerm, tenant, type Env, type TenantAuth } from '../../core/identity/context.js';
import { body, HttpError, isUniqueViolation, query, zDate, zUuid } from '../../core/lib/http.js';
import { localDate } from '../../core/lib/time.js';
import { recordManualPayment } from '../finance/routes.js';
import { asJson, checkText, futureOrNull, NEED_KINDS, needReady, opportunitiesReady, SUPPORT_PERMS, whoIs, whoText, zConsent, zDay, zLine } from './shared.js';

/** Needs a school asks for help with, the people who offered, and what really arrived. */
export const supportRoutes = new Hono<Env>();
const guard = (c: any) => requirePerm(c, ...SUPPORT_PERMS);

/** Promised, and really received. A payment that was reversed in Fees stops counting here by itself. */
export const NEED_SUMS = `(select coalesce(sum(p.amount), 0) from support_pledges p where p.need_id = n.id and p.status <> 'cancelled')::float8 as pledged,
  (select coalesce(sum(r.amount), 0) from support_receipts r left join payments pay on pay.id = r.payment_id where r.need_id = n.id and (r.payment_id is null or pay.status <> 'reversed'))::float8 as received`;

const NEED_COLS = `n.id, n.scope, n.kind, n.student_id as "studentId", n.who_band as "whoBand", n.who_gender as "whoGender", n.title, n.story, n.unit, n.needed::float8 as needed, n.deadline, n.status, n.listed,
  n.consent_by as "consentBy", n.consent_relationship as "consentRelationship", n.consent_method as "consentMethod", n.consent_on as "consentOn", n.thank_you as "thankYou",
  n.published_at as "publishedAt", n.taken_down_at as "takenDownAt", n.taken_down_reason as "takenDownReason", n.created_at as "createdAt",
  nullif(concat_ws(' ', s.first_name, s.last_name), '') as learner, c.name as "className", ${NEED_SUMS},
  (select count(*)::int from support_pledges p where p.need_id = n.id and p.status = 'new') as "newPledges",
  (select count(*)::int from support_pledges p where p.need_id = n.id and p.status <> 'cancelled') as "pledgeCount"`;
const NEED_FROM = `support_needs n left join students s on s.id = n.student_id left join classes c on c.id = s.class_id`;

/** What staff see beside the status: an open need past its last day, or fully received, no longer asks. */
export function needState(n: { status: string; deadline: string | null; received: number; needed: number; takenDownAt?: unknown }, today: string) {
  if (n.takenDownAt) return 'taken_down';
  if (n.received >= n.needed) return 'met';
  if (n.status === 'open' && n.deadline && n.deadline < today) return 'ended';
  return n.status;
}

const schoolType = async (tx: Tx, auth: TenantAuth) => (await tx.query<{ t: string }>(`select institution_type as t from institutions where id = $1`, [auth.institutionId])).rows[0].t;

supportRoutes.get('/support/needs', async (c) => {
  const auth = guard(c);
  return c.json(
    await tenant(auth, async (tx) => {
      if (!(await opportunitiesReady(tx))) return { available: false, needs: [] };
      const type = await schoolType(tx, auth);
      const today = localDate();
      const rows = (await tx.query<any>(`select ${NEED_COLS} from ${NEED_FROM} order by (n.status = 'open') desc, n.created_at desc limit 300`)).rows;
      return { available: true, needs: rows.map((n) => ({ ...n, who: n.scope === 'learner' ? whoText(type, n.whoBand, n.whoGender) : null, state: needState(n, today) })) };
    }),
  );
});

/** Learners to ask for, with the exact words the public would see about each. */
supportRoutes.get('/support/learners', async (c) => {
  const auth = guard(c);
  const { q } = query(c, z.object({ q: z.string().trim().min(2).max(60) }));
  return c.json(
    await tenant(auth, async (tx) => {
      await needReady(tx);
      const type = await schoolType(tx, auth);
      const rows = (
        await tx.query<any>(
          `select s.id, s.first_name || ' ' || s.last_name as name, s.admission_no as "admissionNo", c.name as "className",
             coalesce((select json_agg(json_build_object('name', g.full_name, 'relationship', g.relationship) order by sg.is_primary desc) from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = s.id), '[]') as guardians
           from students s left join classes c on c.id = s.class_id
           where s.status = 'active' and (lower(s.first_name || ' ' || s.last_name) like $1 or lower(s.admission_no) like $1) order by s.first_name, s.last_name limit 8`,
          [`%${q.toLowerCase().replace(/[%_\\]/g, '')}%`],
        )
      ).rows;
      const out = [];
      for (const r of rows) {
        const w = await whoIs(tx, r.id);
        out.push({ ...r, guardians: asJson(r.guardians), who: whoText(type, w.band, w.gender) });
      }
      return out;
    }),
  );
});

const needSchema = z
  .object({
    scope: z.enum(['learner', 'school']),
    kind: z.enum(NEED_KINDS),
    studentId: zUuid.nullish(),
    title: z.string().trim().min(3, 'Give it a short title').max(120),
    story: z.string().trim().max(800).default(''),
    unit: z.string().trim().min(1, 'What are you counting?').max(40).default('KES'),
    needed: z.number({ invalid_type_error: 'Enter a number', required_error: 'Enter a number' }).positive('Enter a number above 0').max(100_000_000),
    deadline: zDay,
    listed: z.boolean().default(true),
    consent: zConsent.nullish(),
    publish: z.boolean().default(false),
  })
  .superRefine((v, ctx) => {
    if (v.scope === 'learner' && !v.studentId) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['studentId'], message: 'Choose a learner' });
  });
type NeedInput = z.infer<typeof needSchema>;

/** Everything that must be true before a need is public. */
async function readyToPublish(tx: Tx, v: NeedInput) {
  futureOrNull(v.deadline);
  if (v.scope === 'learner') {
    if (!v.consent) throw new HttpError(422, 'A parent or guardian must agree before this can be published', { consent: ['Record who agreed, how and when'] });
    if (v.consent.on > localDate()) throw new HttpError(422, 'The day they agreed cannot be in the future', { 'consent.on': ['In the future'] });
  }
  await checkText(tx, { title: v.title, story: v.story, unit: v.unit }, { studentId: v.scope === 'learner' ? v.studentId : null });
}

async function saveNeed(tx: Tx, auth: TenantAuth, v: NeedInput, id: string | null) {
  await needReady(tx);
  const learner = v.scope === 'learner';
  if (learner && !(await tx.query(`select 1 from students where id = $1`, [v.studentId])).rows.length) throw new HttpError(422, 'Choose a learner', { studentId: ['Not found'] });
  const old = id ? (await tx.query<any>(`select * from support_needs where id = $1 for update`, [id])).rows[0] : null;
  if (id && !old) throw new HttpError(404, 'This post was not found');
  if (old?.taken_down_at) throw new HttpError(409, 'Owlbrain took this post down, so it cannot be changed or published again. Contact Owlbrain support.');
  if (old && (old.scope !== v.scope || old.student_id !== (learner ? v.studentId : null) || old.unit !== v.unit) && (await tx.query(`select 1 from support_pledges where need_id = $1 limit 1`, [id])).rows.length)
    throw new HttpError(409, 'People have already offered to help with this one. Close it and make a new post instead.');
  // Once public, an edit must pass the same checks: it cannot slip a name in later.
  const open = v.publish || old?.status === 'open';
  if (open) await readyToPublish(tx, v);
  const who = learner && v.studentId ? await whoIs(tx, v.studentId) : null;
  const k = learner ? (v.consent ?? null) : null;
  const status = open ? 'open' : (old?.status ?? 'draft');
  const vals = [
    v.scope, v.kind, learner ? v.studentId : null, who?.band ?? null, who?.gender ?? null, v.title, v.story, v.unit, v.needed, v.deadline, v.listed, status,
    k?.by ?? null, k?.relationship ?? null, k?.method ?? null, k?.on ?? null, k ? auth.user.id : null,
  ];
  const needId = old
    ? (
        await tx.query<{ id: string }>(
          `update support_needs set scope=$1, kind=$2, student_id=$3, who_band=$4, who_gender=$5, title=$6, story=$7, unit=$8, needed=$9, deadline=$10, listed=$11, status=$12,
             consent_by=$13, consent_relationship=$14, consent_method=$15, consent_on=$16, consent_recorded_by=$17, consent_recorded_at = case when $13::text is null then null else now() end,
             published_at = case when $12::text = 'open' then coalesce(published_at, now()) else published_at end, updated_at = now()
           where id = $18 returning id`,
          [...vals, id],
        )
      ).rows[0].id
    : (
        await tx.query<{ id: string }>(
          `insert into support_needs (scope, kind, student_id, who_band, who_gender, title, story, unit, needed, deadline, listed, status, consent_by, consent_relationship, consent_method, consent_on, consent_recorded_by,
             consent_recorded_at, published_at, institution_id, created_by)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17, case when $13::text is null then null else now() end, case when $12::text = 'open' then now() end, $18, $19) returning id`,
          [...vals, auth.institutionId, auth.user.id],
        )
      ).rows[0].id;
  await audit(tx, auth, open && old?.status !== 'open' ? 'support_need.published' : old ? 'support_need.edited' : 'support_need.created', 'support_need', needId, { kind: v.kind, scope: v.scope, ...(k ? { consentBy: k.by, consentMethod: k.method, consentOn: k.on } : {}) });
  return { id: needId, status };
}

supportRoutes.post('/support/needs', async (c) => {
  const auth = guard(c);
  const input = await body(c, needSchema);
  return c.json(await tenant(auth, (tx) => saveNeed(tx, auth, input, null)), 201);
});
supportRoutes.put('/support/needs/:id', async (c) => {
  const auth = guard(c);
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, needSchema);
  return c.json(await tenant(auth, (tx) => saveNeed(tx, auth, input, id)));
});

async function loadNeed(tx: Tx, id: string) {
  await needReady(tx);
  const n = (await tx.query<any>(`select ${NEED_COLS} from ${NEED_FROM} where n.id = $1`, [id])).rows[0];
  if (!n) throw new HttpError(404, 'This post was not found');
  return n;
}

supportRoutes.get('/support/needs/:id', async (c) => {
  const auth = guard(c);
  const id = zUuid.parse(c.req.param('id'));
  return c.json(
    await tenant(auth, async (tx) => {
      const n = await loadNeed(tx, id);
      const type = await schoolType(tx, auth);
      const pledges = (
        await tx.query<any>(
          `select p.id, p.reference, p.name, p.phone, p.email, p.amount::float8 as amount, p.message, p.hide_name as "hideName", p.status, p.created_at as "createdAt",
             coalesce((select json_agg(json_build_object('id', r.id, 'amount', r.amount, 'on', r.received_on, 'paymentId', r.payment_id, 'receiptNo', pay.receipt_no, 'reversed', coalesce(pay.status = 'reversed', false)) order by r.created_at)
                       from support_receipts r left join payments pay on pay.id = r.payment_id where r.pledge_id = p.id), '[]') as receipts
           from support_pledges p where p.need_id = $1 order by (p.status = 'cancelled'), p.created_at desc`,
          [id],
        )
      ).rows.map((p) => {
        const receipts = asJson<any[]>(p.receipts);
        return { ...p, receipts, received: receipts.filter((r) => !r.reversed).reduce((a, r) => a + Number(r.amount), 0) };
      });
      // Fees only: payments already on this learner's account, so a sponsor's money is never written down twice.
      const feeAccount = n.scope === 'learner' && !!n.studentId && n.unit === 'KES' && auth.modules.has('finance') && can(auth, 'finance.view', 'finance.collect', 'finance.manage');
      const payments = feeAccount
        ? (
            await tx.query(
              `select p.id, p.amount::float8 as amount, p.method, p.reference, p.payer_name as "payerName", p.paid_at as "paidAt", p.receipt_no as "receiptNo" from payments p
               where p.student_id = $1 and p.status = 'confirmed' and p.paid_at > now() - interval '180 days' and not exists (select 1 from support_receipts r where r.payment_id = p.id)
               order by p.paid_at desc limit 20`,
              [n.studentId],
            )
          ).rows
        : [];
      return { ...n, who: n.scope === 'learner' ? whoText(type, n.whoBand, n.whoGender) : null, state: needState(n, localDate()), pledges, payments, feeAccount, canRecordFees: feeAccount && can(auth, 'finance.collect') };
    }),
  );
});

supportRoutes.post('/support/needs/:id/close', async (c) => {
  const auth = guard(c);
  const id = zUuid.parse(c.req.param('id'));
  await tenant(auth, async (tx) => {
    const n = await loadNeed(tx, id);
    if (n.status !== 'open') throw new HttpError(409, 'This post is not open');
    await tx.query(`update support_needs set status = 'closed', updated_at = now() where id = $1`, [id]);
    await audit(tx, auth, 'support_need.closed', 'support_need', id);
  });
  return c.json({ ok: true });
});

/** The guardian changed their mind: the post leaves the public page at once. */
supportRoutes.post('/support/needs/:id/withdraw-consent', async (c) => {
  const auth = guard(c);
  const id = zUuid.parse(c.req.param('id'));
  await tenant(auth, async (tx) => {
    const n = await loadNeed(tx, id);
    if (n.scope !== 'learner') throw new HttpError(409, 'This post is not about a learner');
    await tx.query(
      `update support_needs set status = case when status = 'open' then 'closed' else status end, consent_by = null, consent_relationship = null, consent_method = null, consent_on = null,
         consent_recorded_by = null, consent_recorded_at = null, updated_at = now() where id = $1`,
      [id],
    );
    await audit(tx, auth, 'support_need.consent_withdrawn', 'support_need', id, { by: n.consentBy });
  });
  return c.json({ ok: true });
});

supportRoutes.post('/support/needs/:id/thank-you', async (c) => {
  const auth = guard(c);
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ text: z.string().trim().max(600) }));
  await tenant(auth, async (tx) => {
    const n = await loadNeed(tx, id);
    if (input.text) await checkText(tx, { text: input.text }, { studentId: n.scope === 'learner' ? n.studentId : null });
    await tx.query(`update support_needs set thank_you = $2, updated_at = now() where id = $1`, [id, input.text || null]);
    await audit(tx, auth, 'support_need.thanked', 'support_need', id);
  });
  return c.json({ ok: true });
});

supportRoutes.delete('/support/needs/:id', async (c) => {
  const auth = guard(c);
  const id = zUuid.parse(c.req.param('id'));
  await tenant(auth, async (tx) => {
    const n = await loadNeed(tx, id);
    if (n.status !== 'draft' || n.pledgeCount) throw new HttpError(409, 'Only a draft can be deleted. Close this post instead.');
    await tx.query(`delete from support_needs where id = $1`, [id]);
    await audit(tx, auth, 'support_need.deleted', 'support_need', id, { title: n.title });
  });
  return c.json({ ok: true });
});

// ───────────────────────── Pledges
async function loadPledge(tx: Tx, id: string) {
  await needReady(tx);
  const p = (
    await tx.query<any>(
      `select p.id, p.need_id, p.reference, p.name, p.hide_name, p.status, n.scope, n.student_id, n.unit from support_pledges p join support_needs n on n.id = p.need_id where p.id = $1 for update of p`,
      [id],
    )
  ).rows[0];
  if (!p) throw new HttpError(404, 'This offer of help was not found');
  return p;
}

supportRoutes.post('/support/pledges/:id/status', async (c) => {
  const auth = guard(c);
  const id = zUuid.parse(c.req.param('id'));
  const { status } = await body(c, z.object({ status: z.enum(['new', 'contacted', 'cancelled']) }));
  await tenant(auth, async (tx) => {
    const p = await loadPledge(tx, id);
    if (status === 'cancelled' && (await tx.query(`select 1 from support_receipts where pledge_id = $1 limit 1`, [id])).rows.length) throw new HttpError(409, 'Something was already received from this sponsor. Remove that first.');
    await tx.query(`update support_pledges set status = $2 where id = $1`, [id, status]);
    await audit(tx, auth, `support_pledge.${status}`, 'support_pledge', id, { reference: p.reference });
  });
  return c.json({ ok: true });
});

const receiveSchema = z
  .object({
    amount: z.number({ invalid_type_error: 'Enter a number', required_error: 'Enter a number' }).positive('Enter a number above 0').max(100_000_000).optional(),
    on: zDate,
    /** The money is already on the learner's fee account. */
    paymentId: zUuid.nullish(),
    /** Put it on the learner's fee account now, through the ordinary Record payment path. */
    fees: z.object({ method: z.enum(['cash', 'bank', 'cheque', 'mpesa']), reference: zLine(40) }).nullish(),
  })
  .superRefine((v, ctx) => {
    if (!v.paymentId && !v.amount) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['amount'], message: 'Enter a number' });
    if (v.fees && v.fees.method !== 'cash' && !v.fees.reference) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['reference'], message: 'Enter the M-Pesa code, slip or cheque number' });
    if (v.fees?.method === 'mpesa' && v.fees.reference && !/^[A-Z0-9]{8,12}$/i.test(v.fees.reference))
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['reference'], message: 'M-Pesa codes look like TLK4H2J9QX (10 letters and numbers)' });
  });

supportRoutes.post('/support/pledges/:id/receive', async (c) => {
  const auth = guard(c);
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, receiveSchema);
  if (input.on > localDate()) throw new HttpError(422, 'The day cannot be in the future', { on: ['In the future'] });
  if (input.fees && !(can(auth, 'finance.collect') && auth.modules.has('finance'))) throw new HttpError(403, 'Ask the bursar to record this in Fees');
  if (input.paymentId && !can(auth, 'finance.view', 'finance.collect', 'finance.manage')) throw new HttpError(403, 'Ask the bursar to link this payment');
  try {
    const out = await tenant(auth, async (tx) => {
      const p = await loadPledge(tx, id);
      if (p.status === 'cancelled') throw new HttpError(409, 'This offer of help was removed');
      const feesOk = p.scope === 'learner' && p.student_id && p.unit === 'KES';
      let amount = input.amount ?? 0;
      let paymentId: string | null = null;
      let receiptNo: string | null = null;
      if (input.paymentId) {
        const pay = (await tx.query<{ amount: number; receipt_no: string }>(`select amount::float8 as amount, receipt_no from payments where id = $1 and student_id = $2 and status = 'confirmed'`, [input.paymentId, p.student_id])).rows[0];
        if (!feesOk || !pay) throw new HttpError(422, 'That payment is not on this learner’s fee account', { paymentId: ['Choose another'] });
        paymentId = input.paymentId;
        receiptNo = pay.receipt_no;
        amount = pay.amount;
      } else if (input.fees) {
        if (!feesOk) throw new HttpError(422, 'Only money for a learner goes on a fee account');
        const reference = input.fees.reference ? (input.fees.method === 'mpesa' ? input.fees.reference.toUpperCase() : input.fees.reference) : null;
        // The family gets the ordinary receipt message, so a sponsor who asked to stay unknown stays unknown there too.
        const r = await recordManualPayment(
          tx, auth,
          { studentId: p.student_id, amount, method: input.fees.method, reference, paidOn: input.on, payerName: p.hide_name ? 'A sponsor' : p.name, note: `Sponsor, ${p.reference}` },
          { pledge: p.reference },
        );
        paymentId = r.id;
        receiptNo = r.receiptNo;
      }
      await tx.query(`insert into support_receipts (institution_id, need_id, pledge_id, amount, received_on, payment_id, recorded_by) values ($1,$2,$3,$4,$5,$6,$7)`, [auth.institutionId, p.need_id, id, amount, input.on, paymentId, auth.user.id]);
      await tx.query(`update support_pledges set status = 'contacted' where id = $1`, [id]);
      await audit(tx, auth, 'support_pledge.received', 'support_pledge', id, { reference: p.reference, amount, receiptNo });
      return { ok: true, amount, receiptNo };
    });
    return c.json(out, 201);
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'That payment is already recorded. Nothing was saved twice.', { reference: ['Already recorded'] });
    throw e;
  }
});

/** Takes back "received". A payment on the fee account stays there: it is corrected in Fees. */
supportRoutes.delete('/support/receipts/:id', async (c) => {
  const auth = guard(c);
  const id = zUuid.parse(c.req.param('id'));
  await tenant(auth, async (tx) => {
    await needReady(tx);
    const r = (await tx.query<any>(`delete from support_receipts where id = $1 returning pledge_id, amount::float8 as amount, payment_id`, [id])).rows[0];
    if (!r) throw new HttpError(404, 'Not found');
    await audit(tx, auth, 'support_pledge.receipt_removed', 'support_pledge', r.pledge_id, { amount: r.amount, paymentId: r.payment_id });
  });
  return c.json({ ok: true });
});
