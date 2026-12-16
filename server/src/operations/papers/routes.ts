import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { audit, myStaffId, requirePerm, tenant, type Env, type TenantAuth } from '../../core/identity/context.js';
import { body, forbidden, HttpError, zDate, zUuid } from '../../core/lib/http.js';
import type { Tx } from '../../core/db/client.js';
import { queueMessage } from '../../core/messaging/outbox.js';
import { leadersOfSubject } from '../departments/service.js';
import { IMAGE_RE } from '../finance/slips.js';
import { paperAccess, paperViewer, type PaperAccess, type PaperFacts, type Viewer } from './access.js';
import { activePaperAi, AI_TYPES, validateQuestions } from './ai.js';
import { checkSize, imageIds, isEmpty, MAX_IMAGES, questionsOf, totalMarks, zContent, type Content } from './content.js';
import { buildTemplate, TEMPLATE_KEYS, TEMPLATES, templateTitle, type TemplateKey } from './templates.js';

/**
 * Exam paper maker. A teacher sets a paper here, sends it for approval, and prints it with the
 * school's header. Until it is sent, only that teacher can open it: leaders see a locked card with
 * the title and nothing else. Every open, edit and print is written down (exam_paper_opens).
 * The rule itself lives in access.ts.
 */
export const paperRoutes = new Hono<Env>();

const SETTERS = ['assessments.record', 'assessments.manage', 'exams.manage'] as const;
const UUID = '{[0-9a-fA-F-]{36}}';
const person = (c: Context<Env>) => requirePerm(c, ...SETTERS);
const idParam = (c: Context<Env>, name = 'id') => {
  const r = zUuid.safeParse(c.req.param(name));
  if (!r.success) throw new HttpError(404, 'Paper not found');
  return r.data;
};

let tablesReady = false;
/** Until database update 0034 is applied the page says "Almost ready" and nothing else breaks. */
export async function papersReady(tx: Tx) {
  if (tablesReady) return true;
  return (tablesReady = !!(await tx.query<{ t: string | null }>(`select to_regclass('exam_paper_opens')::text as t`)).rows[0]?.t);
}
async function ready(tx: Tx) {
  if (!(await papersReady(tx))) throw new HttpError(503, 'Exam papers need database update 0034.');
}

// ───── Loading. CARD never selects the content: only contentOf does, after the access check.
const CARD = `select p.id, p.title, p.status, p.version, p.subject_id as "subjectId", s.name as "subjectName", p.class_id as "classId", c.name as "className",
  p.setter_staff_id as "setterStaffId", case when st.status <> 'exited' then st.user_id end as "setterUserId", st.full_name as "setterName", p.exam_paper_id as "examPaperId",
  p.total_marks::float8 as "totalMarks", p.question_count as "questionCount", p.due_on::text as "dueOn", p.review_note as "reviewNote", p.created_by as "createdBy",
  cu.full_name as "createdByName", p.submitted_at as "submittedAt", ru.full_name as "reviewedByName", p.reviewed_at as "reviewedAt", p.created_at as "createdAt", p.updated_at as "updatedAt"
  from exam_paper_docs p join subjects s on s.id = p.subject_id left join classes c on c.id = p.class_id left join staff st on st.id = p.setter_staff_id
  left join users cu on cu.id = p.created_by left join users ru on ru.id = p.reviewed_by`;

type Row = PaperFacts & { id: string; title: string; version: number; subjectName: string; classId: string | null; className: string | null; setterStaffId: string | null; setterName: string | null; totalMarks: number; [k: string]: any };

const lockedText = (p: Row, v: Viewer) => {
  if (!v.manager && !v.leads.has(p.subjectId)) return 'This paper is locked. Only the teacher who is setting it can open it.';
  return p.setterUserId ? `Only ${p.setterName} can open this until it is sent for approval.` : 'The teacher setting this paper has left. Give it to another teacher.';
};

