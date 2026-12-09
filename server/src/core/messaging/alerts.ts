import type { Tx } from '../db/client.js';
import { queueMessage, smsProvider } from './outbox.js';
import { firstName, renderSms, shortSchool } from './templates.js';
import { localDate } from '../lib/time.js';
import { SMS, languagesOf, smsDate } from './lang.js';

export interface AbsenceAlertResult {
  queued: number;
  skipped: number;
  /** Why learners were skipped, e.g. { no_consent: 2, already_alerted: 1 }. */
  reasons: Record<string, number>;
  provider: 'africastalking' | 'simulated';
}

/**
 * Queues one SMS per absent learner to their primary guardian. Respects the guardian's latest
 * `sms_notifications` consent for that learner and never alerts twice for the same learner and date.
 * Runs in the caller's tenant transaction.
 */
export async function queueAbsenceAlerts(
  tx: Tx,
  opts: { institutionId: string; date: string; studentIds: string[]; createdBy: string | null; modules?: Set<string> },
): Promise<AbsenceAlertResult> {
  const reasons: Record<string, number> = {};
  const skip = (why: string, n = 1) => (reasons[why] = (reasons[why] ?? 0) + n);
  const result = (queued: number): AbsenceAlertResult => ({ queued, skipped: Object.values(reasons).reduce((a, b) => a + b, 0), reasons, provider: smsProvider() });
  const ids = [...new Set(opts.studentIds)];
  if (!ids.length) return result(0);
  if (opts.modules && !opts.modules.has('communication')) {
    skip('not_in_plan', ids.length);
    return result(0);
  }
  const inst = (await tx.query<{ name: string; locale: string }>(`select name, locale from institutions where id = $1`, [opts.institutionId])).rows[0];
  const rows = (
    await tx.query<any>(
      `select s.id, s.first_name, g.id as guardian_id, g.full_name as guardian_name, g.phone, g.user_id,
         (select c.granted from consents c where c.student_id = s.id and c.guardian_id = g.id and c.purpose = 'sms_notifications' order by c.recorded_at desc limit 1) as consent,
         exists (select 1 from notifications n where n.entity = 'absence_alert' and n.entity_id = s.id::text || ':' || $2) as alerted
       from students s
       left join lateral (
         select g.* from student_guardians sg join guardians g on g.id = sg.guardian_id
         where sg.student_id = s.id and sg.receives_notifications order by sg.is_primary desc, g.created_at limit 1
       ) g on true
       where s.id = any($1::uuid[])`,
      [ids, opts.date],
    )
  ).rows;
  const today = localDate();
  const langs = await languagesOf(tx, rows.map((r) => r.user_id));
  let queued = 0;
  for (const r of rows) {
    if (r.alerted) skip('already_alerted');
    else if (!r.guardian_id || !r.phone) skip('no_guardian_phone');
    else if (r.consent !== true) skip('no_consent');
    else {
      const lang = langs.get(r.user_id) ?? 'en';
      const body = renderSms(SMS.absence(lang).replace('{when}', smsDate(opts.date, today, lang, inst?.locale)), {
        guardian: firstName(r.guardian_name) || (lang === 'sw' ? 'Mzazi' : ''),
        learner: r.first_name,
        school: shortSchool(inst?.name ?? ''),
      });
      await queueMessage(tx, {
        institutionId: opts.institutionId,
        to: r.phone,
        toName: r.guardian_name,
        toUserId: r.user_id,
        template: 'absence_alert',
        body,
        entity: 'absence_alert',
        entityId: `${r.id}:${opts.date}`,
        createdBy: opts.createdBy,
      });
      queued++;
    }
  }
  return result(queued);
}
