import { Hono } from 'hono';
import { z } from 'zod';
import { requireAuth, requirePerm, tenant, audit, can, myStaffId, type Env, type TenantAuth } from '../../core/identity/context.js';
import { body, query, HttpError, zDate, zUuid } from '../../core/lib/http.js';
import { localDate, localMinutes } from '../../core/lib/time.js';
import { queueMessage } from '../../core/messaging/outbox.js';
import { notifyGuardian } from '../../operations/campus/notify.js';
import type { Tx } from '../../core/db/client.js';

/**
 * Parent & learner portal: one request for "my child's day" plus the two-way channel between
 * home and school ("Tell the school" notes and the teacher's reply) and consent settings.
 */
export const portalRoutes = new Hono<Env>();

type Relation = { kind: 'guardian'; guardianId: string } | { kind: 'self' };

/** Is the signed-in user this learner's guardian, or the learner? Otherwise 404 (no leaks). */
async function relationTo(tx: Tx, auth: TenantAuth, studentId: string): Promise<Relation> {
  if (can(auth, 'children.view')) {
    const g = (
      await tx.query<{ id: string }>(
        `select g.id from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = $1 and g.user_id = $2 limit 1`,
        [studentId, auth.user.id],
      )
    ).rows[0];
    if (g) return { kind: 'guardian', guardianId: g.id };
  }
  if (can(auth, 'self.view')) {
    const s = (await tx.query('select 1 from students where id = $1 and user_id = $2', [studentId, auth.user.id])).rows[0];
    if (s) return { kind: 'self' };
  }
  throw new HttpError(404, 'Learner not found');
}

const weekdayOf = (date: string) => ((new Date(date + 'T00:00:00Z').getUTCDay() + 6) % 7) + 1; // Mon=1 … Sun=7

// ───── My child's day (or my own day, for a learner)
portalRoutes.get('/portal/child/:id', async (c) => {
  const auth = requireAuth(c) as TenantAuth;
  if (!auth.institutionId) throw new HttpError(403, 'No active institution');
  const id = zUuid.parse(c.req.param('id'));
  const today = localDate();
  const weekday = weekdayOf(today);
  const data = await tenant(auth, async (tx) => {
    const rel = await relationTo(tx, auth, id);
    const s = (
      await tx.query<any>(
        `select s.id, s.first_name as "firstName", s.class_id as "classId", c.name as "className",
           t.full_name as "classTeacher", t.phone as "classTeacherPhone", t.email as "classTeacherEmail",
           i.name as "school", i.phone as "schoolPhone", i.email as "schoolEmail"
         from students s left join classes c on c.id = s.class_id left join staff t on t.id = c.class_teacher_id
         join institutions i on i.id = s.institution_id where s.id = $1`,
        [id],
      )
    ).rows[0];
    const [lessons, menu, results, notes, consents, pickup, alerts, nextEvent] = await Promise.all([
      weekday <= 5 && s.classId
        ? tx
            .query(
              `select bp.name as period, to_char(bp.starts_at, 'HH24:MI') as "startsAt", to_char(bp.ends_at, 'HH24:MI') as "endsAt",
                 sub.name as subject, coalesce(cov.full_name, st.full_name) as teacher, cov.full_name is not null as "isCover", ts.room
               from timetable_slots ts join bell_periods bp on bp.id = ts.period_id join subjects sub on sub.id = ts.subject_id
               left join staff st on st.id = ts.teacher_id
               left join lesson_covers lc on lc.slot_id = ts.id and lc.date = $3
               left join staff cov on cov.id = lc.cover_teacher_id
               where ts.class_id = $1 and ts.weekday = $2 order by bp.sort_order`,
              [s.classId, weekday, today],
            )
            .then((r) => r.rows)
        : Promise.resolve([]),
      tx.query(`select meal, dish from meal_menu where weekday = $1 order by array_position(array['breakfast','tea','lunch','supper'], meal)`, [weekday]).then((r) => r.rows),
      tx
        .query(
          `select a.title, a.kind, a.assessed_on as "date", sub.name as subject, r.level_code as level, r.score, a.max_score as "maxScore", r.comment
           from assessment_results r join assessments a on a.id = r.assessment_id join subjects sub on sub.id = a.subject_id
           where r.student_id = $1 order by a.assessed_on desc, r.recorded_at desc limit 6`,
          [id],
        )
        .then((r) => r.rows),
      tx
        .query(
          `select n.id, n.kind, n.for_date as "forDate", n.body, n.status, n.reply, n.created_at as "createdAt", n.replied_at as "repliedAt",
             u.full_name as "repliedBy"
           from parent_notes n left join users u on u.id = n.replied_by where n.student_id = $1 order by n.created_at desc limit 8`,
          [id],
        )
        .then((r) => r.rows),
      rel.kind === 'guardian'
        ? tx
            .query(
              `select distinct on (purpose) purpose, granted, recorded_at as "recordedAt" from consents
               where student_id = $1 and guardian_id = $2 order by purpose, recorded_at desc`,
              [id, rel.guardianId],
            )
            .then((r) => r.rows)
        : Promise.resolve([]),
      tx
        .query(
          `select g.full_name as name, g.relationship, sg.can_pickup as "canPickup", sg.is_primary as "isPrimary"
           from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = $1 order by sg.is_primary desc`,
          [id],
        )
        .then((r) => r.rows),
      rel.kind === 'guardian'
        ? tx
            .query(
              `select n.template, n.body, n.status, n.created_at as "createdAt" from notifications n
               join guardians g on g.id = $1 where n.to_address = g.phone and n.channel = 'sms' order by n.created_at desc limit 5`,
              [rel.guardianId],
            )
            .then((r) => r.rows)
        : Promise.resolve([]),
      tx
        .query(
          `select title, kind, starts_on as "startsOn" from calendar_events
           where starts_on >= $1 and (audience in ('everyone','parents','learners') or ($2::uuid = any(class_ids))) order by starts_on limit 1`,
          [today, s.classId],
        )
        .then((r) => r.rows[0] ?? null)
        .catch(() => null),
    ]);
    return { relation: rel.kind, today, nowMinutes: localMinutes(), child: s, lessons, menu, results, notes, consents, pickup, alerts, nextEvent };
  });
  return c.json(data);
});

