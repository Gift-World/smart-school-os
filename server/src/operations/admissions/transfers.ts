import { randomInt } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import type { Tx } from '../../core/db/client.js';
import { audit, requirePerm, tenant, type Env, type TenantAuth } from '../../core/identity/context.js';
import { sha256 } from '../../core/identity/crypto.js';
import { clientIp, rateLimit } from '../../core/identity/security.js';
import { body, HttpError, zUuid } from '../../core/lib/http.js';
import { localDate } from '../../core/lib/time.js';
import { queueMessage } from '../../core/messaging/outbox.js';
import { fasterReady, needFaster } from './places.js';
import { insertApplication, settingsOf, type ApplicationInput } from './store.js';

/**
 * Moving a learner between two Owlbrain schools.
 *   1. The old school starts it (students.manage) and the parent agrees.
 *   2. The old school makes a code. That freezes a copy of the learner's details; only the code's
 *      hash is stored.
 *   3. The new school enters the code once, within 14 days, and gets an application filled in.
 * Nothing else crosses: the copy has no fees, no discipline or private notes, and health details
 * only when the parent ticked that box. eduos_claim_transfer() is the only door between schools.
 */
const VALID_DAYS = 14;
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I/L
const newCode = () => Array.from({ length: 10 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
const pretty = (code: string) => `${code.slice(0, 5)}-${code.slice(5)}`;
const clean = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '');

export interface Snapshot {
  learner: { firstName: string; lastName: string; otherNames: string | null; gender: 'female' | 'male' | null; dateOfBirth: string | null; upi: string | null };
  className: string | null;
  levelName: string | null;
  guardians: { fullName: string; phone: string; email: string | null; relationship: string; primary: boolean }[];
  results: { period: string; subjects: { subject: string; level: string; average: number | null }[] } | null;
  attendance: { marked: number; present: number; absent: number; late: number; rate: number | null; from: string | null; to: string | null } | null;
  health: { allergies: string[]; conditions: string | null; diet: string; dietNotes: string | null; severe: boolean } | null;
  takenOn: string;
}

async function buildSnapshot(tx: Tx, studentId: string, includeHealth: boolean): Promise<Snapshot> {
  const s = (
    await tx.query<any>(
      `select s.first_name, s.last_name, s.other_names, s.gender, s.date_of_birth, s.upi, c.name as class_name, l.name as level_name
       from students s left join classes c on c.id = s.class_id left join levels l on l.id = c.level_id where s.id = $1`,
      [studentId],
    )
  ).rows[0];
  const guardians = (
    await tx.query<any>(
      `select g.full_name as "fullName", g.phone, g.email, g.relationship, sg.is_primary as "primary" from student_guardians sg join guardians g on g.id = sg.guardian_id
       where sg.student_id = $1 order by sg.is_primary desc, g.created_at limit 4`,
      [studentId],
    )
  ).rows;
  // The most recent term that has results: one line per subject.
  const results = (
    await tx.query<any>(
      `with r as (
         select p.id as pid, p.name || ' ' || extract(year from p.starts_on)::int as period, p.ends_on, sub.name as subject, x.level_code, case when a.max_score > 0 then 100 * x.score / a.max_score end as pct
         from assessment_results x join assessments a on a.id = x.assessment_id join academic_periods p on p.id = a.period_id join subjects sub on sub.id = a.subject_id
         where x.student_id = $1)
       select period, subject, mode() within group (order by level_code) as level, round(avg(pct))::int as average
       from r where pid = (select pid from r order by ends_on desc limit 1) group by period, subject order by subject`,
      [studentId],
    )
  ).rows;
  const att = (
    await tx.query<any>(
      `select count(*)::int as marked, count(*) filter (where status in ('present','late'))::int as present, count(*) filter (where status = 'absent')::int as absent,
         count(*) filter (where status = 'late')::int as late, min(date)::text as "from", max(date)::text as "to"
       from attendance_records where student_id = $1 and date > current_date - 365`,
      [studentId],
    )
  ).rows[0];
  const health = includeHealth ? ((await tx.query<any>(`select allergies, conditions, diet, diet_notes as "dietNotes", severe from learner_health where student_id = $1`, [studentId])).rows[0] ?? null) : null;
  return {
    learner: { firstName: s.first_name, lastName: s.last_name, otherNames: s.other_names, gender: s.gender, dateOfBirth: s.date_of_birth, upi: s.upi },
    className: s.class_name,
    levelName: s.level_name,
    guardians,
    results: results.length ? { period: results[0].period, subjects: results.map(({ subject, level, average }) => ({ subject, level, average })) } : null,
    attendance: att.marked ? { ...att, rate: Math.round((100 * att.present) / att.marked) } : null,
    health,
    takenOn: localDate(),
  };
}

/** What the old school may see about a pack. Never the code, which is not stored. */
const PACK = `t.id, t.student_id as "studentId", case when t.status = 'ready' and t.expires_at <= now() then 'expired' else t.status end as status,
  t.include_health as "includeHealth", t.consent_method as "consentMethod", t.consent_by as "consentBy", t.consented_at as "consentedAt", t.expires_at as "expiresAt",
  t.received_by_school as "receivedBy", t.received_at as "receivedAt", t.created_at as "createdAt"`;

async function lockPack(tx: Tx, id: string) {
  const t = (await tx.query<any>(`select id, student_id, status, include_health from transfer_packs where id = $1 and from_institution_id = app_institution_id()`, [id])).rows[0];
  if (!t) throw new HttpError(404, 'Transfer not found');
  // A received pack can no longer be locked or changed by the old school (row level security).
  const locked = (await tx.query<any>(`select id, student_id, status, include_health from transfer_packs where id = $1 and from_institution_id = app_institution_id() for update`, [id])).rows[0];
  if (!locked || locked.status === 'received') throw new HttpError(409, 'The new school has already received this learner');
  return locked;
}

async function portalGuardians(tx: Tx, studentId: string) {
  return (
    await tx.query<{ userId: string; name: string }>(
      `select g.user_id as "userId", g.full_name as name from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = $1 and g.user_id is not null`,
      [studentId],
    )
  ).rows;
}

export const transferRoutes = new Hono<Env>();

// ───── The old school
transferRoutes.get('/students/:id/transfer', async (c) => {
  const auth = requirePerm(c, 'students.manage');
  const id = zUuid.parse(c.req.param('id'));
  return c.json(
    await tenant(auth, async (tx) => {
      const s = (await tx.query<{ status: string }>(`select status from students where id = $1`, [id])).rows[0];
      if (!s) throw new HttpError(404, 'Learner not found');
      if (!(await fasterReady(tx))) return { available: false };
      const pack = (await tx.query(`select ${PACK} from transfer_packs t where t.student_id = $1 and t.from_institution_id = app_institution_id() and t.status <> 'cancelled' order by t.created_at desc limit 1`, [id])).rows[0] ?? null;
      const parents = await portalGuardians(tx, id);
      return { available: true, learnerStatus: s.status, pack, parentsWithAccount: parents.map((p) => p.name) };
    }),
  );
});

transferRoutes.post('/students/:id/transfer', async (c) => {
  const auth = requirePerm(c, 'students.manage');
  const id = zUuid.parse(c.req.param('id'));
  const out = await tenant(auth, async (tx) => {
    await needFaster(tx);
    const s = (await tx.query<{ first_name: string; status: string }>(`select first_name, status from students where id = $1 for update`, [id])).rows[0];
    if (!s) throw new HttpError(404, 'Learner not found');
    if (s.status !== 'active') throw new HttpError(409, `${s.first_name} is no longer an active learner here`);
    if ((await tx.query(`select 1 from transfer_packs where student_id = $1 and status in ('awaiting_consent','consented','ready')`, [id])).rows.length) throw new HttpError(409, 'A move has already been started for this learner');
    const pack = (await tx.query<{ id: string }>(`insert into transfer_packs (from_institution_id, student_id, created_by) values ($1,$2,$3) returning id`, [auth.institutionId, id, auth.user.id])).rows[0];
    await audit(tx, auth, 'transfer.started', 'student', id, { packId: pack.id });
    for (const p of await portalGuardians(tx, id))
      await queueMessage(tx, {
        institutionId: auth.institutionId, channel: 'in_app', to: 'in-app', toUserId: p.userId, toName: p.name, template: 'transfer_consent', entity: 'transfer_pack', entityId: pack.id, createdBy: auth.user.id,
        body: `${s.first_name} is moving to another school. Open Home and choose whether we may share ${s.first_name}'s records with the new school.`,
      });
    return pack;
  });
  return c.json(out, 201);
});

/** Parents without an account agree on paper, in person or by phone; the office records how. */
transferRoutes.post('/admissions/transfers/:id/consent', async (c) => {
  const auth = requirePerm(c, 'students.manage');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(
    c,
    z.object({
      method: z.enum(['signed_form', 'in_person', 'phone'], { errorMap: () => ({ message: 'Choose how the parent agreed' }) }),
      givenBy: z.string().trim().min(3, 'Enter the name of the parent or guardian').max(120),
      includeHealth: z.boolean().default(false),
    }),
  );
  await tenant(auth, async (tx) => {
    await needFaster(tx);
    const t = await lockPack(tx, id);
    if (t.status !== 'awaiting_consent') throw new HttpError(409, 'The parent has already answered');
    const parents = await portalGuardians(tx, t.student_id);
    if (parents.length) throw new HttpError(409, `${parents[0].name} uses the parent app. Ask them to agree there.`);
    await tx.query(`update transfer_packs set status = 'consented', consent_method = $2, consent_by = $3, include_health = $4, consented_at = now() where id = $1`, [id, input.method, input.givenBy, input.includeHealth]);
    await audit(tx, auth, 'transfer.consent_recorded', 'student', t.student_id, { packId: id, ...input });
  });
  return c.json({ ok: true });
});

/** Makes the code (shown once). Asking again makes a new one, and the old one stops working. */
transferRoutes.post('/admissions/transfers/:id/code', async (c) => {
  const auth = requirePerm(c, 'students.manage');
  const id = zUuid.parse(c.req.param('id'));
  const out = await tenant(auth, async (tx) => {
    await needFaster(tx);
    const t = await lockPack(tx, id);
    if (!['consented', 'ready'].includes(t.status)) throw new HttpError(409, t.status === 'awaiting_consent' ? 'The parent has not agreed yet' : 'This move was stopped');
    const code = newCode();
    const snapshot = await buildSnapshot(tx, t.student_id, t.include_health);
    const r = (
      await tx.query<{ expires_at: string }>(
        `update transfer_packs set status = 'ready', code_hash = $2, snapshot = $3, expires_at = now() + interval '${VALID_DAYS} days' where id = $1 returning expires_at`,
        [id, sha256(code), JSON.stringify(snapshot)],
      )
    ).rows[0];
    await audit(tx, auth, 'transfer.code_made', 'student', t.student_id, { packId: id, expiresAt: r.expires_at, health: t.include_health });
    return { code: pretty(code), expiresAt: r.expires_at };
  });
  return c.json(out, 201);
});

transferRoutes.post('/admissions/transfers/:id/cancel', async (c) => {
  const auth = requirePerm(c, 'students.manage');
  const id = zUuid.parse(c.req.param('id'));
  await tenant(auth, async (tx) => {
    await needFaster(tx);
    const t = await lockPack(tx, id);
    await tx.query(`update transfer_packs set status = 'cancelled', code_hash = null, snapshot = null where id = $1`, [id]);
    await audit(tx, auth, 'transfer.cancelled', 'student', t.student_id, { packId: id });
  });
  return c.json({ ok: true });
});

/** A separate tap, after the new school has the learner: take them off this school's lists. */
transferRoutes.post('/students/:id/transferred-out', async (c) => {
  const auth = requirePerm(c, 'students.manage');
  const id = zUuid.parse(c.req.param('id'));
  await tenant(auth, async (tx) => {
    await needFaster(tx);
    const s = (await tx.query<{ status: string }>(`select status from students where id = $1 for update`, [id])).rows[0];
    if (!s) throw new HttpError(404, 'Learner not found');
    if (s.status !== 'active') throw new HttpError(409, 'This learner is no longer active here');
    const t = (
      await tx.query<{ id: string; school: string }>(`select id, received_by_school as school from transfer_packs where student_id = $1 and status = 'received' and from_institution_id = app_institution_id() order by received_at desc limit 1`, [id])
    ).rows[0];
    if (!t) throw new HttpError(409, 'The new school has not received this learner yet');
    await tx.query(`update students set status = 'transferred' where id = $1`, [id]);
    await audit(tx, auth, 'student.transferred_out', 'student', id, { packId: t.id, to: t.school });
  });
  return c.json({ ok: true });
});

// ───── The parent
transferRoutes.get('/portal/transfers', async (c) => {
  const auth = requirePerm(c, 'children.view');
  return c.json(
    await tenant(auth, async (tx) => {
      if (!(await fasterReady(tx))) return [];
      return (
        await tx.query(
          `select t.id, s.id as "studentId", s.first_name as "firstName", case when t.status = 'awaiting_consent' then 'ask' else 'agreed' end as state, t.include_health as "includeHealth"
           from transfer_packs t join students s on s.id = t.student_id join student_guardians sg on sg.student_id = s.id join guardians g on g.id = sg.guardian_id
           where g.user_id = $1 and t.from_institution_id = app_institution_id() and s.status = 'active' and t.status in ('awaiting_consent','consented','ready') order by s.first_name`,
          [auth.user.id],
        )
      ).rows;
    }),
  );
});

/** Yes or no. A yes can be taken back until the new school has used the code. */
transferRoutes.post('/portal/transfers/:id/answer', async (c) => {
  const auth = requirePerm(c, 'children.view');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ agree: z.boolean(), includeHealth: z.boolean().default(false) }));
  await tenant(auth, async (tx) => {
    await needFaster(tx);
    const mine = (
      await tx.query(`select 1 from transfer_packs t join student_guardians sg on sg.student_id = t.student_id join guardians g on g.id = sg.guardian_id where t.id = $1 and g.user_id = $2`, [id, auth.user.id])
    ).rows.length;
    if (!mine) throw new HttpError(404, 'Transfer not found');
    const t = await lockPack(tx, id);
    if (input.agree) {
      if (t.status !== 'awaiting_consent') throw new HttpError(409, 'This has already been answered');
      await tx.query(`update transfer_packs set status = 'consented', consent_method = 'portal', consent_by = $2, consent_user_id = $3, include_health = $4, consented_at = now() where id = $1`, [
        id, auth.user.fullName, auth.user.id, input.includeHealth,
      ]);
    } else {
      if (!['awaiting_consent', 'consented', 'ready'].includes(t.status)) throw new HttpError(409, 'This has already been stopped');
      await tx.query(`update transfer_packs set status = 'refused', code_hash = null, snapshot = null where id = $1`, [id]);
    }
    await audit(tx, auth, input.agree ? 'transfer.consented' : 'transfer.refused', 'student', t.student_id, { packId: id, includeHealth: input.agree && input.includeHealth });
  });
  return c.json({ ok: true });
});

