import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { requireTenant, tenant, audit, can, myStaffId, type Env, type TenantAuth } from '../../core/identity/context.js';
import { body, query, HttpError, forbidden, zDate, zUuid } from '../../core/lib/http.js';
import { addDays, localDate } from '../../core/lib/time.js';
import { notifyGuardian } from '../campus/notify.js';
import type { Tx } from '../../core/db/client.js';
import {
  KINDS, KIND_LABEL, YOUNG_STAGES, HW_WITH_COUNTS, hwSelect, canTeach, dueKey, gradingLevels, isHomeworkStaff, isLeader, myLearners, nowKey,
  parseResources, relationTo, seesAllHomework, staffScope, statusOf, withCounts,
} from './service.js';
import { examRoutes } from './exams.js';

/**
 * Homework & assignments: teachers set work for classes they teach, learners (or a parent for a
 * young learner) hand it in online or on paper, teachers mark and return it with feedback.
 * Parents and learners see due / overdue / done. Exam timetables live in ./exams.ts.
 */
export const homeworkRoutes = new Hono<Env>();
homeworkRoutes.route('/', examRoutes);

const UUID = '{[0-9a-fA-F-]{36}}';
const idParam = (c: Context<Env>) => {
  const r = zUuid.safeParse(c.req.param('id'));
  if (!r.success) throw new HttpError(404, 'Not found');
  return r.data;
};
const zTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM');
const zUrl = z
  .string()
  .trim()
  .max(500)
  .refine((v) => /^https?:\/\/[^\s]+\.[^\s]+/i.test(v), 'Enter a full link starting with https://');
const optText = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));

const staffOnly = (c: Context<Env>) => {
  const auth = requireTenant(c);
  if (!isHomeworkStaff(auth)) throw forbidden();
  return auth;
};
const manageOnly = (c: Context<Env>) => {
  const auth = requireTenant(c);
  if (!can(auth, 'homework.manage')) throw forbidden();
  return auth;
};

async function loadHw(tx: Tx, id: string) {
  const h = (await tx.query<any>(`${HW_WITH_COUNTS} where h.id = $1`, [id])).rows[0];
  if (!h) throw new HttpError(404, 'Homework not found');
  return withCounts(h);
}

/** The homework if the caller may manage it (set / mark), else 403; 404 if it doesn't exist. */
async function manageable(tx: Tx, auth: TenantAuth, id: string) {
  const h = await loadHw(tx, id);
  if (!(await canTeach(tx, auth, h.classId, h.subjectId))) throw forbidden('You can only manage work for classes you teach');
  return h;
}

// ════════════════ Meta: what can I set work for?
homeworkRoutes.get('/homework/meta', async (c) => {
  const auth = staffOnly(c);
  return c.json(
    await tenant(auth, async (tx) => {
      const sid = await myStaffId(tx, auth);
      const leader = isLeader(auth);
      const pairs = can(auth, 'homework.manage')
        ? (
            await tx.query<any>(
              `select cs.class_id as "classId", c.name as "className", l.stage, l.sort_order, cs.subject_id as "subjectId", s.name as "subjectName",
                 (cs.teacher_id = $1 or c.class_teacher_id = $1) as mine
               from class_subjects cs join classes c on c.id = cs.class_id join levels l on l.id = c.level_id join subjects s on s.id = cs.subject_id
               where ($2 or cs.teacher_id = $1 or c.class_teacher_id = $1)
               order by l.sort_order, c.name, s.name`,
              [sid, leader],
            )
          ).rows.map(({ sort_order: _s, ...r }) => ({ ...r, mine: !!r.mine }))
        : [];
      return {
        pairs,
        kinds: KINDS.map((k) => ({ key: k, label: KIND_LABEL[k] })),
        levels: await gradingLevels(tx),
        canSet: pairs.length > 0,
        leader,
        seesAll: seesAllHomework(auth),
        today: localDate(),
        now: nowKey(),
      };
    }),
  );
});