// ───── Tell the school (guardian → class teacher)
const NOTE_LABEL: Record<string, string> = { absence: 'will be absent', late: 'will arrive late', early_pickup: 'will be picked up early', message: 'message' };

portalRoutes.post('/portal/child/:id/notes', async (c) => {
  const auth = requirePerm(c, 'children.view');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(
    c,
    z.object({
      kind: z.enum(['absence', 'late', 'early_pickup', 'message']),
      forDate: zDate.optional(),
      body: z.string().trim().min(2, 'Write a short note').max(1000),
    }),
  );
  const r = await tenant(auth, async (tx) => {
    const rel = await relationTo(tx, auth, id);
    if (rel.kind !== 'guardian') throw new HttpError(403, 'Only a parent or guardian can send this');
    const forDate = input.kind === 'message' ? null : (input.forDate ?? localDate());
    const n = (
      await tx.query<{ id: string }>(
        `insert into parent_notes (institution_id, student_id, guardian_id, author_user_id, kind, for_date, body) values ($1,$2,$3,$4,$5,$6,$7) returning id`,
        [auth.institutionId, id, rel.guardianId, auth.user.id, input.kind, forDate, input.body],
      )
    ).rows[0];
    // Let the class teacher know straight away (staff SMS; recorded in the outbox).
    const t = (
      await tx.query<any>(
        `select s.first_name || ' ' || s.last_name as learner, c.name as class, st.full_name, st.phone, st.user_id
         from students s left join classes c on c.id = s.class_id left join staff st on st.id = c.class_teacher_id where s.id = $1`,
        [id],
      )
    ).rows[0];
    if (t?.phone)
      await queueMessage(tx, {
        institutionId: auth.institutionId,
        to: t.phone,
        toName: t.full_name,
        toUserId: t.user_id,
        template: 'parent_note',
        body: `Owlbrain: ${auth.user.fullName} (parent of ${t.learner}, ${t.class}): ${input.kind === 'message' ? '' : `${t.learner.split(' ')[0]} ${NOTE_LABEL[input.kind]}${forDate ? ` on ${forDate}` : ''}. `}${input.body}`.slice(0, 480),
        entity: 'parent_note',
        entityId: n.id,
        createdBy: auth.user.id,
      });
    await audit(tx, auth, 'portal.note_sent', 'student', id, { kind: input.kind });
    return { id: n.id, teacher: t?.full_name ?? null };
  });
  return c.json(r, 201);
});

