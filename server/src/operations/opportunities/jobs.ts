import { Hono } from 'hono';
import { z } from 'zod';
import { withSystem, type Tx } from '../../core/db/client.js';
import { audit, can, requirePerm, tenant, type Env, type TenantAuth } from '../../core/identity/context.js';
import { body, HttpError, zUuid } from '../../core/lib/http.js';
import { localDate } from '../../core/lib/time.js';
import { checkText, futureOrNull, JOB_PERMS, needReady, opportunitiesReady, tellSchool, zDay, zLines } from './shared.js';

/** Job openings and the people who applied. */
export const jobRoutes = new Hono<Env>();
const guard = (c: any) => requirePerm(c, ...JOB_PERMS);

export const KEEP_MONTHS = 12;
let cleanedAt = 0;
/** Deletes applicants (with their papers and our notes) after 12 months, and papers of forms never sent after two days. At most once an hour. */
export async function cleanApplicants(force = false) {
  if (!force && Date.now() - cleanedAt < 60 * 60_000) return;
  cleanedAt = Date.now();
  await withSystem(async (tx) => {
    if (!(await opportunitiesReady(tx))) return;
    await tx.query(`delete from job_applications where created_at < now() - interval '${KEEP_MONTHS} months'`);
    await tx.query(`delete from job_files where application_id is null and created_at < now() - interval '2 days'`);
  }).catch((e) => console.error('[jobs] clean-up failed', (e as Error).message));
}

const JOB_COLS = `j.id, j.title, j.is_teaching as "isTeaching", j.subjects, j.employment_type as "employmentType", j.about, j.requirements, j.ask_tsc as "askTsc", j.pay, j.starts_on as "startsOn", j.deadline, j.places,
  j.status, j.listed, j.published_at as "publishedAt", j.taken_down_at as "takenDownAt", j.taken_down_reason as "takenDownReason", j.created_at as "createdAt"`;
const stateOf = (j: any, today: string) => (j.takenDownAt ? 'taken_down' : j.status === 'open' && j.deadline && j.deadline < today ? 'ended' : j.status);

jobRoutes.get('/jobs', async (c) => {
  const auth = requirePerm(c, 'staff.manage', 'attendance.clock', 'staff.view');
  const manage = can(auth, ...JOB_PERMS);
  if (manage) await cleanApplicants();
  return c.json(
    await tenant(auth, async (tx) => {
      if (!(await opportunitiesReady(tx))) return { available: false, canManage: manage, jobs: [] };
      const today = localDate();
      const counts = manage
        ? `, (select count(*)::int from job_applications a where a.job_id = j.id) as applicants, (select count(*)::int from job_applications a where a.job_id = j.id and a.stage = 'new') as "newApplicants",
             (select count(*)::int from job_applications a where a.job_id = j.id and a.stage = 'hired') as hired`
        : '';
      const rows = (
        await tx.query<any>(
          `select ${JOB_COLS}${counts} from job_openings j ${manage ? '' : `where j.status = 'open' and j.taken_down_at is null and (j.deadline is null or j.deadline >= $1)`} order by (j.status = 'open') desc, j.created_at desc limit 200`,
          manage ? [] : [today],
        )
      ).rows;
      return { available: true, canManage: manage, jobs: rows.map((j) => ({ ...j, state: stateOf(j, today) })) };
    }),
  );
});

const jobSchema = z.object({
  title: z.string().trim().min(3, 'What is the job?').max(120),
  isTeaching: z.boolean().default(true),
  subjects: zLines(8, 60),
  employmentType: z.enum(['permanent', 'bom', 'contract', 'intern', 'part_time', 'casual'], { errorMap: () => ({ message: 'Choose one' }) }),
  about: z.string().trim().max(1500).default(''),
  requirements: zLines(15),
  askTsc: z.boolean().default(false),
  pay: z.string().trim().max(120).nullish().transform((v) => v || null),
  startsOn: zDay,
  deadline: zDay,
  places: z.number({ invalid_type_error: 'Enter a number' }).int().min(1, 'At least 1').max(500).default(1),
  listed: z.boolean().default(true),
  publish: z.boolean().default(false),
  tellStaff: z.boolean().default(false),
});