// ════════════════ Staff list
homeworkRoutes.get('/homework', async (c) => {
  const auth = staffOnly(c);
  const q = query(c, z.object({ classId: zUuid.optional(), subjectId: zUuid.optional(), state: z.enum(['open', 'closed', 'all']).default('all'), mine: z.enum(['1', 'true']).optional() }));
  return c.json(
    await tenant(auth, async (tx) => {
      const sc = await staffScope(tx, auth);
      const params: unknown[] = [sc.staffId, addDays(localDate(), -60)];
      const where = [sc.where.replaceAll('$SID', '$1'), `h.due_on >= $2`];
      if (q.classId) where.push(`h.class_id = $${params.push(q.classId)}`);
      if (q.subjectId) where.push(`h.subject_id = $${params.push(q.subjectId)}`);
      if (q.state !== 'all') where.push(`h.status = $${params.push(q.state)}`);
      if (q.mine) where.push(`(h.teacher_id = $1 or c.class_teacher_id = $1 or exists (select 1 from class_subjects cs where cs.class_id = h.class_id and cs.subject_id = h.subject_id and cs.teacher_id = $1))`);
      const rows = (await tx.query<any>(`${HW_WITH_COUNTS} where ${where.join(' and ')} order by h.due_on desc, h.due_time desc limit 300`, params)).rows;
      const now = nowKey();
      return { now, items: rows.map((r) => withCounts(r, now)) };
    }),
  );
});

// ════════════════ Teacher overview: "To mark" and "Due this week" (work I set or teach)
homeworkRoutes.get('/homework/overview', async (c) => {
  const auth = manageOnly(c);
  return c.json(
    await tenant(auth, async (tx) => {
      const sid = await myStaffId(tx, auth);
      const today = localDate();
      const rows = sid
        ? (
            await tx.query<any>(
              `${HW_WITH_COUNTS}
               where h.due_on >= $2 and (h.teacher_id = $1 or c.class_teacher_id = $1 or exists (select 1 from class_subjects cs where cs.class_id = h.class_id and cs.subject_id = h.subject_id and cs.teacher_id = $1))
               order by h.due_on, h.due_time`,
              [sid, addDays(today, -45)],
            )
          ).rows
        : [];
      const now = nowKey();
      const items = rows.map((r) => withCounts(r, now));
      const weekEnd = addDays(today, 7);
      return {
        today,
        now,
        toMark: items.filter((h) => h.toMark > 0).sort((a, b) => b.toMark - a.toMark),
        dueThisWeek: items.filter((h) => h.dueOn >= today && h.dueOn <= weekEnd),
        totals: {
          toMark: items.reduce((s, h) => s + h.toMark, 0),
          missing: items.filter((h) => h.status === 'open').reduce((s, h) => s + h.missing, 0),
          open: items.filter((h) => h.status === 'open' && !h.overdue).length,
        },
      };
    }),
  );
});

// ════════════════ Parent / learner: my (children's) work
homeworkRoutes.get('/homework/mine', async (c) => {
  const auth = requireTenant(c);
  if (!can(auth, 'children.view', 'self.view')) throw forbidden();
  const q = query(c, z.object({ studentId: zUuid.optional() }));
  return c.json(
    await tenant(auth, async (tx) => {
      if (q.studentId) await relationTo(tx, auth, q.studentId);
      const learners = (await myLearners(tx, auth)).filter((l) => !q.studentId || l.id === q.studentId);
      const now = nowKey();
      const today = localDate();
      const out = [];
      for (const l of learners) {
        const rows = l.classId
          ? (
              await tx.query<any>(
                hwSelect(
                  `sb.submitted_at as "submittedAt", sb.is_late as "isLate", sb.on_paper as "onPaper",
                   sb.returned_at as "returnedAt", sb.body as "answer", sb.link,
                   case when sb.returned_at is not null then sb.score::float8 end as score,
                   case when sb.returned_at is not null then sb.level_code end as level,
                   case when sb.returned_at is not null then sb.feedback end as feedback`,
                  `left join homework_submissions sb on sb.homework_id = h.id and sb.student_id = $2`,
                ) +
                  ` where h.class_id = $1 and h.due_on >= $3 and h.set_on <= $4
                 order by h.due_on, h.due_time`,
                [l.classId, l.id, addDays(today, -28), today],
              )
            ).rows
          : [];
        const items = rows.map((r) => ({ ...r, hwStatus: r.status, resources: parseResources(r.resources), isLate: !!r.isLate, status: statusOf(r.submittedAt ? r : null, dueKey(r.dueOn, r.dueTime), now) }));
        const dueSoon = items.filter((i) => i.status === 'not_started');
        out.push({
          ...l,
          young: YOUNG_STAGES.includes(l.stage ?? ''),
          canSubmit: l.relation === 'self' || YOUNG_STAGES.includes(l.stage ?? ''),
          items,
          counts: {
            dueSoon: dueSoon.length,
            overdue: items.filter((i) => i.status === 'missing').length,
            done: items.filter((i) => i.status === 'submitted' || i.status === 'late' || i.status === 'returned').length,
            feedback: items.filter((i) => i.status === 'returned' && (i.feedback || i.score != null || i.level)).length,
          },
        });
      }
      return { today, now, learners: out };
    }),
  );
});