// ───── Consent settings (guardian), recorded as new consent rows (Kenya DPA 2019)
portalRoutes.post('/portal/child/:id/consents', async (c) => {
  const auth = requirePerm(c, 'children.view');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ purpose: z.enum(['sms_notifications', 'photos', 'ai_assistance', 'location_attendance']), granted: z.boolean() }));
  await tenant(auth, async (tx) => {
    const rel = await relationTo(tx, auth, id);
    if (rel.kind !== 'guardian') throw new HttpError(403, 'Only a parent or guardian can change consent');
    await tx.query(`insert into consents (institution_id, student_id, guardian_id, purpose, granted, recorded_by) values ($1,$2,$3,$4,$5,$6)`, [
      auth.institutionId, id, rel.guardianId, input.purpose, input.granted, auth.user.id,
    ]);
    await audit(tx, auth, 'portal.consent_changed', 'student', id, input);
  });
  return c.json({ ok: true });
});

// ───── Staff side: notes from parents for the classes I teach (leaders: all)
portalRoutes.get('/portal/notes', async (c) => {
  const auth = requirePerm(c, 'attendance.record', 'attendance.record.any', 'students.view', 'students.view.assigned');
  const q = query(c, z.object({ classId: zUuid.optional(), date: zDate.optional(), status: z.enum(['open', 'all']).default('open') }));
  const rows = await tenant(auth, async (tx) => {
    const all = can(auth, 'students.view', 'attendance.record.any');
    const staffId = all ? null : await myStaffId(tx, auth);
    const params: unknown[] = [];
    const where: string[] = [];
    if (!all) {
      params.push(staffId);
      where.push(`s.class_id in (select id from classes where class_teacher_id = $${params.length} union select class_id from class_subjects where teacher_id = $${params.length})`);
    }
    if (q.classId) { params.push(q.classId); where.push(`s.class_id = $${params.length}`); }
    if (q.date) { params.push(q.date); where.push(`(n.for_date = $${params.length} or (n.for_date is null and n.created_at::date = $${params.length}))`); }
    if (q.status === 'open') where.push(`(n.status <> 'replied' or n.created_at > now() - interval '2 days')`);
    return (
      await tx.query(
        `select n.id, n.kind, n.for_date as "forDate", n.body, n.status, n.reply, n.created_at as "createdAt",
           s.id as "studentId", s.first_name || ' ' || s.last_name as learner, c.name as "className", g.full_name as guardian, g.phone as "guardianPhone"
         from parent_notes n join students s on s.id = n.student_id left join classes c on c.id = s.class_id left join guardians g on g.id = n.guardian_id
         ${where.length ? 'where ' + where.join(' and ') : ''} order by (n.status = 'new') desc, n.created_at desc limit 50`,
        params,
      )
    ).rows;
  });
  return c.json(rows);
});

portalRoutes.post('/portal/notes/:id/reply', async (c) => {
  const auth = requirePerm(c, 'attendance.record', 'attendance.record.any', 'students.view', 'students.view.assigned');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ reply: z.string().trim().max(1000).optional(), seenOnly: z.boolean().default(false) }));
  const r = await tenant(auth, async (tx) => {
    const n = (await tx.query<any>('select id, student_id, kind from parent_notes where id = $1', [id])).rows[0];
    if (!n) throw new HttpError(404, 'Note not found');
    if (input.seenOnly || !input.reply) {
      await tx.query(`update parent_notes set status = case when status = 'new' then 'seen' else status end, seen_at = coalesce(seen_at, now()) where id = $1`, [id]);
      return { sms: null };
    }
    await tx.query(`update parent_notes set status = 'replied', reply = $2, replied_by = $3, replied_at = now(), seen_at = coalesce(seen_at, now()) where id = $1`, [id, input.reply, auth.user.id]);
    const sms = await notifyGuardian(tx, auth, {
      studentId: n.student_id,
      template: 'note_reply',
      text: `${auth.user.fullName.split(' ')[0]} at {school} replied about {learner}: ${input.reply}`.slice(0, 300),
      entity: 'note_reply',
      entityId: `${id}:${Date.now()}`,
    } as any);
    await audit(tx, auth, 'portal.note_replied', 'parent_note', id);
    return { sms };
  });
  return c.json(r);
});