async function saveJob(tx: Tx, auth: TenantAuth, v: z.infer<typeof jobSchema>, id: string | null) {
  await needReady(tx);
  const old = id ? (await tx.query<any>(`select status, taken_down_at from job_openings where id = $1 for update`, [id])).rows[0] : null;
  if (id && !old) throw new HttpError(404, 'This job was not found');
  if (old?.taken_down_at) throw new HttpError(409, 'Owlbrain took this post down, so it cannot be changed or published again. Contact Owlbrain support.');
  const open = v.publish || old?.status === 'open';
  if (open) {
    futureOrNull(v.deadline);
    await checkText(tx, { title: v.title, about: v.about, requirements: v.requirements.join('; '), pay: v.pay });
  }
  const status = open ? 'open' : (old?.status ?? 'draft');
  const vals = [v.title, v.isTeaching, v.isTeaching ? v.subjects : [], v.employmentType, v.about, v.requirements, v.askTsc, v.pay, v.startsOn, v.deadline, v.places, v.listed, status];
  const jid = old
    ? (
        await tx.query<{ id: string }>(
          `update job_openings set title=$1, is_teaching=$2, subjects=$3, employment_type=$4, about=$5, requirements=$6, ask_tsc=$7, pay=$8, starts_on=$9, deadline=$10, places=$11, listed=$12, status=$13,
             published_at = case when $13::text = 'open' then coalesce(published_at, now()) else published_at end, updated_at = now() where id = $14 returning id`,
          [...vals, id],
        )
      ).rows[0].id
    : (
        await tx.query<{ id: string }>(
          `insert into job_openings (title, is_teaching, subjects, employment_type, about, requirements, ask_tsc, pay, starts_on, deadline, places, listed, status, published_at, institution_id, created_by)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13, case when $13::text = 'open' then now() end, $14, $15) returning id`,
          [...vals, auth.institutionId, auth.user.id],
        )
      ).rows[0].id;
  const published = open && old?.status !== 'open';
  await audit(tx, auth, published ? 'job.published' : old ? 'job.edited' : 'job.created', 'job_opening', jid, { title: v.title });
  return { id: jid, status, published };
}
async function saved(auth: TenantAuth, v: z.infer<typeof jobSchema>, id: string | null) {
  const r = await tenant(auth, (tx) => saveJob(tx, auth, v, id));
  if (r.published && v.tellStaff) await tellSchool(auth.institutionId, ['attendance.clock'], { template: 'job_opening', body: `We are looking for: ${v.title}. Tell someone who would be good at it.`, entity: 'job_opening', entityId: r.id, not: auth.user.id });
  return { id: r.id, status: r.status };
}
jobRoutes.post('/jobs', async (c) => {
  const auth = guard(c);
  return c.json(await saved(auth, await body(c, jobSchema), null), 201);
});
jobRoutes.put('/jobs/:id', async (c) => {
  const auth = guard(c);
  const id = zUuid.parse(c.req.param('id'));
  return c.json(await saved(auth, await body(c, jobSchema), id));
});
jobRoutes.post('/jobs/:id/close', async (c) => {
  const auth = guard(c);
  const id = zUuid.parse(c.req.param('id'));
  await tenant(auth, async (tx) => {
    await needReady(tx);
    if (!(await tx.query(`update job_openings set status = 'closed', updated_at = now() where id = $1 and status = 'open' returning id`, [id])).rows.length) throw new HttpError(409, 'This job is not open');
    await audit(tx, auth, 'job.closed', 'job_opening', id);
  });
  return c.json({ ok: true });
});
jobRoutes.delete('/jobs/:id', async (c) => {
  const auth = guard(c);
  const id = zUuid.parse(c.req.param('id'));
  await tenant(auth, async (tx) => {
    await needReady(tx);
    const r = await tx.query(`delete from job_openings j where j.id = $1 and j.status = 'draft' and not exists (select 1 from job_applications a where a.job_id = j.id) returning id`, [id]);
    if (!r.rows.length) throw new HttpError(409, 'Only a draft can be deleted. Close this job instead.');
    await audit(tx, auth, 'job.deleted', 'job_opening', id);
  });
  return c.json({ ok: true });
});

// ───────────────────────── Applicants
const STAGES = ['new', 'shortlist', 'interview', 'hired', 'declined'] as const;