// ════════════════ Create (one per class when several streams are chosen)
const zHomework = z.object({
  kind: z.enum(KINDS).default('homework'),
  title: z.string().trim().min(2, 'Give it a short title').max(160),
  instructions: optText(5000),
  subjectId: zUuid,
  setOn: zDate.optional(),
  dueOn: zDate,
  dueTime: zTime.default('08:00'),
  grading: z.enum(['none', 'score', 'level']).default('none'),
  maxScore: z.number().positive().max(10000).optional().nullable(),
  submissionType: z.enum(['online', 'paper']).default('online'),
  resources: z.array(z.object({ title: z.string().trim().max(120).default(''), url: zUrl })).max(10).default([]),
});

function checkGrading(i: { grading: string; maxScore?: number | null }) {
  if (i.grading === 'score' && !i.maxScore) throw new HttpError(422, 'Enter the maximum score', { maxScore: ['Required for scored work'] });
}

homeworkRoutes.post('/homework', async (c) => {
  const auth = manageOnly(c);
  const input = await body(c, zHomework.extend({ classIds: z.array(zUuid).min(1, 'Choose a class').max(20) }));
  checkGrading(input);
  const setOn = input.setOn ?? localDate();
  if (input.dueOn < setOn) throw new HttpError(422, 'The due date must be on or after the set date', { dueOn: ['Before the set date'] });
  const created = await tenant(auth, async (tx) => {
    const sid = await myStaffId(tx, auth);
    const ids: string[] = [];
    for (const classId of [...new Set(input.classIds)]) {
      const cs = (await tx.query<{ teacher_id: string | null }>(`select teacher_id from class_subjects where class_id = $1 and subject_id = $2`, [classId, input.subjectId])).rows[0];
      if (!cs && !(await tx.query('select 1 from classes where id = $1', [classId])).rows.length) throw new HttpError(422, 'Class not found', { classIds: ['Not found'] });
      if (!(await tx.query('select 1 from subjects where id = $1', [input.subjectId])).rows.length) throw new HttpError(422, 'Choose a learning area', { subjectId: ['Not found'] });
      if (!(await canTeach(tx, auth, classId, input.subjectId))) throw forbidden('You can only set work for classes and learning areas you teach');
      const teacherId = cs?.teacher_id === sid || !cs?.teacher_id ? sid : isLeader(auth) ? cs.teacher_id : sid;
      const r = (
        await tx.query<{ id: string }>(
          `insert into homework (institution_id, class_id, subject_id, teacher_id, kind, title, instructions, set_on, due_on, due_time, grading, max_score, submission_type, resources, created_by)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15) returning id`,
          [auth.institutionId, classId, input.subjectId, teacherId ?? null, input.kind, input.title, input.instructions, setOn, input.dueOn, input.dueTime, input.grading, input.grading === 'score' ? input.maxScore : null, input.submissionType, JSON.stringify(input.resources), auth.user.id],
        )
      ).rows[0];
      ids.push(r.id);
      await audit(tx, auth, 'homework.created', 'homework', r.id, { title: input.title, classId });
    }
    return Promise.all(ids.map((id) => loadHw(tx, id)));
  });
  return c.json({ items: created }, 201);
});

