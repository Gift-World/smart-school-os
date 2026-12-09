import { Hono } from 'hono';
import { z } from 'zod';
import { requirePerm, requireModule, tenant, audit, can, type Env, type TenantAuth } from '../identity/context.js';
import { body, query, HttpError, zDate, zUuid } from '../lib/http.js';
import { addDays, localDate } from '../lib/time.js';
import type { Tx } from '../db/client.js';
import { emailLayout, queueMessage, retryMessage, smsProvider } from './outbox.js';
import { normalizePhone } from '../locale/countries.js';
import { SMS_TEMPLATES, firstName, joinNames, renderSms, shortSchool, smsSegments, templateName } from './templates.js';

export const messagingRoutes = new Hono<Env>();

function guard(c: Parameters<typeof requirePerm>[0], ...perms: Parameters<typeof requirePerm>[1][]) {
  const auth = requirePerm(c, ...perms);
  requireModule(auth, 'communication');
  return auth;
}

async function costPerSegment(tx: Tx) {
  return Number((await tx.query<{ cost_per_segment: number }>(`select cost_per_segment from messaging_settings limit 1`)).rows[0]?.cost_per_segment ?? 1);
}

function providerInfo() {
  const p = smsProvider();
  return {
    key: p,
    live: p === 'africastalking',
    label: p === 'africastalking' ? "Africa's Talking (live)" : 'Simulated',
    description: p === 'africastalking' ? "Messages are sent to phones through Africa's Talking and each SMS is charged." : 'Messages are recorded here but not sent. Connect an SMS provider to deliver them.',
  };
}

// ───── Meta: provider, templates, classes and levels for compose
messagingRoutes.get('/messages/meta', async (c) => {
  const auth = guard(c, 'messages.view', 'messages.send');
  const data = await tenant(auth, async (tx) => ({
    provider: providerInfo(),
    costPerSegment: await costPerSegment(tx),
    currency: auth.locale.currency,
    canSend: can(auth, 'messages.send'),
    school: shortSchool((await tx.query<{ name: string }>(`select name from institutions where id = $1`, [auth.institutionId])).rows[0]?.name ?? ''),
    templates: SMS_TEMPLATES,
    templateFilters: (await tx.query<{ template: string }>(`select distinct template from notifications order by template`)).rows.map((r) => ({ key: r.template, name: templateName(r.template) })),
    classes: (
      await tx.query(
        `select c.id, c.name, c.level_id as "levelId", (select count(*) from students s where s.class_id = c.id and s.status = 'active')::int as learners
         from classes c join levels l on l.id = c.level_id order by l.sort_order, c.name`,
      )
    ).rows,
    levels: (
      await tx.query(
        `select l.id, l.name, (select count(*) from students s join classes c on c.id = s.class_id where c.level_id = l.id and s.status = 'active')::int as learners
         from levels l where exists (select 1 from classes c where c.level_id = l.id) order by l.sort_order`,
      )
    ).rows,
  }));
  return c.json(data);
});

messagingRoutes.put('/messages/settings', async (c) => {
  const auth = guard(c, 'messages.send');
  const input = await body(c, z.object({ costPerSegment: z.number().min(0, 'Enter zero or more').max(100, 'That looks too high') }));
  await tenant(auth, async (tx) => {
    await tx.query(
      `insert into messaging_settings (institution_id, cost_per_segment, updated_by) values ($1,$2,$3)
       on conflict (institution_id) do update set cost_per_segment = excluded.cost_per_segment, updated_by = excluded.updated_by, updated_at = now()`,
      [auth.institutionId, input.costPerSegment, auth.user.id],
    );
    await audit(tx, auth, 'messages.settings_updated', 'messaging_settings', auth.institutionId, input);
  });
  return c.json({ ok: true });
});

// ───── Outbox
const listQuery = z.object({
  status: z.enum(['queued', 'sent', 'delivered', 'failed', 'simulated', 'skipped']).optional(),
  template: z.string().trim().max(60).optional(),
  from: zDate.optional(),
  to: zDate.optional(),
  q: z.string().trim().max(60).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
});