jobRoutes.get('/jobs/:id/applicants', async (c) => {
  const auth = guard(c);
  const id = zUuid.parse(c.req.param('id'));
  return c.json(
    await tenant(auth, async (tx) => {
      await needReady(tx);
      const job = (await tx.query<any>(`select ${JOB_COLS} from job_openings j where j.id = $1`, [id])).rows[0];
      if (!job) throw new HttpError(404, 'This job was not found');
      const applicants = (
        await tx.query<any>(
          `select a.id, a.reference, a.name, a.phone, a.email, a.tsc_no as "tscNo", a.meets, a.note, a.stage, a.stage_at as "stageAt", a.notes, a.staff_id as "staffId", a.created_at as "createdAt",
             coalesce((select json_agg(json_build_object('id', f.id, 'name', f.name, 'mime', f.mime, 'bytes', f.bytes) order by f.created_at) from job_files f where f.application_id = a.id), '[]') as files
           from job_applications a where a.job_id = $1 order by a.created_at desc limit 1000`,
          [id],
        )
      ).rows.map((a) => ({ ...a, notes: typeof a.notes === 'string' ? JSON.parse(a.notes) : a.notes, files: typeof a.files === 'string' ? JSON.parse(a.files) : a.files }));
      return { job: { ...job, state: stateOf(job, localDate()) }, applicants, keepMonths: KEEP_MONTHS };
    }),
  );
});

async function applicant(tx: Tx, id: string) {
  await needReady(tx);
  const a = (await tx.query<any>(`select id, job_id, reference, stage from job_applications where id = $1 for update`, [id])).rows[0];
  if (!a) throw new HttpError(404, 'This person was not found');
  return a;
}

jobRoutes.post('/jobs/applicants/:id/stage', async (c) => {
  const auth = guard(c);
  const id = zUuid.parse(c.req.param('id'));
  const { stage } = await body(c, z.object({ stage: z.enum(STAGES) }));
  await tenant(auth, async (tx) => {
    const a = await applicant(tx, id);
    if (a.stage === stage) return;
    await tx.query(`update job_applications set stage = $2, stage_at = now() where id = $1`, [id, stage]);
    await audit(tx, auth, 'job_application.stage', 'job_application', id, { reference: a.reference, from: a.stage, to: stage });
  });
  return c.json({ ok: true });
});

/** Notes are for the school only: the applicant never sees them. */
jobRoutes.post('/jobs/applicants/:id/note', async (c) => {
  const auth = guard(c);
  const id = zUuid.parse(c.req.param('id'));
  const { text } = await body(c, z.object({ text: z.string().trim().min(1, 'Write a note').max(800) }));
  await tenant(auth, async (tx) => {
    await applicant(tx, id);
    await tx.query(`update job_applications set notes = notes || $2::jsonb where id = $1`, [id, JSON.stringify([{ by: auth.user.fullName, at: new Date().toISOString(), text }])]);
  });
  return c.json({ ok: true }, 201);
});

/** Remembers which staff member this person became, after "Add staff". */
jobRoutes.post('/jobs/applicants/:id/staff', async (c) => {
  const auth = guard(c);
  const id = zUuid.parse(c.req.param('id'));
  const { staffId } = await body(c, z.object({ staffId: zUuid }));
  await tenant(auth, async (tx) => {
    const a = await applicant(tx, id);
    if (!(await tx.query(`select 1 from staff where id = $1`, [staffId])).rows.length) throw new HttpError(422, 'Staff member not found');
    await tx.query(`update job_applications set staff_id = $2, stage = 'hired', stage_at = case when stage = 'hired' then stage_at else now() end where id = $1`, [id, staffId]);
    await audit(tx, auth, 'job_application.hired', 'job_application', id, { reference: a.reference, staffId });
  });
  return c.json({ ok: true });
});

/** Deletes one person's details now, for example when they ask for it. */
jobRoutes.delete('/jobs/applicants/:id', async (c) => {
  const auth = guard(c);
  const id = zUuid.parse(c.req.param('id'));
  await tenant(auth, async (tx) => {
    const a = await applicant(tx, id);
    await tx.query(`delete from job_applications where id = $1`, [id]);
    await audit(tx, auth, 'job_application.deleted', 'job_application', id, { reference: a.reference });
  });
  return c.json({ ok: true });
});

jobRoutes.get('/jobs/files/:id', async (c) => {
  const auth = guard(c);
  const id = zUuid.parse(c.req.param('id'));
  const f = await tenant(auth, async (tx) => {
    await needReady(tx);
    return (await tx.query<{ name: string; mime: string; data: string }>(`select name, mime, data from job_files where id = $1 and application_id is not null`, [id])).rows[0];
  });
  if (!f) throw new HttpError(404, 'Paper not found');
  // Photos open in the browser; a stranger's PDF is always saved, never run inside our own pages.
  return c.body(Buffer.from(f.data, 'base64'), 200, {
    'Content-Type': f.mime,
    'Content-Disposition': `${f.mime === 'application/pdf' ? 'attachment' : 'inline'}; filename="${f.name.replace(/[^\w .()-]/g, '_')}"`,
    'Cache-Control': 'private, no-store',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  });
});