// ════════════════ Detail (staff: roster; parent/learner: own submission)
homeworkRoutes.get(`/homework/:id${UUID}`, async (c) => {
  const auth = requireTenant(c);
  const id = idParam(c);
  const q = query(c, z.object({ studentId: zUuid.optional() }));
  return c.json(
    await tenant(auth, async (tx) => {
      const now = nowKey();
      if (isHomeworkStaff(auth) && !q.studentId) {
        const sc = await staffScope(tx, auth);
        const visible = (await tx.query(`select 1 from homework h join classes c on c.id = h.class_id where h.id = $1 and ${sc.where.replaceAll('$SID', '$2')}`, [id, sc.staffId])).rows.length;
        if (visible) {
          const h = await loadHw(tx, id);
          const roster = (
            await tx.query<any>(
              `select x.id as "studentId", x.first_name as "firstName", x.last_name as "lastName", x.admission_no as "admissionNo",
                 sb.id as "submissionId", sb.body as answer, sb.link, sb.on_paper as "onPaper", sb.submitted_at as "submittedAt", sb.is_late as "isLate",
                 sb.score::float8 as score, sb.level_code as level, sb.feedback, sb.marked_at as "markedAt", sb.returned_at as "returnedAt", u.full_name as "submittedBy",
                 (sb.submitted_by is not null and sb.submitted_by <> x.user_id and sb.on_paper = false) as "byGuardian"
               from students x left join homework_submissions sb on sb.homework_id = $1 and sb.student_id = x.id
               left join users u on u.id = sb.submitted_by
               where x.class_id = $2 and x.status = 'active' order by x.first_name, x.last_name`,
              [id, h.classId],
            )
          ).rows.map((r) => ({ ...r, isLate: !!r.isLate, onPaper: !!r.onPaper, byGuardian: !!r.byGuardian, status: statusOf(r.submittedAt ? r : null, dueKey(h.dueOn, h.dueTime), now) }));
          return {
            view: 'staff' as const,
            now,
            homework: h,
            canManage: await canTeach(tx, auth, h.classId, h.subjectId),
            levels: h.grading === 'level' ? await gradingLevels(tx) : [],
            roster,
          };
        }
        if (!can(auth, 'children.view', 'self.view')) throw new HttpError(404, 'Homework not found');
      }
      // Portal: the learner is the requested one, or the caller's only (first) learner in this class.
      const h = await loadHw(tx, id);
      let studentId = q.studentId;
      if (studentId) await relationTo(tx, auth, studentId);
      else studentId = (await myLearners(tx, auth)).find((l) => l.classId === h.classId)?.id;
      if (!studentId) throw new HttpError(404, 'Homework not found');
      const st = (await tx.query<{ class_id: string; first_name: string; user_id: string | null }>(`select class_id, first_name, user_id from students where id = $1`, [studentId])).rows[0];
      if (!st || st.class_id !== h.classId) throw new HttpError(404, 'Homework not found');
      const rel = await relationTo(tx, auth, studentId);
      const sb = (
        await tx.query<any>(
          `select body as answer, link, on_paper as "onPaper", submitted_at as "submittedAt", is_late as "isLate", returned_at as "returnedAt",
             case when returned_at is not null then score::float8 end as score, case when returned_at is not null then level_code end as level,
             case when returned_at is not null then feedback end as feedback
           from homework_submissions where homework_id = $1 and student_id = $2`,
          [id, studentId],
        )
      ).rows[0];
      const { learners: _l, handedIn: _h, toMark: _t, returned: _r, late: _la, missing: _m, ...pub } = h as any;
      const young = YOUNG_STAGES.includes(h.stage);
      return {
        view: 'portal' as const,
        now,
        homework: pub,
        learner: { id: studentId, firstName: st.first_name, relation: rel.kind, young },
        canSubmit: h.submissionType === 'online' && h.status === 'open' && !sb?.returnedAt && (rel.kind === 'self' || young || !st.user_id),
        submission: sb ? { ...sb, isLate: !!sb.isLate, onPaper: !!sb.onPaper } : null,
        status: statusOf(sb?.submittedAt ? sb : null, dueKey(h.dueOn, h.dueTime), now),
      };
    }),
  );
});