messagingRoutes.get('/messages', async (c) => {
  const auth = guard(c, 'messages.view', 'messages.send');
  const q = query(c, listQuery);
  const pageSize = 50;
  const data = await tenant(auth, async (tx) => {
    const tzName = (await tx.query<{ timezone: string }>(`select timezone from institutions where id = $1`, [auth.institutionId])).rows[0]?.timezone ?? 'Africa/Nairobi';
    const params: unknown[] = [];
    const where: string[] = [];
    const add = (sql: string, v: unknown) => {
      params.push(v);
      where.push(sql.replaceAll('$?', `$${params.length}`));
    };
    if (q.status) add(`n.status = $?`, q.status);
    if (q.template) add(`n.template = $?`, q.template);
    for (const [op, v] of [['>=', q.from], ['<=', q.to]] as const) {
      if (!v) continue;
      params.push(tzName, v);
      where.push(`(n.created_at at time zone $${params.length - 1})::date ${op} $${params.length}::date`);
    }
    if (q.q) add(`(lower(coalesce(n.to_name,'')) like $? or n.to_address like $?)`, `%${q.q.toLowerCase()}%`);
    const w = where.length ? `where ${where.join(' and ')}` : '';
    const total = (await tx.query<{ n: number }>(`select count(*)::int as n from notifications n ${w}`, params)).rows[0].n;
    const rows = (
      await tx.query<any>(
        `select n.id, n.channel, n.to_address as "to", n.to_name as "toName", n.template, n.body, n.status, n.provider, n.error,
           n.entity, n.created_at as "createdAt", n.sent_at as "sentAt", u.full_name as "createdBy"
         from notifications n left join users u on u.id = n.created_by ${w}
         order by n.created_at desc, n.id limit ${pageSize} offset ${(q.page - 1) * pageSize}`,
        params,
      )
    ).rows;
    return { total, page: q.page, pageSize, rows: rows.map((r) => ({ ...r, templateName: templateName(r.template), segments: smsSegments(r.body).segments })) };
  });
  return c.json(data);
});

messagingRoutes.get('/messages/stats', async (c) => {
  const auth = guard(c, 'messages.view', 'messages.send');
  const since = addDays(localDate(), -6);
  const data = await tenant(auth, async (tx) => {
    const tzName = (await tx.query<{ timezone: string }>(`select timezone from institutions where id = $1`, [auth.institutionId])).rows[0]?.timezone ?? 'Africa/Nairobi';
    const r = (
      await tx.query<any>(
        `select count(*) filter (where status in ('sent','delivered'))::int as sent,
           count(*) filter (where status = 'simulated')::int as simulated,
           count(*) filter (where status = 'failed')::int as failed,
           count(*) filter (where status = 'queued')::int as queued,
           count(*)::int as total
         from notifications where (created_at at time zone $1)::date >= $2`,
        [tzName, since],
      )
    ).rows[0];
    const failedAll = (await tx.query<{ n: number }>(`select count(*)::int as n from notifications where status = 'failed'`)).rows[0].n;
    return { since, ...r, failedAll };
  });
  return c.json(data);
});

messagingRoutes.post('/messages/:id/retry', async (c) => {
  const auth = guard(c, 'messages.send');
  const id = zUuid.parse(c.req.param('id'));
  await tenant(auth, async (tx) => {
    if (!(await retryMessage(tx, id))) throw new HttpError(409, 'Only failed messages can be retried');
    await audit(tx, auth, 'message.retried', 'notification', id);
  });
  return c.json({ ok: true, provider: smsProvider() });
});

// ───── Compose
const audienceSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('parents_all') }),
  z.object({ type: z.literal('parents_classes'), classIds: z.array(zUuid).min(1, 'Choose at least one class').max(100) }),
  z.object({ type: z.literal('parents_levels'), levelIds: z.array(zUuid).min(1, 'Choose at least one grade').max(50) }),
  z.object({ type: z.literal('staff_all') }),
  z.object({
    type: z.literal('people'),
    guardianIds: z.array(zUuid).max(200).default([]),
    staffIds: z.array(zUuid).max(200).default([]),
    // Typed in by hand: someone who is not on the system (yet), or a number/address to use just this once.
    numbers: z.array(z.string().trim().min(5).max(40)).max(50).default([]),
    emails: z.array(z.string().trim().toLowerCase().email('Check the email address').max(200)).max(50).default([]),
  }),
]);
type Audience = z.infer<typeof audienceSchema>;

const composeSchema = z.object({
  audience: audienceSchema,
  template: z.string().trim().max(60).default('general_notice'),
  body: z.string().trim().min(5, 'Write the message').max(918, 'Keep the message to 6 SMS (918 characters) or fewer'),
});

interface Recipient {
  kind: 'guardian' | 'staff' | 'number' | 'email';
  email?: string;
  id: string;
  name: string;
  phone: string | null;
  userId: string | null;
  learners: string[];
  consent: boolean | null;
}