// ───── The new school
const claimsByUser = rateLimit(10, 60 * 60_000);
const claimsByIp = rateLimit(30, 60 * 60_000);
const RELATIONSHIPS = ['mother', 'father', 'guardian', 'grandparent', 'sponsor', 'other'];

transferRoutes.post('/admissions/transfers/claim', async (c) => {
  const auth = requirePerm(c, 'admissions.manage');
  const input = await body(c, z.object({ code: z.string().trim().min(1, 'Enter the code').max(40), levelId: zUuid, intakeYear: z.number().int().min(2000).max(2100).optional() }));
  if (!claimsByUser(auth.user.id) || !claimsByIp(clientIp(c))) throw new HttpError(429, 'Too many tries. Please wait an hour, and check the code with the other school.');
  const out = await tenant(auth, async (tx) => {
    await needFaster(tx);
    const level = (await tx.query<{ name: string }>(`select name from levels where id = $1`, [input.levelId])).rows[0];
    if (!level) throw new HttpError(422, 'Choose a grade', { levelId: ['Not found'] });
    const code = clean(input.code);
    // Marks the pack received. If anything below fails, the whole step is undone and the code still works.
    const k = code.length === 10 ? (await tx.query<{ pack_id: string; from_school: string; pack_snapshot: Snapshot }>(`select * from eduos_claim_transfer($1)`, [sha256(code)])).rows[0] : undefined;
    if (!k) throw new HttpError(404, 'That code does not work. It may be mistyped, already used, or more than 14 days old. Ask the other school for a new one.', { code: ['Not valid'] });
    const snap = k.pack_snapshot;
    const g = snap.guardians[0];
    if (!g) throw new HttpError(409, 'The other school has no parent on file for this learner. Ask them to add one first.');
    const year = input.intakeYear ?? (await settingsOf(tx))?.intake_year ?? Number(localDate().slice(0, 4)) + 1;
    const app = await insertApplication(
      tx,
      auth.institutionId,
      {
        levelId: input.levelId,
        firstName: snap.learner.firstName,
        lastName: snap.learner.lastName,
        otherNames: snap.learner.otherNames ?? undefined,
        gender: snap.learner.gender,
        dateOfBirth: snap.learner.dateOfBirth ?? undefined,
        previousSchool: k.from_school,
        previousLevel: snap.levelName ?? undefined,
        guardian: { fullName: g.fullName, phone: g.phone, email: g.email ?? undefined, relationship: RELATIONSHIPS.includes(g.relationship) ? g.relationship : 'guardian' },
        documents: [],
        // The parent agreed to share the records and to be contacted by the new school about them.
        consents: { core_records: true, sms_notifications: true, parent_portal: false, photos: false },
      } as unknown as ApplicationInput,
      { intakeYear: year, levelName: level.name, source: 'transfer', note: `Moved from ${k.from_school} with a transfer code`, userId: auth.user.id },
    );
    await tx.query(`update admission_applications set transfer_pack_id = $2 where id = $1`, [app.id, k.pack_id]);
    await audit(tx, auth, 'transfer.claimed', 'admission_application', app.id, { packId: k.pack_id, from: k.from_school, reference: app.reference });
    return { ...app, learner: `${snap.learner.firstName} ${snap.learner.lastName}`, from: k.from_school };
  });
  return c.json(out, 201);
});