// ════════════════ Edit, close, reopen, delete
homeworkRoutes.patch(`/homework/:id${UUID}`, async (c) => {
  const auth = manageOnly(c);
  const id = idParam(c);
  const input = await body(c, zHomework.partial().omit({ subjectId: true }));
  return c.json(
    await tenant(auth, async (tx) => {
      const h = await manageable(tx, auth, id);
      const merged = { grading: input.grading ?? h.grading, maxScore: input.maxScore !== undefined ? input.maxScore : h.maxScore };
      checkGrading(merged);
      const setOn = input.setOn ?? h.setOn;
      const dueOn = input.dueOn ?? h.dueOn;
      if (dueOn < setOn) throw new HttpError(422, 'The due date must be on or after the set date', { dueOn: ['Before the set date'] });
      await tx.query(
        `update homework set kind = $2, title = $3, instructions = $4, set_on = $5, due_on = $6, due_time = $7, grading = $8, max_score = $9,
           submission_type = $10, resources = $11::jsonb, updated_at = now() where id = $1`,
        [
          id, input.kind ?? h.kind, input.title ?? h.title, input.instructions !== undefined ? input.instructions : h.instructions, setOn, dueOn, input.dueTime ?? h.dueTime,
          merged.grading, merged.grading === 'score' ? merged.maxScore : null, input.submissionType ?? h.submissionType, JSON.stringify(input.resources ?? h.resources),
        ],
      );
      await audit(tx, auth, 'homework.updated', 'homework', id, input);
      return loadHw(tx, id);
    }),
  );
});

for (const [action, status] of [['close', 'closed'], ['reopen', 'open']] as const)
  homeworkRoutes.post(`/homework/:id${UUID}/${action}`, async (c) => {
    const auth = manageOnly(c);
    const id = idParam(c);
    return c.json(
      await tenant(auth, async (tx) => {
        await manageable(tx, auth, id);
        await tx.query(`update homework set status = $2, updated_at = now() where id = $1`, [id, status]);
        await audit(tx, auth, `homework.${action === 'close' ? 'closed' : 'reopened'}`, 'homework', id);
        return loadHw(tx, id);
      }),
    );
  });

homeworkRoutes.post(`/homework/:id${UUID}/delete`, async (c) => {
  const auth = manageOnly(c);
  const id = idParam(c);
  await tenant(auth, async (tx) => {
    const h = await manageable(tx, auth, id);
    await tx.query(`delete from homework where id = $1`, [id]);
    await audit(tx, auth, 'homework.deleted', 'homework', id, { title: h.title });
  });
  return c.json({ ok: true });
});

// ════════════════ Submit (learner, or a parent for a young learner)
homeworkRoutes.post(`/homework/:id${UUID}/submit`, async (c) => {
  const auth = requireTenant(c);
  const id = idParam(c);
  const input = await body(
    c,
    z.object({ studentId: zUuid, body: optText(10000), link: z.union([zUrl, z.literal('')]).optional().nullable().transform((v) => (v ? v : null)) }),
  );
  if (!input.body && !input.link) throw new HttpError(422, 'Write your answer or add a link', { body: ['Write something or add a link'] });
  const out = await tenant(auth, async (tx) => {
    const rel = await relationTo(tx, auth, input.studentId);
    const h = await loadHw(tx, id).catch(() => null);
    const st = (await tx.query<{ class_id: string; user_id: string | null; stage: string | null }>(`select s.class_id, s.user_id, l.stage from students s left join classes c on c.id = s.class_id left join levels l on l.id = c.level_id where s.id = $1`, [input.studentId])).rows[0];
    if (!h || st.class_id !== h.classId) throw new HttpError(404, 'Homework not found');
    if (rel.kind === 'guardian' && !YOUNG_STAGES.includes(st.stage ?? '') && st.user_id) throw forbidden('Older learners hand in their own work from their account');
    if (h.submissionType === 'paper') throw new HttpError(409, 'This work is handed in on paper in class');
    if (h.status === 'closed') throw new HttpError(409, 'This work is closed. Ask your teacher if you still want to hand it in.');
    const existing = (await tx.query<{ returned_at: string | null }>(`select returned_at from homework_submissions where homework_id = $1 and student_id = $2`, [id, input.studentId])).rows[0];
    if (existing?.returned_at) throw new HttpError(409, 'Your teacher has already marked and returned this work');
    const late = nowKey() > dueKey(h.dueOn, h.dueTime);
    await tx.query(
      `insert into homework_submissions (institution_id, homework_id, student_id, body, link, submitted_at, submitted_by, is_late)
       values ($1,$2,$3,$4,$5,now(),$6,$7)
       on conflict (homework_id, student_id) do update set body = excluded.body, link = excluded.link, submitted_at = now(), submitted_by = excluded.submitted_by,
         is_late = excluded.is_late, on_paper = false, updated_at = now()`,
      [auth.institutionId, id, input.studentId, input.body, input.link, auth.user.id, late],
    );
    await audit(tx, auth, 'homework.submitted', 'homework', id, { studentId: input.studentId, late, by: rel.kind });
    return { ok: true, status: late ? 'late' : 'submitted' };
  });
  return c.json(out);
});