/** Loads a paper with what the caller may do. `lock` holds the row until the end of the transaction. */
async function load(tx: Tx, auth: TenantAuth, id: string, lock = false): Promise<{ p: Row; a: PaperAccess; v: Viewer }> {
  await ready(tx);
  if (lock) await tx.query(`select 1 from exam_paper_docs where id = $1 for update`, [id]);
  const p = (await tx.query<Row>(`${CARD} where p.id = $1`, [id])).rows[0];
  if (!p) throw new HttpError(404, 'Paper not found');
  const v = await paperViewer(tx, auth);
  return { p, a: paperAccess(v, p), v };
}
async function loadOpen(tx: Tx, auth: TenantAuth, id: string, lock = false) {
  const x = await load(tx, auth, id, lock);
  if (!x.a.read) throw forbidden(lockedText(x.p, x.v));
  return x;
}
async function loadEditable(tx: Tx, auth: TenantAuth, id: string) {
  const x = await loadOpen(tx, auth, id, true);
  if (x.a.edit) return x;
  if (!x.a.isSetter) throw forbidden('Only the teacher setting this paper can change it.');
  throw new HttpError(409, x.p.status === 'approved' ? 'This paper is approved, so it can no longer be changed.' : 'This paper is waiting for approval. Take it back first if you want to change it.');
}
async function contentOf(tx: Tx, id: string): Promise<Content> {
  const raw = (await tx.query<{ content: any }>(`select content from exam_paper_docs where id = $1`, [id])).rows[0].content;
  return zContent.parse(typeof raw === 'string' ? JSON.parse(raw) : raw);
}

const canOf = (a: PaperAccess) => ({ edit: a.edit, submit: a.submit, withdraw: a.withdraw, print: a.print, approve: a.approve, askChanges: a.askChanges, reassign: a.reassign, remove: a.remove });

/** What a list may show. A locked paper gives its name, subject, class and teacher, and nothing about what is inside. */
function card(p: Row, a: PaperAccess, me: string) {
  const base = {
    id: p.id, title: p.title, subjectId: p.subjectId, subjectName: p.subjectName, classId: p.classId, className: p.className, setterName: p.setterName, setterGone: !p.setterUserId,
    status: p.status, dueOn: p.dueOn, createdAt: p.createdAt, mine: a.isSetter, locked: !a.read, can: canOf(a),
  };
  if (!a.read) return base;
  return {
    ...base, totalMarks: p.totalMarks, questionCount: p.questionCount, reviewNote: p.reviewNote, askedBy: a.isSetter && p.createdBy !== me ? p.createdByName : null,
    submittedAt: p.submittedAt, reviewedByName: p.reviewedByName, reviewedAt: p.reviewedAt, updatedAt: p.updatedAt,
  };
}

type Action = 'create' | 'open' | 'edit' | 'print' | 'print_answers' | 'submit' | 'withdraw' | 'approve' | 'changes' | 'reassign';
/** Writes down who did what. `quiet` minutes: one line for a run of the same thing (an hour of typing is one or two "edited"). */
async function note(tx: Tx, auth: TenantAuth, paperId: string, action: Action, detail: string | null = null, quiet = 0) {
  if (quiet) {
    const recent = await tx.query(`select 1 from exam_paper_opens where paper_id = $1 and user_id = $2 and action = $3 and at > now() - make_interval(mins => $4::int) limit 1`, [paperId, auth.user.id, action, quiet]);
    if (recent.rows.length) return;
  }
  await tx.query(`insert into exam_paper_opens (institution_id, paper_id, user_id, who, action, detail) values ($1,$2,$3,$4,$5,$6)`, [auth.institutionId, paperId, auth.user.id, auth.user.fullName, action, detail]);
}

async function tell(tx: Tx, auth: TenantAuth, users: (string | null | undefined)[], id: string, text: string) {
  for (const u of new Set(users))
    if (u && u !== auth.user.id)
      await queueMessage(tx, { institutionId: auth.institutionId, channel: 'in_app', to: 'in-app', toUserId: u, template: 'exam_paper', body: text, entity: 'exam_paper_doc', entityId: id, createdBy: auth.user.id });
}
const named = (p: Row) => `${p.subjectName}${p.className ? `, ${p.className}` : ''}: ${p.title}`;

/** The people who can approve: heads of the subject's department first, otherwise the school's exam leaders. Never the setter. */
async function reviewers(tx: Tx, subjectId: string, setterUserId: string | null) {
  const heads = (await leadersOfSubject(tx, subjectId)).filter((l) => l.userId && l.userId !== setterUserId).map((l) => ({ id: l.userId!, name: l.name }));
  if (heads.length) return heads;
  return (
    await tx.query<{ id: string; name: string }>(
      `select distinct u.id, u.full_name as name from memberships m join roles r on r.id = m.role_id join users u on u.id = m.user_id
       where m.status = 'active' and r.permissions && array['exams.manage', 'assessments.manage']::text[] and ($1::uuid is null or u.id <> $1) order by u.full_name limit 12`,
      [setterUserId],
    )
  ).rows;
}