/** The frozen copy, for the application screen of the school that received it. */
export async function transferFor(tx: Tx, packId: string | null | undefined) {
  if (!packId || !(await fasterReady(tx))) return null;
  const t = (await tx.query<{ snapshot: Snapshot; received_at: string }>(`select snapshot, received_at from transfer_packs where id = $1 and to_institution_id = app_institution_id()`, [packId])).rows[0];
  if (!t) return null;
  const { learner: _l, ...rest } = t.snapshot;
  return { ...rest, receivedAt: t.received_at };
}

/** Enrolment of a moved learner: adds the other guardians, and the health details the parent agreed to share. */
export async function onEnrolTransfer(tx: Tx, auth: TenantAuth, packId: string | null | undefined, studentId: string, primaryPhone: string) {
  const t = await transferFor(tx, packId);
  if (!t) return;
  for (const g of t.guardians.filter((x) => x.phone !== primaryPhone)) {
    let id = (await tx.query<{ id: string }>(`select id from guardians where phone = $1 order by created_at limit 1`, [g.phone])).rows[0]?.id;
    id ??= (await tx.query<{ id: string }>(`insert into guardians (institution_id, full_name, phone, email, relationship) values ($1,$2,$3,$4,$5) returning id`, [auth.institutionId, g.fullName, g.phone, g.email, g.relationship])).rows[0].id;
    await tx.query(`insert into student_guardians (institution_id, student_id, guardian_id, is_primary) values ($1,$2,$3,false) on conflict do nothing`, [auth.institutionId, studentId, id]);
  }
  if (t.health)
    await tx.query(
      `insert into learner_health (institution_id, student_id, conditions, allergies, diet, diet_notes, severe, updated_by) values ($1,$2,$3,$4,$5,$6,$7,$8) on conflict (student_id) do nothing`,
      [auth.institutionId, studentId, t.health.conditions, t.health.allergies, t.health.diet, t.health.dietNotes, t.health.severe, auth.user.id],
    );
}
