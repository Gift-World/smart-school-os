import type { Tx } from '../../core/db/client.js';
import type { TenantAuth } from '../../core/identity/context.js';
import { queueMessage } from '../../core/messaging/outbox.js';
import { renderSms, shortSchool } from '../../core/messaging/templates.js';

export interface GuardianSms {
  studentId: string;
  /** Outbox template key, e.g. "transport_boarded". */
  template: string;
  /** Dedupe key: one SMS per entity + entityId, ever. */
  entity: string;
  entityId: string;
  /** Body with {learner} and {school} merge fields. */
  text: string;
}

/**
 * Sends one SMS to the learner's primary guardian (who receives notifications), only when the
 * school's plan includes messaging and the guardian's latest `sms_notifications` consent for this
 * learner is "yes". Never sends twice for the same entity + entityId.
 */
export async function notifyGuardian(tx: Tx, auth: TenantAuth, m: GuardianSms): Promise<{ queued: boolean; reason?: string; to?: string }> {
  if (!auth.modules.has('communication')) return { queued: false, reason: 'not_in_plan' };
  const sent = await tx.query(`select 1 from notifications where entity = $1 and entity_id = $2 limit 1`, [m.entity, m.entityId]);
  if (sent.rows.length) return { queued: false, reason: 'already_sent' };
  const r = (
    await tx.query<any>(
      `select s.first_name, i.name as school, g.id as guardian_id, g.full_name, g.phone, g.user_id,
         (select c.granted from consents c where c.student_id = s.id and c.guardian_id = g.id and c.purpose = 'sms_notifications' order by c.recorded_at desc limit 1) as consent
       from students s join institutions i on i.id = s.institution_id
       left join lateral (
         select g.* from student_guardians sg join guardians g on g.id = sg.guardian_id
         where sg.student_id = s.id and sg.receives_notifications order by sg.is_primary desc, g.created_at limit 1
       ) g on true
       where s.id = $1`,
      [m.studentId],
    )
  ).rows[0];
  if (!r) return { queued: false, reason: 'not_found' };
  if (!r.guardian_id || !r.phone) return { queued: false, reason: 'no_guardian_phone' };
  if (r.consent !== true) return { queued: false, reason: 'no_consent' };
  await queueMessage(tx, {
    institutionId: auth.institutionId,
    to: r.phone,
    toName: r.full_name,
    toUserId: r.user_id,
    template: m.template,
    body: renderSms(m.text, { learner: r.first_name, school: shortSchool(r.school) }),
    entity: m.entity,
    entityId: m.entityId,
    createdBy: auth.user.id,
  });
  return { queued: true, to: r.full_name };
}