// ───── Who may set what
interface Pair { classId: string; className: string; levelName: string; subjectId: string; subjectName: string; teacherId: string | null; mine: boolean; lead: boolean }
async function pairs(tx: Tx, v: Viewer, staffId: string | null): Promise<Pair[]> {
  return (
    await tx.query<Pair>(
      `select c.id as "classId", c.name as "className", lv.name as "levelName", s.id as "subjectId", s.name as "subjectName", cs.teacher_id as "teacherId",
         coalesce(cs.teacher_id = $1::uuid, false) as mine, ($2::boolean or s.id = any($3::uuid[])) as lead
       from class_subjects cs join classes c on c.id = cs.class_id join levels lv on lv.id = c.level_id join subjects s on s.id = cs.subject_id
       where $2::boolean or cs.teacher_id = $1::uuid or s.id = any($3::uuid[]) order by lv.sort_order, c.name, s.name`,
      [staffId, v.manager, [...v.leads]],
    )
  ).rows;
}

/** Teachers a paper can be given to: working here, with an account that may set papers. */
async function setters(tx: Tx) {
  return (
    await tx.query<{ id: string; name: string; userId: string }>(
      `select st.id, st.full_name as name, st.user_id as "userId" from staff st where st.status <> 'exited' and st.user_id is not null
         and exists (select 1 from memberships m join roles r on r.id = m.role_id where m.user_id = st.user_id and m.status = 'active' and r.permissions && $1::text[])
       order by st.is_teaching desc, st.full_name`,
      [[...SETTERS]],
    )
  ).rows;
}
const NO_ACCOUNT = () => new HttpError(422, 'That teacher cannot open Owlbrain yet. Invite them first, then give them the paper.', { setterStaffId: ['Has no account yet'] });

const tertiary = (type: string) => ['university', 'college', 'tvet'].includes(type);
async function schoolOf(tx: Tx, auth: TenantAuth) {
  return (await tx.query<any>(`select name, institution_type as type, motto, phone, email, logo_url as "logoUrl", primary_color as "primaryColor" from institutions where id = $1`, [auth.institutionId])).rows[0];
}
async function termNow(tx: Tx): Promise<string> {
  const r = (await tx.query<any>(`select p.name, y.name as year from academic_periods p join academic_years y on y.id = p.academic_year_id where p.is_current limit 1`)).rows[0];
  if (!r) return '';
  return (String(r.name).includes(r.year) ? r.name : `${r.name} ${r.year}`).slice(0, 80);
}

// ════════════════ Lists
paperRoutes.get('/papers', async (c) => {
  const auth = person(c);
  return c.json(
    await tenant(auth, async (tx) => {
      if (!(await papersReady(tx))) return { available: false, papers: [], leads: false };
      const v = await paperViewer(tx, auth);
      const rows = (
        await tx.query<Row>(
          `${CARD} where $1::boolean or st.user_id = $2 or p.subject_id = any($3::uuid[])
           order by (p.status in ('draft', 'changes_requested') and p.due_on is not null) desc, p.due_on nulls last, p.updated_at desc limit 300`,
          [v.manager, v.userId, [...v.leads]],
        )
      ).rows;
      const papers = rows.map((p) => ({ p, a: paperAccess(v, p) })).filter((x) => x.a.listed).map((x) => card(x.p, x.a, v.userId));
      return { available: true, leads: v.manager || v.leads.size > 0, papers };
    }),
  );
});

paperRoutes.get('/papers/meta', async (c) => {
  const auth = person(c);
  return c.json(
    await tenant(auth, async (tx) => {
      if (!(await papersReady(tx))) return { available: false };
      const v = await paperViewer(tx, auth);
      const staffId = await myStaffId(tx, auth);
      const leads = v.manager || v.leads.size > 0;
      return {
        available: true, staffId, leads, pairs: await pairs(tx, v, staffId),
        teachers: leads ? (await setters(tx)).map(({ id, name }) => ({ id, name })) : [],
        templates: TEMPLATES,
      };
    }),
  );
});

// ════════════════ Start a paper, or ask a teacher to
const zCreate = z.object({
  classId: zUuid,
  subjectId: zUuid,
  template: z.enum(TEMPLATE_KEYS).default('blank'),
  copyOf: zUuid.optional(),
  title: z.string().trim().min(2, 'Give the paper a title').max(160).optional(),
  /** Set to ask someone else. They alone can open it until it is sent for approval. */
  setterStaffId: zUuid.optional(),
  dueOn: zDate.nullable().optional(),
  /** The sitting on the exam timetable this paper is for. */
  examPaperId: zUuid.optional(),
});

