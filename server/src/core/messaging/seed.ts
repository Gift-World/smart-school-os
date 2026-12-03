import type { DemoSeed } from '../db/seed-context.js';
import type { Tx } from '../db/client.js';
import { firstName, joinNames, renderSms, shortSchool, SMS_TEMPLATES } from './templates.js';

/** Demo subscription prices (KES). Platform data: inserted only when no prices exist yet. */
const DEMO_PRICES: [plan: string, model: string, amount: number | null][] = [
  ['starter', 'termly', 15000],
  ['starter', 'per_learner_term', 60],
  ['growth', 'termly', 45000],
  ['growth', 'per_learner_term', 150],
  ['professional', 'termly', 95000],
  ['professional', 'per_learner_term', 250],
  ['enterprise', 'quote', null],
];

async function seedPlanPrices(tx: Tx) {
  if ((await tx.query(`select 1 from plan_prices limit 1`)).rows.length) return;
  for (const [code, model, amount] of DEMO_PRICES)
    await tx.query(`insert into plan_prices (plan_id, billing_model, currency, amount) select id, $2, 'KES', $3 from plans where code = $1`, [code, model, amount]);
}

/**
 * A realistic outbox for a sample school over the past school days: absence alerts (not at a
 * university, where students are adults), a parents' day reminder, a few fee reminders and one
 * failed message. Nothing here was ever sent: every row
 * is "simulated" or "failed". Deterministic (no shared PRNG draws, so later seeds are unaffected).
 */
export const seedMessaging: DemoSeed = async (tx, ctx) => {
  await seedPlanPrices(tx);
  const A = ctx.institutionId;
  const inst = (await tx.query<{ name: string; timezone: string; locale: string }>(`select name, timezone, locale from institutions where id = $1`, [A])).rows[0];
  const school = shortSchool(inst.name);
  const at = (date: string, hhmm: string) => `${date} ${hhmm}:00`;
  const rows: unknown[][] = [];
  const add = (r: { to: string; name: string; userId?: string | null; template: string; body: string; status?: 'simulated' | 'failed'; error?: string | null; entity?: string | null; entityId?: string | null; by?: string | null; when: string }) =>
    rows.push([A, 'sms', r.to, r.name, r.userId ?? null, r.template, r.body, r.status ?? 'simulated', 'simulated', r.error ?? null, r.entity ?? null, r.entityId ?? null, r.by ?? null, r.when, r.status === 'failed' ? null : r.when]);

  // Absence alerts for every past absence whose primary guardian consented to SMS.
  const absences = ctx.type === 'university' ? [] : (
    await tx.query<any>(
      `select a.date, s.id as sid, s.first_name, g.full_name, g.phone, g.user_id, a.recorded_by
       from attendance_records a join students s on s.id = a.student_id
       join lateral (select g.* from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = s.id order by sg.is_primary desc limit 1) g on true
       where a.institution_id = $1 and a.status = 'absent' and a.date = any($2::date[])
         and (select c.granted from consents c where c.student_id = s.id and c.guardian_id = g.id and c.purpose = 'sms_notifications' order by c.recorded_at desc limit 1)
       order by a.date, s.first_name`,
      [A, ctx.pastDays],
    )
  ).rows;
  absences.forEach((r, i) => {
    const d = new Date(r.date + 'T12:00:00Z');
    const day = new Intl.DateTimeFormat(inst.locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(d);
    add({
      to: r.phone,
      name: r.full_name,
      userId: r.user_id,
      template: 'absence_alert',
      body: renderSms(`Dear {guardian}, {learner} was marked absent at {school} today (${day}). Please call the school if unexpected.`, { guardian: firstName(r.full_name), learner: r.first_name, school }),
      entity: 'absence_alert',
      entityId: `${r.sid}:${r.date}`,
      by: r.recorded_by,
      when: at(r.date, `08:${String(10 + (i % 40)).padStart(2, '0')}`),
    });
  });

  // One guardian list (siblings grouped, latest SMS consent) reused below.
  const guardians = (
    await tx.query<any>(
      `select g.id, g.full_name, g.phone, g.user_id, array_agg(distinct s.first_name order by s.first_name) as learners
       from guardians g join student_guardians sg on sg.guardian_id = g.id join students s on s.id = sg.student_id and s.status = 'active'
       where g.institution_id = $1
         and (select c.granted from consents c where c.guardian_id = g.id and c.purpose = 'sms_notifications' order by c.recorded_at desc limit 1)
       group by g.id order by g.full_name`,
      [A],
    )
  ).rows;

  // Parents' day reminder to all consenting parents, three school days ago.
  const pdDay = ctx.pastDays.at(-3) ?? ctx.today;
  const meeting = SMS_TEMPLATES.find((t) => t.key === 'meeting_reminder')!.body;
  const batchId = '00000000-0000-4000-8000-0000000000a1';
  guardians.forEach((g, i) =>
    add({
      to: g.phone,
      name: g.full_name,
      userId: g.user_id,
      template: 'meeting_reminder',
      body: renderSms(meeting, { guardian: firstName(g.full_name), learner: joinNames(g.learners), school }),
      entity: 'message_batch',
      entityId: batchId,
      by: ctx.users.principal,
      when: at(pdDay, `16:${String(i % 60).padStart(2, '0')}`),
    }),
  );

  // A handful of fee reminders from the bursar, one of which failed.
  const feeDay = ctx.pastDays.at(-6) ?? ctx.today;
  const fee = SMS_TEMPLATES.find((t) => t.key === 'fee_reminder')!.body;
  const feeBatch = '00000000-0000-4000-8000-0000000000a2';
  const step = Math.max(1, Math.floor(guardians.length / 6));
  for (let k = 0; k < 6 && k * step < guardians.length; k++) {
    const g = guardians[k * step + 1] ?? guardians[k * step];
    const failed = k === 3;
    add({
      to: g.phone,
      name: g.full_name,
      userId: g.user_id,
      template: 'fee_reminder',
      body: renderSms(fee, { guardian: firstName(g.full_name), learner: joinNames(g.learners), school }),
      status: failed ? 'failed' : 'simulated',
      error: failed ? 'Phone switched off or out of coverage. Try again later.' : null,
      entity: 'message_batch',
      entityId: feeBatch,
      by: ctx.users.bursar,
      when: at(feeDay, `10:${String(5 + k * 3).padStart(2, '0')}`),
    });
  }

  for (let i = 0; i < rows.length; i += 300) {
    const chunk = rows.slice(i, i + 300);
    const params: unknown[] = [];
    const values = chunk
      .map((r) => {
        const ph = r.map((v) => (params.push(v), `$${params.length}`));
        // created_at / sent_at are school-local wall-clock times.
        ph[13] = `(${ph[13]}::timestamp at time zone '${inst.timezone.replace(/'/g, '')}')`;
        ph[14] = `(${ph[14]}::timestamp at time zone '${inst.timezone.replace(/'/g, '')}')`;
        return `(${ph.join(',')})`;
      })
      .join(',');
    await tx.query(
      `insert into notifications (institution_id, channel, to_address, to_name, to_user_id, template, body, status, provider, error, entity, entity_id, created_by, created_at, sent_at) values ${values}`,
      params,
    );
  }
};