// ════════════════ Marking
const zMark = z.object({
  studentId: zUuid,
  score: z.number().min(0).max(10000).optional().nullable(),
  level: z.string().trim().max(10).optional().nullable().transform((v) => (v ? v : null)),
  feedback: optText(2000),
  returnNow: z.boolean().default(true),
});

homeworkRoutes.post(`/homework/:id${UUID}/mark`, async (c) => {
  const auth = manageOnly(c);
  const id = idParam(c);
  const input = await body(c, zMark);
  return c.json(
    await tenant(auth, async (tx) => {
      const h = await manageable(tx, auth, id);
      if (!(await tx.query(`select 1 from students where id = $1 and class_id = $2`, [input.studentId, h.classId])).rows.length) throw new HttpError(404, 'Learner not found in this class');
      if (h.grading === 'score' && input.score != null && h.maxScore != null && input.score > h.maxScore) throw new HttpError(422, `The score can be at most ${h.maxScore}`, { score: ['Too high'] });
      if (h.grading === 'level' && input.level && !(await gradingLevels(tx)).some((l) => l.code === input.level)) throw new HttpError(422, 'Choose a level', { level: ['Unknown level'] });
      await tx.query(
        `insert into homework_submissions (institution_id, homework_id, student_id, on_paper, submitted_at, submitted_by, is_late, score, level_code, feedback, marked_at, marked_by, returned_at)
         values ($1,$2,$3,$4,now(),$5,false,$6,$7,$8,now(),$5, case when $9 then now() end)
         on conflict (homework_id, student_id) do update set
           submitted_at = coalesce(homework_submissions.submitted_at, now()),
           on_paper = homework_submissions.on_paper or (homework_submissions.submitted_at is null and excluded.on_paper),
           score = excluded.score, level_code = excluded.level_code, feedback = excluded.feedback, marked_at = now(), marked_by = excluded.marked_by,
           returned_at = case when $9 then now() else homework_submissions.returned_at end, updated_at = now()`,
        [auth.institutionId, id, input.studentId, h.submissionType === 'paper', auth.user.id, h.grading === 'score' ? (input.score ?? null) : null, h.grading === 'level' ? input.level : null, input.feedback, input.returnNow],
      );
      await audit(tx, auth, 'homework.marked', 'homework', id, { studentId: input.studentId, returned: input.returnNow });
      const r = (await tx.query<any>(`select submitted_at as "submittedAt", is_late as "isLate", returned_at as "returnedAt", score::float8 as score, level_code as level, feedback from homework_submissions where homework_id = $1 and student_id = $2`, [id, input.studentId])).rows[0];
      return { ...r, status: statusOf(r, dueKey(h.dueOn, h.dueTime)) };
    }),
  );
});

/** Return every marked (or, for ungraded work, every handed-in) piece that is not yet returned. */
homeworkRoutes.post(`/homework/:id${UUID}/return-all`, async (c) => {
  const auth = manageOnly(c);
  const id = idParam(c);
  return c.json(
    await tenant(auth, async (tx) => {
      const h = await manageable(tx, auth, id);
      const r = await tx.query(
        `update homework_submissions set returned_at = now(), updated_at = now(), marked_at = coalesce(marked_at, now()), marked_by = coalesce(marked_by, $2)
         where homework_id = $1 and returned_at is null and submitted_at is not null and ($3 or marked_at is not null) returning id`,
        [id, auth.user.id, h.grading === 'none'],
      );
      await audit(tx, auth, 'homework.returned', 'homework', id, { count: r.rows.length });
      return { returned: r.rows.length };
    }),
  );
});

