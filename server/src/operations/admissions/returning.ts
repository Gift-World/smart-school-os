import { Hono } from 'hono';
import { z } from 'zod';
import type { Tx } from '../../core/db/client.js';
import { audit, can, requireModule, requirePerm, tenant, type Env } from '../../core/identity/context.js';
import { body, HttpError, zDate, zUuid } from '../../core/lib/http.js';
import { localDate } from '../../core/lib/time.js';
import { languagesOf, type Lang } from '../../core/messaging/lang.js';
import { queueMessage } from '../../core/messaging/outbox.js';
import { firstName, joinNames, shortSchool, smsSafe, smsSegments } from '../../core/messaging/templates.js';
import { fasterReady, needFaster } from './places.js';

/**
 * "Is Baraka coming back in 2027?" One round a year. Each family answers with one tap in the parent
 * app and can change it until the date. Nothing is sent by itself: the reminder is a button that
 * first shows the exact message and how many people get it.
 */
export const returningRoutes = new Hono<Env>();
const ANSWERS = ['yes', 'no', 'unsure'] as const;

interface Round {
  id: string;
  for_year: number;
  level_ids: string[];
  reply_by: string;
  closed_at: string | null;
  reminded_at: string | null;
}
const COLS = 'id, for_year, level_ids, reply_by::text as reply_by, closed_at, reminded_at';
const latest = async (tx: Tx) => (await tx.query<Round>(`select ${COLS} from returning_rounds order by for_year desc limit 1`)).rows[0];
const isOpen = (r: Round) => !r.closed_at && r.reply_by >= localDate();
async function roundOf(tx: Tx, id: string) {
  const r = (await tx.query<Round>(`select ${COLS} from returning_rounds where id = $1 for update`, [id])).rows[0];
  if (!r) throw new HttpError(404, 'Round not found');
  return r;
}

// ───── Staff
returningRoutes.get('/admissions/returning', async (c) => {
  const auth = requirePerm(c, 'admissions.manage');
  return c.json(
    await tenant(auth, async (tx) => {
      if (!(await fasterReady(tx))) return { available: false };
      const levels = (
        await tx.query(
          `select l.id, l.name, count(s.id)::int as learners from levels l join classes c on c.level_id = l.id join students s on s.class_id = c.id and s.status = 'active' group by l.id, l.name, l.sort_order order by l.sort_order`,
        )
      ).rows;
      const r = await latest(tx);
      if (!r) return { available: true, levels, round: null };
      const classes = (
        await tx.query<any>(
          `select c.id, c.name, count(s.id)::int as learners, count(*) filter (where x.answer = 'yes')::int as yes, count(*) filter (where x.answer = 'no')::int as no,
             count(*) filter (where x.answer = 'unsure')::int as unsure, count(*) filter (where x.answer is null)::int as waiting
           from students s join classes c on c.id = s.class_id join levels l on l.id = c.level_id left join returning_answers x on x.round_id = $1 and x.student_id = s.id
           where s.status = 'active' and c.level_id = any($2::uuid[]) group by c.id, c.name, l.sort_order order by l.sort_order, c.name`,
          [r.id, r.level_ids],
        )
      ).rows;
      const sum = (k: string) => classes.reduce((n, x) => n + x[k], 0);
      return {
        available: true,
        levels,
        round: {
          id: r.id,
          forYear: r.for_year,
          replyBy: r.reply_by,
          open: isOpen(r),
          closed: !!r.closed_at,
          levelIds: r.level_ids,
          remindedAt: r.reminded_at,
          totals: { learners: sum('learners'), yes: sum('yes'), no: sum('no'), unsure: sum('unsure'), waiting: sum('waiting') },
          classes,
          canRemind: isOpen(r) && can(auth, 'messages.send') && auth.modules.has('communication'),
        },
      };
    }),
  );
});

returningRoutes.post('/admissions/returning', async (c) => {
  const auth = requirePerm(c, 'admissions.manage');
  const year = Number(localDate().slice(0, 4));
  const input = await body(
    c,
    z.object({
      forYear: z.number().int().min(year).max(year + 2),
      levelIds: z.array(zUuid).min(1, 'Choose at least one grade').max(60),
      replyBy: zDate,
    }),
  );
  if (input.replyBy < localDate()) throw new HttpError(422, 'Choose a date that is not in the past', { replyBy: ['In the past'] });
  const out = await tenant(auth, async (tx) => {
    await needFaster(tx);
    const ids = [...new Set(input.levelIds)];
    if ((await tx.query<{ n: number }>(`select count(*)::int as n from levels where id = any($1::uuid[])`, [ids])).rows[0].n !== ids.length) throw new HttpError(422, 'One of the grades no longer exists');
    // Opening the same year again changes the date and grades and keeps every answer.
    const r = (
      await tx.query<{ id: string }>(
        `insert into returning_rounds (institution_id, for_year, level_ids, reply_by, opened_by) values ($1,$2,$3,$4,$5)
         on conflict (institution_id, for_year) do update set level_ids = excluded.level_ids, reply_by = excluded.reply_by, closed_at = null returning id`,
        [auth.institutionId, input.forYear, ids, input.replyBy, auth.user.id],
      )
    ).rows[0];
    await audit(tx, auth, 'returning.opened', 'returning_round', r.id, { forYear: input.forYear, replyBy: input.replyBy, levels: ids.length });
    return r;
  });
  return c.json(out, 201);
});