/**
 * Resolves an audience into one recipient per guardian (siblings share one message) or per
 * staff member, with the guardian's latest SMS consent.
 */
async function resolveRecipients(tx: Tx, a: Audience, country: string): Promise<Recipient[]> {
  const out: Recipient[] = [];
  const guardians = async (studentWhere: string, params: unknown[], guardianFilter = '') => {
    const rows = (
      await tx.query<any>(
        `select g.id, g.full_name as name, g.phone, g.user_id as "userId",
           array_agg(distinct s.first_name order by s.first_name) as learners,
           (select c.granted from consents c where c.guardian_id = g.id and c.purpose = 'sms_notifications' order by c.recorded_at desc limit 1) as consent
         from guardians g
         join student_guardians sg on sg.guardian_id = g.id and sg.receives_notifications
         join students s on s.id = sg.student_id and s.status = 'active'
         where ${studentWhere} ${guardianFilter}
         group by g.id order by g.full_name`,
        params,
      )
    ).rows;
    for (const r of rows) out.push({ kind: 'guardian', id: r.id, name: r.name, phone: r.phone, userId: r.userId, learners: r.learners, consent: r.consent });
  };
  const staff = async (where: string, params: unknown[]) => {
    const rows = (await tx.query<any>(`select id, full_name as name, phone, user_id as "userId" from staff where status <> 'exited' and ${where} order by full_name`, params)).rows;
    for (const r of rows) out.push({ kind: 'staff', id: r.id, name: r.name, phone: r.phone, userId: r.userId, learners: [], consent: null });
  };
  switch (a.type) {
    case 'parents_all':
      await guardians('true', []);
      break;
    case 'parents_classes':
      await guardians('s.class_id = any($1::uuid[])', [a.classIds]);
      break;
    case 'parents_levels':
      await guardians('s.class_id in (select id from classes where level_id = any($1::uuid[]))', [a.levelIds]);
      break;
    case 'staff_all':
      await staff('true', []);
      break;
    case 'people':
      if (a.guardianIds.length) await guardians('true', [a.guardianIds], 'and g.id = any($1::uuid[])');
      if (a.staffIds.length) await staff('id = any($1::uuid[])', [a.staffIds]);
      for (const raw of a.numbers) {
        const phone = normalizePhone(raw, country);
        if (!phone) throw new HttpError(422, `Check the phone number ${raw}`, { audience: [`Check the phone number ${raw}`] });
        out.push({ kind: 'number', id: phone, name: raw, phone, userId: null, learners: [], consent: null });
      }
      for (const email of a.emails) out.push({ kind: 'email', id: email, name: email, phone: null, email, userId: null, learners: [], consent: null });
      if (!out.length && !a.guardianIds.length && !a.staffIds.length && !a.numbers.length && !a.emails.length)
        throw new HttpError(422, 'Choose at least one person or type a number', { audience: ['Choose at least one person or type a number'] });
      break;
  }
  return out;
}

async function plan(tx: Tx, auth: TenantAuth, input: z.infer<typeof composeSchema>) {
  const school = shortSchool((await tx.query<{ name: string }>(`select name from institutions where id = $1`, [auth.institutionId])).rows[0]?.name ?? '');
  const recipients = await resolveRecipients(tx, input.audience, auth.locale.country);
  const send: (Recipient & { body: string })[] = [];
  const skipped = { noConsent: 0, noPhone: 0, duplicatePhone: 0 };
  const skippedPeople: { name: string; reason: string }[] = [];
  const phones = new Set<string>();
  for (const r of recipients) {
    if (r.kind === 'email') {
      if (!phones.has(r.email!)) send.push({ ...r, body: renderSms(input.body, { guardian: '', learner: '', school }) });
      phones.add(r.email!);
      continue;
    }
    if (r.kind === 'guardian' && r.consent !== true) {
      skipped.noConsent++;
      skippedPeople.push({ name: r.name, reason: 'No SMS consent' });
      continue;
    }
    if (!r.phone) {
      skipped.noPhone++;
      skippedPeople.push({ name: r.name, reason: 'No phone number' });
      continue;
    }
    if (phones.has(r.phone)) {
      skipped.duplicatePhone++;
      continue;
    }
    phones.add(r.phone);
    // A typed number has no name: {guardian} becomes the generic "Parent".
    const body = r.kind === 'number' ? renderSms(input.body, { guardian: '', learner: '', school }) : renderSms(input.body, { guardian: firstName(r.name), learner: joinNames(r.learners), school });
    send.push({ ...r, body });
  }
  const cost = await costPerSegment(tx);
  const segments = send.reduce((n, r) => n + (r.kind === 'email' ? 0 : smsSegments(r.body).segments), 0);
  const emails = send.filter((r) => r.kind === 'email').length;
  return {
    send,
    summary: {
      recipients: send.length,
      emails,
      skipped: skipped.noConsent + skipped.noPhone + skipped.duplicatePhone,
      skippedBreakdown: skipped,
      skippedPeople: skippedPeople.slice(0, 50),
      segments,
      estimatedCost: Math.round(segments * cost * 100) / 100,
      costPerSegment: cost,
      currency: auth.locale.currency,
      provider: providerInfo(),
      sample: send.slice(0, 25).map((r) => ({ name: r.name, phone: r.phone ?? r.email, kind: r.kind, learners: r.learners, body: r.body, ...smsSegments(r.body) })),
    },
  };
}