/** Tick off work handed in on paper (or untick it). `all` ticks every learner without a hand-in. */
homeworkRoutes.post(`/homework/:id${UUID}/paper`, async (c) => {
  const auth = manageOnly(c);
  const id = idParam(c);
  const input = await body(c, z.object({ studentIds: z.array(zUuid).max(300).default([]), all: z.boolean().default(false), handedIn: z.boolean().default(true) }));
  return c.json(
    await tenant(auth, async (tx) => {
      const h = await manageable(tx, auth, id);
      const ids = input.all
        ? (await tx.query<{ id: string }>(`select x.id from students x where x.class_id = $1 and x.status = 'active' and not exists (select 1 from homework_submissions sb where sb.homework_id = $2 and sb.student_id = x.id and sb.submitted_at is not null)`, [h.classId, id])).rows.map((r) => r.id)
        : (await tx.query<{ id: string }>(`select id from students where id = any($1::uuid[]) and class_id = $2`, [input.studentIds, h.classId])).rows.map((r) => r.id);
      let n = 0;
      if (input.handedIn) {
        for (const sid of ids) {
          const r = await tx.query(
            `insert into homework_submissions (institution_id, homework_id, student_id, on_paper, submitted_at, submitted_by, is_late, returned_at, marked_at, marked_by)
             values ($1,$2,$3,true,now(),$4,false, case when $5 then now() end, case when $5 then now() end, case when $5 then $4::uuid end)
             on conflict (homework_id, student_id) do update set on_paper = true, submitted_at = now(), submitted_by = excluded.submitted_by, updated_at = now(),
               returned_at = coalesce(homework_submissions.returned_at, excluded.returned_at)
             where homework_submissions.submitted_at is null returning id`,
            [auth.institutionId, id, sid, auth.user.id, h.grading === 'none'],
          );
          n += r.rows.length;
        }
      } else {
        const r = await tx.query(
          `update homework_submissions set submitted_at = null, on_paper = false, returned_at = null, is_late = false, updated_at = now()
           where homework_id = $1 and student_id = any($2::uuid[]) and on_paper and score is null and level_code is null and feedback is null returning id`,
          [id, ids],
        );
        n = r.rows.length;
      }
      await audit(tx, auth, 'homework.paper_ticked', 'homework', id, { count: n, handedIn: input.handedIn });
      return { updated: n };
    }),
  );
});

// ════════════════ SMS guardians about overdue work (only when the teacher sends it)
homeworkRoutes.post(`/homework/:id${UUID}/remind`, async (c) => {
  const auth = manageOnly(c);
  const id = idParam(c);
  const input = await body(c, z.object({ studentIds: z.array(zUuid).max(300).optional() }));
  return c.json(
    await tenant(auth, async (tx) => {
      const h = await manageable(tx, auth, id);
      if (!h.overdue) throw new HttpError(409, 'Reminders can be sent once the work is past its due time');
      const missing = (
        await tx.query<{ id: string }>(
          `select x.id from students x where x.class_id = $1 and x.status = 'active'
             and not exists (select 1 from homework_submissions sb where sb.homework_id = $2 and sb.student_id = x.id and sb.submitted_at is not null)
             ${input.studentIds ? 'and x.id = any($3::uuid[])' : ''}`,
          input.studentIds ? [h.classId, id, input.studentIds] : [h.classId, id],
        )
      ).rows.map((r) => r.id);
      const what = `${KIND_LABEL[h.kind as keyof typeof KIND_LABEL].toLowerCase()} "${h.title.slice(0, 60)}"`;
      let queued = 0;
      const skipped: Record<string, number> = {};
      for (const sid of missing) {
        const r = await notifyGuardian(tx, auth, {
          studentId: sid,
          template: 'homework_overdue',
          entity: 'homework_overdue',
          entityId: `${id}:${sid}`,
          text: `{school}: {learner} has not yet handed in the ${h.subjectName} ${what}, due ${h.dueOn}. Please encourage them to complete it. Thank you.`,
        });
        if (r.queued) queued++;
        else skipped[r.reason ?? 'other'] = (skipped[r.reason ?? 'other'] ?? 0) + 1;
      }
      await audit(tx, auth, 'homework.reminders_sent', 'homework', id, { queued, missing: missing.length });
      return { missing: missing.length, queued, skipped };
    }),
  );
});