async function build(tx: Tx, auth: TenantAuth, template: TemplateKey, subjectName: string, classLabel: string, time: string | null) {
  const ctx = { lang: /kiswahili/i.test(subjectName) ? ('sw' as const) : ('en' as const), tertiary: tertiary((await schoolOf(tx, auth)).type), classLabel, term: await termNow(tx), time };
  return { content: buildTemplate(template, ctx), title: templateTitle(template, ctx) };
}

const minutesText = (m: number) => {
  const h = Math.floor(m / 60);
  return [h ? `${h} hour${h === 1 ? '' : 's'}` : '', m % 60 ? `${m % 60} minutes` : ''].filter(Boolean).join(' ');
};

paperRoutes.post('/papers', async (c) => {
  const auth = person(c);
  const input = await body(c, zCreate);
  const out = await tenant(auth, async (tx) => {
    await ready(tx);
    const v = await paperViewer(tx, auth);
    const me = await myStaffId(tx, auth);
    const pair = (await pairs(tx, v, me)).find((p) => p.classId === input.classId && p.subjectId === input.subjectId);
    if (!pair) throw forbidden('You can set papers only for the classes and subjects you teach or lead.');
    const setter = input.setterStaffId ?? me;
    if (!setter) throw new HttpError(422, 'Choose the teacher who will set this paper.', { setterStaffId: ['Choose a teacher'] });
    const other = setter !== me;
    if (other && !pair.lead) throw forbidden('Only the head of the department or a school leader can ask another teacher to set a paper.');
    const teacher = (await setters(tx)).find((s) => s.id === setter);
    if (!teacher) throw NO_ACCOUNT();

    let time: string | null = null;
    let examTitle: string | undefined;
    if (input.examPaperId) {
      const e = (
        await tx.query<any>(
          `select e.subject_id as "subjectId", e.class_id as "classId", e.label, es.name, (extract(epoch from (e.ends_at - e.starts_at)) / 60)::int as minutes
           from exam_papers e join exam_sessions es on es.id = e.session_id where e.id = $1`,
          [input.examPaperId],
        )
      ).rows[0];
      if (!e || e.subjectId !== input.subjectId || e.classId !== input.classId) throw new HttpError(422, 'That exam is for a different class or subject.');
      time = minutesText(e.minutes);
      examTitle = `${e.name}${e.label ? `, ${e.label}` : ''}`.slice(0, 160);
    }

    let content: Content;
    let title: string;
    if (input.copyOf) {
      if (other) throw new HttpError(422, 'A copy is always your own paper.');
      const src = await load(tx, auth, input.copyOf);
      if (!src.a.isSetter) throw forbidden('You can copy only your own papers.');
      content = await contentOf(tx, input.copyOf);
      content.header.term = await termNow(tx);
      if (time) content.header.time = time;
      if (src.p.classId !== input.classId) content.header.classLabel = pair.levelName;
      title = input.title ?? examTitle ?? src.p.title;
    } else {
      const t = await build(tx, auth, input.template, pair.subjectName, pair.levelName, time);
      content = t.content;
      title = input.title ?? examTitle ?? t.title;
    }
    const id = (
      await tx.query<{ id: string }>(
        `insert into exam_paper_docs (institution_id, title, subject_id, class_id, setter_staff_id, exam_paper_id, content, total_marks, question_count, due_on, created_by)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
        [auth.institutionId, title, input.subjectId, input.classId, setter, input.examPaperId ?? null, JSON.stringify(content), totalMarks(content), questionsOf(content).length, input.dueOn ?? null, auth.user.id],
      )
    ).rows[0].id;
    if (input.copyOf && imageIds(content).length) {
      // The copy gets its own pictures, so each paper's lock covers everything in it.
      const map = new Map<string, string>();
      for (const old of imageIds(content)) {
        const n = (await tx.query<{ id: string }>(`insert into exam_paper_images (institution_id, paper_id, image, uploaded_by) select institution_id, $2, image, $3 from exam_paper_images where id = $1 and paper_id = $4 returning id`, [old, id, auth.user.id, input.copyOf])).rows[0];
        if (n) map.set(old, n.id);
      }
      for (const q of questionsOf(content)) if (q.image) q.image = map.has(q.image.id) ? { ...q.image, id: map.get(q.image.id)! } : null;
      await tx.query(`update exam_paper_docs set content = $2 where id = $1`, [id, JSON.stringify(content)]);
    }
    await note(tx, auth, id, 'create', other ? `Asked ${teacher.name} to set it` : null);
    await audit(tx, auth, other ? 'paper.asked' : 'paper.created', 'exam_paper_doc', id, { subject: pair.subjectName, className: pair.className, teacher: teacher.name });
    const { p, a } = await load(tx, auth, id);
    if (other) await tell(tx, auth, [teacher.userId], id, `${auth.user.fullName} asked you to set a paper. ${named(p)}${input.dueOn ? `. Needed by ${input.dueOn}` : ''}.`);
    return card(p, a, auth.user.id);
  });
  return c.json(out, 201);
});

// ════════════════ Open
async function full(tx: Tx, auth: TenantAuth, id: string) {
  const { p, a } = await loadOpen(tx, auth, id);
  return {
    ...card(p, a, auth.user.id),
    version: p.version,
    content: await contentOf(tx, id),
    school: await schoolOf(tx, auth),
    ai: a.edit && !!activePaperAi(),
    reviewers: a.isSetter && p.status !== 'approved' ? (await reviewers(tx, p.subjectId, p.setterUserId)).map((r) => r.name) : [],
  };
}

paperRoutes.get(`/papers/:id${UUID}`, async (c) => {
  const auth = person(c);
  const id = idParam(c);
  return c.json(
    await tenant(auth, async (tx) => {
      const out = await full(tx, auth, id);
      await note(tx, auth, id, 'open', null, 1);
      return out;
    }),
  );
});

paperRoutes.get(`/papers/:id${UUID}/opens`, async (c) => {
  const auth = person(c);
  const id = idParam(c);
  return c.json(
    await tenant(auth, async (tx) => {
      await loadOpen(tx, auth, id);
      return { opens: (await tx.query(`select id, who, action, detail, at from exam_paper_opens where paper_id = $1 order by at desc, id limit 200`, [id])).rows };
    }),
  );
});

// ════════════════ Write (autosave)
paperRoutes.put(`/papers/:id${UUID}/content`, async (c) => {
  const auth = person(c);
  const id = idParam(c);
  const input = await body(c, z.object({ version: z.number().int().min(1), title: z.string().trim().min(2, 'Give the paper a title').max(160), content: zContent }));
  checkSize(input.content);
  return c.json(
    await tenant(auth, async (tx) => {
      const { p } = await loadEditable(tx, auth, id);
      if (p.version !== input.version) throw new HttpError(409, 'This paper was changed in another tab or on another phone.', { version: [String(p.version)] });
      const used = imageIds(input.content);
      if (used.length) {
        // A picture belongs to one paper: an id from anywhere else is dropped.
        const own = new Set((await tx.query<{ id: string }>(`select id from exam_paper_images where paper_id = $1 and id = any($2::uuid[])`, [id, used])).rows.map((r) => r.id));
        for (const q of questionsOf(input.content)) if (q.image && !own.has(q.image.id)) q.image = null;
      }
      const marks = totalMarks(input.content);
      const count = questionsOf(input.content).length;
      await tx.query(`update exam_paper_docs set title = $2, content = $3, total_marks = $4, question_count = $5, version = version + 1, updated_at = now() where id = $1`, [id, input.title, JSON.stringify(input.content), marks, count]);
      await note(tx, auth, id, 'edit', null, 30);
      return { version: p.version + 1, totalMarks: marks, questionCount: count };
    }),
  );
});

/** Fill an empty paper from a template (a paper someone asked for starts empty). */
paperRoutes.post(`/papers/:id${UUID}/template`, async (c) => {
  const auth = person(c);
  const id = idParam(c);
  const input = await body(c, z.object({ template: z.enum(TEMPLATE_KEYS) }));
  return c.json(
    await tenant(auth, async (tx) => {
      const { p } = await loadEditable(tx, auth, id);
      const old = await contentOf(tx, id);
      if (old.items.length) throw new HttpError(409, 'This paper already has questions.');
      const t = await build(tx, auth, input.template, p.subjectName, old.header.classLabel, old.header.time || null);
      const content: Content = { ...t.content, look: old.look };
      await tx.query(`update exam_paper_docs set content = $2, total_marks = $3, question_count = $4, version = version + 1, updated_at = now() where id = $1`, [id, JSON.stringify(content), totalMarks(content), questionsOf(content).length]);
      await note(tx, auth, id, 'edit', null, 30);
      return full(tx, auth, id);
    }),
  );
});

// ════════════════ Pictures
const MAX_IMAGE_BYTES = 1_200_000;
const zPicture = z.string({ required_error: 'Add a picture' }).max(1_700_000, 'That picture is too large. Try a smaller one.');
function parsePicture(dataUrl: string) {
  const m = IMAGE_RE.exec(dataUrl);
  if (!m) throw new HttpError(422, 'Use a JPEG, PNG or WebP picture.', { image: ['Use a JPEG, PNG or WebP picture'] });
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > MAX_IMAGE_BYTES) throw new HttpError(422, 'That picture is too large. Try a smaller one.', { image: ['Too large'] });
  const at = (from: number, to: number) => buf.subarray(from, to).toString('latin1');
  const real = m[1] === 'image/jpeg' ? buf[0] === 0xff && buf[1] === 0xd8 : m[1] === 'image/png' ? at(1, 4) === 'PNG' : at(8, 12) === 'WEBP';
  if (!real) throw new HttpError(422, 'That file is not a picture we can open. Try another one.', { image: ['Not a picture'] });
  return { mediaType: m[1] as 'image/jpeg' | 'image/png' | 'image/webp', base64: m[2] };
}

paperRoutes.post(`/papers/:id${UUID}/images`, async (c) => {
  const auth = person(c);
  const id = idParam(c);
  const input = await body(c, z.object({ image: zPicture }));
  parsePicture(input.image);
  const out = await tenant(auth, async (tx) => {
    await loadEditable(tx, auth, id);
    const count = async () => (await tx.query<{ n: number }>(`select count(*)::int as n from exam_paper_images where paper_id = $1`, [id])).rows[0].n;
    if ((await count()) >= MAX_IMAGES) {
      // Pictures taken out of the paper a while ago no longer count.
      await tx.query(`delete from exam_paper_images where paper_id = $1 and created_at < now() - interval '30 minutes' and not (id = any($2::uuid[]))`, [id, imageIds(await contentOf(tx, id))]);
      if ((await count()) >= MAX_IMAGES) throw new HttpError(422, `A paper can have up to ${MAX_IMAGES} pictures.`);
    }
    return (await tx.query<{ id: string }>(`insert into exam_paper_images (institution_id, paper_id, image, uploaded_by) values ($1,$2,$3,$4) returning id`, [auth.institutionId, id, input.image, auth.user.id])).rows[0];
  });
  return c.json(out, 201);
});

paperRoutes.get(`/papers/:id${UUID}/images/:imageId${UUID}`, async (c) => {
  const auth = person(c);
  const id = idParam(c);
  const imageId = idParam(c, 'imageId');
  const row = await tenant(auth, async (tx) => {
    await loadOpen(tx, auth, id);
    return (await tx.query<{ image: string }>(`select image from exam_paper_images where id = $1 and paper_id = $2`, [imageId, id])).rows[0];
  });
  const m = row && IMAGE_RE.exec(row.image);
  if (!m) throw new HttpError(404, 'Picture not found');
  // Short and tied to the session: someone else on the same computer must not get it from the cache.
  return c.body(Buffer.from(m[2], 'base64'), 200, { 'Content-Type': m[1], 'Cache-Control': 'private, max-age=600', Vary: 'Cookie' });
});

// ════════════════ Send, take back, approve, ask for changes
paperRoutes.post(`/papers/:id${UUID}/submit`, async (c) => {
  const auth = person(c);
  const id = idParam(c);
  const input = await body(c, z.object({ version: z.number().int().min(1) }));
  return c.json(
    await tenant(auth, async (tx) => {
      const { p } = await loadEditable(tx, auth, id);
      if (p.version !== input.version) throw new HttpError(409, 'This paper was changed in another tab or on another phone. Open it again, then send it.');
      const content = await contentOf(tx, id);
      const qs = questionsOf(content);
      if (!qs.length) throw new HttpError(422, 'Add at least one question first.');
      const empty = qs.flatMap((q, i) => (isEmpty(q) ? [i + 1] : []));
      if (empty.length === 1) throw new HttpError(422, `Question ${empty[0]} is empty. Write it or delete it.`);
      if (empty.length) throw new HttpError(422, `${empty.length} questions are empty (${empty.slice(0, 6).join(', ')}${empty.length > 6 ? '…' : ''}). Write them or delete them.`);
      await tx.query(`update exam_paper_docs set status = 'submitted', submitted_at = now(), review_note = null, reviewed_by = null, reviewed_at = null, updated_at = now() where id = $1`, [id]);
      await tx.query(`delete from exam_paper_images where paper_id = $1 and not (id = any($2::uuid[]))`, [id, imageIds(content)]);
      await note(tx, auth, id, 'submit');
      await audit(tx, auth, 'paper.submitted', 'exam_paper_doc', id, { marks: p.totalMarks, questions: qs.length });
      await tell(tx, auth, (await reviewers(tx, p.subjectId, p.setterUserId)).map((r) => r.id), id, `${p.setterName} sent a paper for approval. ${named(p)}.`);
      return full(tx, auth, id);
    }),
  );
});

paperRoutes.post(`/papers/:id${UUID}/withdraw`, async (c) => {
  const auth = person(c);
  const id = idParam(c);
  return c.json(
    await tenant(auth, async (tx) => {
      const { a } = await loadOpen(tx, auth, id, true);
      if (!a.isSetter) throw forbidden('Only the teacher setting this paper can take it back.');
      if (!a.withdraw) throw new HttpError(409, 'Only a paper waiting for approval can be taken back.');
      await tx.query(`update exam_paper_docs set status = 'draft', submitted_at = null, updated_at = now() where id = $1`, [id]);
      await note(tx, auth, id, 'withdraw');
      await audit(tx, auth, 'paper.withdrawn', 'exam_paper_doc', id);
      return full(tx, auth, id);
    }),
  );
});

paperRoutes.post(`/papers/:id${UUID}/approve`, async (c) => {
  const auth = person(c);
  const id = idParam(c);
  return c.json(
    await tenant(auth, async (tx) => {
      const { p, a } = await loadOpen(tx, auth, id, true);
      if (p.status !== 'submitted') throw new HttpError(409, p.status === 'approved' ? 'This paper is already approved.' : 'This paper has not been sent for approval yet.');
      if (!a.approve) throw forbidden(a.isSetter ? 'Someone else must approve your own paper.' : undefined);
      await tx.query(`update exam_paper_docs set status = 'approved', reviewed_by = $2, reviewed_at = now(), review_note = null, updated_at = now() where id = $1`, [id, auth.user.id]);
      await note(tx, auth, id, 'approve');
      await audit(tx, auth, 'paper.approved', 'exam_paper_doc', id, { own: a.isSetter });
      await tell(tx, auth, [p.setterUserId], id, `Your paper was approved and is ready to print. ${named(p)}.`);
      return full(tx, auth, id);
    }),
  );
});

/** Send it back with a note. The paper is the teacher's again, so the reviewer can no longer open it. */
paperRoutes.post(`/papers/:id${UUID}/changes`, async (c) => {
  const auth = person(c);
  const id = idParam(c);
  const input = await body(c, z.object({ note: z.string().trim().min(3, 'Write a few words so the teacher knows what to change').max(500) }));
  return c.json(
    await tenant(auth, async (tx) => {
      const { p, a } = await loadOpen(tx, auth, id, true);
      if (!a.askChanges) throw a.isSetter ? forbidden('This is your own paper. Take it back if you want to change it.') : forbidden();
      await tx.query(`update exam_paper_docs set status = 'changes_requested', review_note = $2, reviewed_by = $3, reviewed_at = now(), updated_at = now() where id = $1`, [id, input.note, auth.user.id]);
      await note(tx, auth, id, 'changes', input.note);
      await audit(tx, auth, 'paper.changes_requested', 'exam_paper_doc', id, { wasApproved: p.status === 'approved' });
      await tell(tx, auth, [p.setterUserId], id, `Please change your paper. ${named(p)}. ${input.note}`);
      const x = await load(tx, auth, id);
      return card(x.p, x.a, auth.user.id);
    }),
  );
});

// ════════════════ Give it to another teacher
paperRoutes.post(`/papers/:id${UUID}/reassign`, async (c) => {
  const auth = person(c);
  const id = idParam(c);
  const input = await body(c, z.object({ setterStaffId: zUuid }));
  return c.json(
    await tenant(auth, async (tx) => {
      const { p, a } = await load(tx, auth, id, true);
      if (!a.reviewer) throw forbidden('Only the head of the department or a school leader can give a paper to another teacher.');
      if (!a.reassign) throw new HttpError(409, 'Only a paper that is still being written can be given to another teacher.');
      const to = (await setters(tx)).find((s) => s.id === input.setterStaffId);
      if (!to) throw NO_ACCOUNT();
      if (to.id === p.setterStaffId) throw new HttpError(422, `${to.name} is already setting this paper.`, { setterStaffId: ['Already has it'] });
      // Otherwise the lock would mean nothing: any leader could move a paper to themselves and read it.
      if (to.userId === auth.user.id) throw forbidden('You cannot take over a paper someone else is writing. Give it to another teacher, or start your own.');
      // A new version, so a tab the first teacher left open cannot save over the new teacher's work.
      await tx.query(`update exam_paper_docs set setter_staff_id = $2, version = version + 1, updated_at = now() where id = $1`, [id, to.id]);
      await note(tx, auth, id, 'reassign', `From ${p.setterName ?? 'nobody'} to ${to.name}`);
      await audit(tx, auth, 'paper.reassigned', 'exam_paper_doc', id, { from: p.setterName, to: to.name });
      await tell(tx, auth, [to.userId], id, `${auth.user.fullName} gave you a paper to set. ${named(p)}.`);
      await tell(tx, auth, [p.setterUserId], id, `${named(p)} is now being set by ${to.name}.`);
      const x = await load(tx, auth, id);
      return card(x.p, x.a, auth.user.id);
    }),
  );
});

/** Written down before the print window opens. */
paperRoutes.post(`/papers/:id${UUID}/print`, async (c) => {
  const auth = person(c);
  const id = idParam(c);
  const input = await body(c, z.object({ what: z.enum(['paper', 'answers']).default('paper') }));
  await tenant(auth, async (tx) => {
    await loadOpen(tx, auth, id);
    await note(tx, auth, id, input.what === 'answers' ? 'print_answers' : 'print');
    await audit(tx, auth, 'paper.printed', 'exam_paper_doc', id, { what: input.what });
  });
  return c.json({ ok: true });
});

paperRoutes.delete(`/papers/:id${UUID}`, async (c) => {
  const auth = person(c);
  const id = idParam(c);
  await tenant(auth, async (tx) => {
    const { p, a, v } = await load(tx, auth, id, true);
    if (!a.remove) throw a.read ? new HttpError(409, 'Only the teacher setting a paper can delete it, while it is still being written.') : forbidden(lockedText(p, v));
    await tx.query(`delete from exam_paper_docs where id = $1`, [id]);
    await audit(tx, auth, 'paper.deleted', 'exam_paper_doc', id, { title: p.title, subject: p.subjectName, questions: p.questionCount });
    if (!a.isSetter) await tell(tx, auth, [p.setterUserId], id, `You no longer need to set this paper. ${named(p)}.`);
  });
  return c.json({ ok: true });
});

// ════════════════ Optional AI help: ideas the teacher picks from
async function mayAsk(tx: Tx, auth: TenantAuth, id: string) {
  const { p } = await loadEditable(tx, auth, id);
  if (!activePaperAi()) throw new HttpError(404, 'Question ideas are not switched on for this school.');
  const n = (await tx.query<{ n: number }>(`select count(*)::int as n from audit_log where actor_user_id = $1 and action = 'paper.ai_ideas' and created_at > now() - interval '1 hour'`, [auth.user.id])).rows[0].n;
  if (n >= 20) throw new HttpError(429, 'That is a lot of ideas in one hour. Try again later.');
  await audit(tx, auth, 'paper.ai_ideas', 'exam_paper_doc', id);
  const level = p.classId ? (await tx.query<{ name: string }>(`select lv.name from classes c join levels lv on lv.id = c.level_id where c.id = $1`, [p.classId])).rows[0]?.name : null;
  return { subject: p.subjectName, level: level ?? 'not given', lang: (await contentOf(tx, id)).lang };
}
async function ideas(run: () => Promise<unknown>, max: number, none: string) {
  let questions;
  try {
    questions = validateQuestions(await run(), max);
  } catch (e) {
    console.error('[papers] AI help failed:', e instanceof Error ? e.message.slice(0, 200) : 'unknown');
    throw new HttpError(502, 'The helper is not answering right now. Try again in a minute.');
  }
  if (!questions.length) throw new HttpError(422, none);
  return { questions };
}

paperRoutes.post(`/papers/:id${UUID}/ai/suggest`, async (c) => {
  const auth = person(c);
  const id = idParam(c);
  const input = await body(
    c,
    z.object({ topic: z.string().trim().min(2, 'What should the questions be about?').max(200), count: z.number().int().min(1).max(10).default(5), type: z.enum(['mixed', ...AI_TYPES]).default('mixed'), difficulty: z.enum(['easy', 'medium', 'hard']).default('medium') }),
  );
  const about = await tenant(auth, (tx) => mayAsk(tx, auth, id));
  // The wait happens outside any database transaction.
  return c.json(await ideas(() => activePaperAi()!.suggest({ ...about, ...input }), input.count, 'No ideas came back. Try other words for the topic.'));
});

paperRoutes.post(`/papers/:id${UUID}/ai/photo`, async (c) => {
  const auth = person(c);
  const id = idParam(c);
  const input = await body(c, z.object({ image: zPicture }));
  const image = parsePicture(input.image);
  await tenant(auth, (tx) => mayAsk(tx, auth, id));
  return c.json(await ideas(() => activePaperAi()!.readPhoto(image), 12, 'No questions could be read. Take the photo closer, in good light.'));
});