messagingRoutes.post('/messages/preview', async (c) => {
  const auth = guard(c, 'messages.send');
  const input = await body(c, composeSchema);
  const out = await tenant(auth, async (tx) => (await plan(tx, auth, input)).summary);
  return c.json(out);
});

messagingRoutes.post('/messages/send', async (c) => {
  const auth = guard(c, 'messages.send');
  const input = await body(c, composeSchema);
  const out = await tenant(auth, async (tx) => {
    const p = await plan(tx, auth, input);
    if (!p.send.length) throw new HttpError(422, 'Nobody in this audience can receive SMS. Check consent and phone numbers.');
    const batchId = crypto.randomUUID();
    const schoolName = (await tx.query<{ name: string }>(`select name from institutions where id = $1`, [auth.institutionId])).rows[0]?.name ?? 'Your school';
    for (const r of p.send) {
      if (r.kind === 'email') {
        const mail = emailLayout({ heading: `A message from ${schoolName}`, paragraphs: r.body.split(/\n+/), from: schoolName });
        await queueMessage(tx, {
          institutionId: auth.institutionId,
          channel: 'email',
          to: r.email!,
          toName: null,
          template: input.template,
          body: r.body,
          subject: `A message from ${schoolName}`,
          html: mail.html,
          entity: 'message_batch',
          entityId: batchId,
          createdBy: auth.user.id,
        });
        continue;
      }
      await queueMessage(tx, {
        institutionId: auth.institutionId,
        to: r.phone!,
        toName: r.name,
        toUserId: r.userId,
        template: input.template,
        body: r.body,
        entity: 'message_batch',
        entityId: batchId,
        createdBy: auth.user.id,
      });
    }
    await audit(tx, auth, 'messages.sent', 'message_batch', batchId, {
      audience: input.audience.type,
      template: input.template,
      recipients: p.send.length,
      skipped: p.summary.skipped,
      segments: p.summary.segments,
      provider: smsProvider(),
    });
    const { sample: _s, skippedPeople: _p, ...summary } = p.summary;
    return { batchId, queued: p.send.length, ...summary };
  });
  return c.json(out, 201);
});

// ───── Find specific people (guardians and staff) for compose
messagingRoutes.get('/messages/people', async (c) => {
  const auth = guard(c, 'messages.send');
  const { q } = query(c, z.object({ q: z.string().trim().min(2).max(60) }));
  const like = `%${q.toLowerCase()}%`;
  const data = await tenant(auth, async (tx) => {
    const guardians = (
      await tx.query<any>(
        `select g.id, g.full_name as name, g.phone, 'guardian' as kind,
           (select string_agg(s.first_name || ' (' || coalesce(c.name, 'no class') || ')', ', ') from student_guardians sg join students s on s.id = sg.student_id left join classes c on c.id = s.class_id where sg.guardian_id = g.id and s.status = 'active') as detail,
           (select c.granted from consents c where c.guardian_id = g.id and c.purpose = 'sms_notifications' order by c.recorded_at desc limit 1) as consent
         from guardians g
         where lower(g.full_name) like $1 or g.phone like $1
            or exists (select 1 from student_guardians sg join students s on s.id = sg.student_id where sg.guardian_id = g.id and lower(s.first_name || ' ' || s.last_name) like $1)
         order by g.full_name limit 15`,
        [like],
      )
    ).rows;
    const staff = (
      await tx.query<any>(
        `select id, full_name as name, phone, 'staff' as kind, job_title as detail, null::boolean as consent from staff
         where status <> 'exited' and (lower(full_name) like $1 or coalesce(phone,'') like $1) order by full_name limit 10`,
        [like],
      )
    ).rows;
    return [...guardians, ...staff];
  });
  return c.json(data);
});