returningRoutes.post('/admissions/returning/:id/close', async (c) => {
  const auth = requirePerm(c, 'admissions.manage');
  const id = zUuid.parse(c.req.param('id'));
  await tenant(auth, async (tx) => {
    await needFaster(tx);
    await roundOf(tx, id);
    await tx.query(`update returning_rounds set closed_at = coalesce(closed_at, now()) where id = $1`, [id]);
    await audit(tx, auth, 'returning.closed', 'returning_round', id);
  });
  return c.json({ ok: true });
});

/** One class: every learner with their answer, those who have not answered first. */
returningRoutes.get('/admissions/returning/:id/classes/:classId', async (c) => {
  const auth = requirePerm(c, 'admissions.manage');
  const id = zUuid.parse(c.req.param('id'));
  const classId = zUuid.parse(c.req.param('classId'));
  return c.json(
    await tenant(auth, async (tx) => {
      await needFaster(tx);
      return (
        await tx.query(
          `select s.id, s.first_name || ' ' || s.last_name as name, x.answer, x.by_staff as "byStaff", x.updated_at as "answeredAt", g.full_name as "guardianName", g.phone as "guardianPhone"
           from students s left join returning_answers x on x.round_id = $1 and x.student_id = s.id
           left join lateral (select g.full_name, g.phone from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = s.id order by sg.is_primary desc limit 1) g on true
           where s.class_id = $2 and s.status = 'active' order by (x.answer is not null), s.first_name, s.last_name`,
          [id, classId],
        )
      ).rows;
    }),
  );
});

async function saveAnswer(tx: Tx, institutionId: string, r: Round, studentId: string, answer: string, by: { userId: string; staff: boolean }) {
  const ok = (await tx.query(`select 1 from students s join classes c on c.id = s.class_id where s.id = $1 and s.status = 'active' and c.level_id = any($2::uuid[])`, [studentId, r.level_ids])).rows.length;
  if (!ok) throw new HttpError(404, 'Learner not found');
  await tx.query(
    `insert into returning_answers (round_id, student_id, institution_id, answer, answered_by, by_staff) values ($1,$2,$3,$4,$5,$6)
     on conflict (round_id, student_id) do update set answer = excluded.answer, answered_by = excluded.answered_by, by_staff = excluded.by_staff, updated_at = now()`,
    [r.id, studentId, institutionId, answer, by.userId, by.staff],
  );
}

/** A parent answered by phone or at the gate: the office writes it down. */
returningRoutes.put('/admissions/returning/:id/answers/:studentId', async (c) => {
  const auth = requirePerm(c, 'admissions.manage');
  const id = zUuid.parse(c.req.param('id'));
  const studentId = zUuid.parse(c.req.param('studentId'));
  const input = await body(c, z.object({ answer: z.enum(ANSWERS) }));
  await tenant(auth, async (tx) => {
    await needFaster(tx);
    const r = await roundOf(tx, id);
    if (r.closed_at) throw new HttpError(409, 'This round is closed');
    await saveAnswer(tx, auth.institutionId, r, studentId, input.answer, { userId: auth.user.id, staff: true });
    await audit(tx, auth, 'returning.answer_recorded', 'student', studentId, { roundId: id, answer: input.answer });
  });
  return c.json({ ok: true });
});

const day = (iso: string, lang: Lang) => new Intl.DateTimeFormat(lang === 'sw' ? 'sw-KE' : 'en-KE', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
function reminderText(lang: Lang, v: { school: string; guardian: string; learners: string[]; year: number; replyBy: string }) {
  const many = v.learners.length > 1;
  return smsSafe(
    lang === 'sw'
      ? `${v.school}: Habari ${v.guardian}, je, ${joinNames(v.learners).replace(/ and /, ' na ')} ${many ? 'watarudi' : 'atarudi'} shuleni ${v.year}? Tafadhali jibu kwenye programu ya Owlbrain au piga simu shuleni kabla ya ${day(v.replyBy, lang)}.`
      : `${v.school}: Dear ${v.guardian}, ${many ? 'are' : 'is'} ${joinNames(v.learners)} coming back in ${v.year}? Please answer in the Owlbrain app or call the school by ${day(v.replyBy, lang)}.`,
  );
}

/** One message per parent for all their children who have no answer yet. */
async function reminderList(tx: Tx, institutionId: string, r: Round) {
  const rows = (
    await tx.query<any>(
      `select s.first_name, g.phone, g.full_name, g.user_id,
         coalesce((select k.granted from consents k where k.student_id = s.id and k.purpose = 'sms_notifications' and (k.guardian_id = g.id or k.guardian_id is null) order by k.recorded_at desc limit 1), false) as sms_ok
       from students s join classes c on c.id = s.class_id
       left join lateral (select g.* from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = s.id and sg.receives_notifications order by sg.is_primary desc limit 1) g on true
       where s.status = 'active' and c.level_id = any($2::uuid[]) and not exists (select 1 from returning_answers x where x.round_id = $1 and x.student_id = s.id) order by s.first_name`,
      [r.id, r.level_ids],
    )
  ).rows;
  const school = shortSchool((await tx.query<{ name: string }>(`select name from institutions where id = $1`, [institutionId])).rows[0].name);
  const langs = await languagesOf(tx, rows.map((x) => x.user_id));
  const byPhone = new Map<string, { phone: string; name: string; userId: string | null; lang: Lang; learners: string[] }>();
  let skipped = 0;
  for (const x of rows) {
    if (!x.phone || !x.sms_ok) {
      skipped++;
      continue;
    }
    const p = byPhone.get(x.phone) ?? { phone: x.phone as string, name: x.full_name as string, userId: x.user_id as string | null, lang: langs.get(x.user_id) ?? ('en' as Lang), learners: [] as string[] };
    p.learners.push(x.first_name);
    byPhone.set(x.phone, p);
  }
  const people = [...byPhone.values()].map((p) => ({ ...p, body: reminderText(p.lang, { school, guardian: firstName(p.name), learners: p.learners, year: r.for_year, replyBy: r.reply_by }) }));
  return { people, learners: rows.length, skipped };
}

returningRoutes.post('/admissions/returning/:id/remind', async (c) => {
  const auth = requirePerm(c, 'messages.send');
  requirePerm(c, 'admissions.manage');
  requireModule(auth, 'communication');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ send: z.boolean().default(false) }));
  return c.json(
    await tenant(auth, async (tx) => {
      await needFaster(tx);
      const r = await roundOf(tx, id);
      if (!isOpen(r)) throw new HttpError(409, 'This round is closed');
      const recent = !!r.reminded_at && Date.now() - new Date(r.reminded_at).getTime() < 20 * 3_600_000;
      const { people, learners, skipped } = await reminderList(tx, auth.institutionId, r);
      if (!input.send) {
        const samples = (['en', 'sw'] as Lang[]).flatMap((l) => people.filter((p) => p.lang === l).slice(0, 1)).map((p) => ({ lang: p.lang, to: p.name, body: p.body }));
        return { people: people.length, learners, skipped, samples, smsParts: people.reduce((n, p) => n + smsSegments(p.body).segments, 0), recentlyReminded: recent };
      }
      if (recent) throw new HttpError(409, 'A reminder went out less than a day ago. Please wait until tomorrow.');
      if (!people.length) throw new HttpError(409, 'There is nobody to remind');
      for (const p of people)
        await queueMessage(tx, { institutionId: auth.institutionId, to: p.phone, toName: p.name, toUserId: p.userId, template: 'returning_reminder', body: p.body, entity: 'returning_round', entityId: id, createdBy: auth.user.id });
      await tx.query(`update returning_rounds set reminded_at = now() where id = $1`, [id]);
      await audit(tx, auth, 'returning.reminded', 'returning_round', id, { people: people.length, learners, skipped });
      return { sent: people.length, skipped };
    }),
  );
});

// ───── The parent
returningRoutes.get('/portal/returning', async (c) => {
  const auth = requirePerm(c, 'children.view');
  return c.json(
    await tenant(auth, async (tx) => {
      if (!(await fasterReady(tx))) return [];
      const r = await latest(tx);
      if (!r || !isOpen(r)) return [];
      return (
        await tx.query(
          `select distinct s.id as "studentId", s.first_name as "firstName", $2::int as "forYear", $3::text as "replyBy", x.answer
           from guardians g join student_guardians sg on sg.guardian_id = g.id join students s on s.id = sg.student_id join classes c on c.id = s.class_id
           left join returning_answers x on x.round_id = $4 and x.student_id = s.id
           where g.user_id = $1 and s.status = 'active' and c.level_id = any($5::uuid[]) order by s.first_name`,
          [auth.user.id, r.for_year, r.reply_by, r.id, r.level_ids],
        )
      ).rows;
    }),
  );
});

returningRoutes.put('/portal/returning/:studentId', async (c) => {
  const auth = requirePerm(c, 'children.view');
  const studentId = zUuid.parse(c.req.param('studentId'));
  const input = await body(c, z.object({ answer: z.enum(ANSWERS) }));
  await tenant(auth, async (tx) => {
    await needFaster(tx);
    const mine = (await tx.query(`select 1 from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = $1 and g.user_id = $2`, [studentId, auth.user.id])).rows.length;
    if (!mine) throw new HttpError(404, 'Learner not found');
    const r = await latest(tx);
    if (!r || !isOpen(r)) throw new HttpError(409, 'The time to answer has passed. Please call the school.');
    await saveAnswer(tx, auth.institutionId, r, studentId, input.answer, { userId: auth.user.id, staff: false });
  });
  return c.json({ ok: true });
});
