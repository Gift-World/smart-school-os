import { departmentsReady } from '../departments/service.js';
import { Hono } from 'hono';
import { z } from 'zod';
import { requirePerm, requireTenant, tenant, audit, type Env } from '../../core/identity/context.js';
import { body, HttpError, zDate, zPhone, zOptEmail, zUuid, isUniqueViolation } from '../../core/lib/http.js';
import { presetFor, suggestedPeriods, type InstitutionType } from './presets.js';
import { clock } from '../../core/lib/time.js';
import type { Tx } from '../../core/db/client.js';

function isValidTimezone(tz: string) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export const academicRoutes = new Hono<Env>();

async function institutionType(tx: Tx, id: string) {
  return (await tx.query<{ institution_type: InstitutionType }>('select institution_type from institutions where id = $1', [id])).rows[0].institution_type;
}

// ───── Institution profile
academicRoutes.get('/institution', async (c) => {
  const auth = requireTenant(c);
  return c.json(
    await tenant(auth, async (tx) => (await tx.query(`select id, name, institution_type as type, curriculum, region, motto, phone, email, logo_url as "logoUrl", primary_color as "primaryColor", country, currency, locale, timezone from institutions where id = $1`, [auth.institutionId])).rows[0]),
  );
});

academicRoutes.patch('/institution', async (c) => {
  const auth = requirePerm(c, 'institution.manage');
  const input = await body(
    c,
    z.object({
      name: z.string().trim().min(3).max(120).optional(),
      motto: z.string().trim().max(160).optional(),
      region: z.string().trim().max(60).optional(),
      phone: zPhone.optional(),
      email: zOptEmail,
      primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a hex colour like #4f46e5').optional(),
      logoUrl: z.union([z.string().url().startsWith('https://'), z.string().regex(/^\/api\/public\/logos\/[0-9a-f-]{36}$/), z.literal('')]).optional(),
      currency: z.string().regex(/^[A-Z]{3}$/, 'Use an ISO currency code like KES').optional(),
      locale: z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/, 'Use a locale like en-KE or sw-KE').optional(),
      timezone: z.string().refine(isValidTimezone, 'Unknown timezone').optional(),
    }),
  );
  await tenant(auth, async (tx) => {
    await tx.query(
      `update institutions set name = coalesce($2, name), motto = coalesce($3, motto), region = coalesce($4, region),
         phone = coalesce($5, phone), email = coalesce($6, email), primary_color = coalesce($7, primary_color),
         logo_url = case when $8::text is null then logo_url when $8 = '' then null else $8 end,
         currency = coalesce($9, currency), locale = coalesce($10, locale), timezone = coalesce($11, timezone)
       where id = $1`,
      [auth.institutionId, input.name ?? null, input.motto ?? null, input.region ?? null, input.phone ?? null, input.email ?? null, input.primaryColor ?? null, input.logoUrl ?? null, input.currency ?? null, input.locale ?? null, input.timezone ?? null],
    );
    await audit(tx, auth, 'institution.updated', 'institution', auth.institutionId, input);
  });
  return c.json({ ok: true });
});

// ───── Setup checklist (onboarding progress)
academicRoutes.get('/setup/checklist', async (c) => {
  const auth = requireTenant(c);
  const r = await tenant(auth, async (tx) => (
    await tx.query<any>(`select
      (select count(*) from levels)::int as levels,
      (select count(*) from academic_years)::int as years,
      (select count(*) from staff where status <> 'exited')::int as staff,
      (select count(*) from invitations where staff_id is not null)::int as invites,
      (select count(*) from classes)::int as classes,
      (select count(*) from classes where class_teacher_id is null)::int as classes_without_teacher,
      (select count(*) from students where status = 'active')::int as students,
      (select configured from attendance_policies limit 1) as attendance_configured`)
  ).rows[0]);
  const steps = [
    { key: 'structure', label: 'Set up the school', done: r.levels > 0 && r.years > 0, href: '/app/setup/academics' },
    { key: 'staff', label: 'Add and invite staff', done: r.staff > 1 || r.invites > 0, href: '/app/staff' },
    { key: 'classes', label: 'Create classes', done: r.classes > 0, href: '/app/classes' },
    { key: 'teachers', label: 'Assign class teachers', done: r.classes > 0 && r.classes_without_teacher === 0, href: '/app/classes' },
    { key: 'students', label: 'Register learners', done: r.students > 0, href: '/app/students' },
    { key: 'attendance', label: 'Set the school day times', done: !!r.attendance_configured, href: '/app/settings/attendance' },
  ];
  return c.json({ steps, complete: steps.every((s) => s.done), counts: r });
});

// ───── Academic structure
academicRoutes.get('/academics', async (c) => {
  const auth = requireTenant(c);
  return c.json(
    await tenant(auth, async (tx) => {
      const homes = (await departmentsReady(tx)) ? (await tx.query<{ s: string; d: string }>('select subject_id as s, department_id as d from department_subjects')).rows : [];
      const home = new Map(homes.map((x) => [x.s, x.d]));
      return {
      years: (await tx.query(`select id, name, starts_on as "startsOn", ends_on as "endsOn", is_current as "isCurrent" from academic_years order by starts_on desc`)).rows,
      periods: (await tx.query(`select id, academic_year_id as "academicYearId", kind, name, starts_on as "startsOn", ends_on as "endsOn", is_current as "isCurrent" from academic_periods order by starts_on`)).rows,
      levels: (await tx.query(`select l.id, l.name, l.stage, l.sort_order as "sortOrder", (select count(*) from classes c where c.level_id = l.id)::int as classes from levels l order by sort_order, name`)).rows,
      subjects: (await tx.query<any>(`select id, name, code, kind, stages from subjects order by name`)).rows.map((x) => ({ ...x, departmentId: home.get(x.id) ?? null })),
      departments: (await tx.query(`select id, name, kind from departments order by name`)).rows,
      };
    }),
  );
});

academicRoutes.get('/academics/preset', async (c) => {
  const auth = requirePerm(c, 'academics.manage');
  const type = await tenant(auth, (tx) => institutionType(tx, auth.institutionId));
  const preset = presetFor(type);
  const now = clock.now();
  const year = now.getUTCMonth() >= 10 ? now.getUTCFullYear() + 1 : now.getUTCFullYear();
  return c.json({ type, ...preset, year, periods: suggestedPeriods(preset.periodKind, year) });
});

const structureSchema = z.object({
  yearName: z.string().trim().min(4).max(20),
  periods: z
    .array(z.object({ name: z.string().trim().min(2).max(40), startsOn: zDate, endsOn: zDate }))
    .min(1, 'Add at least one term or semester')
    .max(4)
    .refine((ps) => ps.every((p) => p.endsOn > p.startsOn), 'Each period must end after it starts'),
  levels: z.array(z.object({ name: z.string().trim().min(1).max(40), stage: z.enum(['pre_primary', 'lower_primary', 'upper_primary', 'junior', 'senior', 'secondary', 'tertiary']) })).min(1, 'Choose at least one level'),
  subjects: z.array(z.object({ name: z.string().trim().min(2).max(60), kind: z.enum(['learning_area', 'subject', 'unit', 'course']), stages: z.array(z.string()) })).default([]),
  departments: z.array(z.string().trim().min(2).max(60)).default([]),
});

/** Applies the onboarding academic structure. Safe to re-run: existing names are kept. */
academicRoutes.post('/academics/structure', async (c) => {
  const auth = requirePerm(c, 'academics.manage');
  const input = await body(c, structureSchema);
  const kind = (await tenant(auth, (tx) => institutionType(tx, auth.institutionId))) === 'university' ? 'semester' : 'term';
  await tenant(auth, async (tx) => {
    const startsOn = input.periods.map((p) => p.startsOn).sort()[0];
    const endsOn = input.periods.map((p) => p.endsOn).sort().at(-1)!;
    const anyCurrent = (await tx.query('select 1 from academic_years where is_current')).rows.length > 0;
    const year = (
      await tx.query<{ id: string }>(
        `insert into academic_years (institution_id, name, starts_on, ends_on, is_current) values ($1,$2,$3,$4,$5)
         on conflict (institution_id, name) do update set starts_on = excluded.starts_on, ends_on = excluded.ends_on returning id`,
        [auth.institutionId, input.yearName, startsOn, endsOn, !anyCurrent],
      )
    ).rows[0];
    const today = clock.now().toISOString().slice(0, 10);
    for (const p of input.periods) {
      const exists = (await tx.query('select 1 from academic_periods where academic_year_id = $1 and name = $2', [year.id, p.name])).rows.length;
      if (!exists)
        await tx.query(`insert into academic_periods (institution_id, academic_year_id, kind, name, starts_on, ends_on, is_current) values ($1,$2,$3,$4,$5,$6,$7)`, [
          auth.institutionId, year.id, kind, p.name, p.startsOn, p.endsOn, p.startsOn <= today && today <= p.endsOn,
        ]);
    }
    for (const [i, l] of input.levels.entries())
      await tx.query(`insert into levels (institution_id, name, stage, sort_order) values ($1,$2,$3,$4) on conflict (institution_id, name) do nothing`, [auth.institutionId, l.name, l.stage, i]);
    for (const s of input.subjects)
      await tx.query(`insert into subjects (institution_id, name, kind, stages) values ($1,$2,$3,$4) on conflict (institution_id, name) do nothing`, [auth.institutionId, s.name, s.kind, s.stages]);
    for (const d of input.departments)
      await tx.query(`insert into departments (institution_id, name) values ($1,$2) on conflict (institution_id, name) do nothing`, [auth.institutionId, d]);
    await audit(tx, auth, 'academics.structure_applied', 'academic_year', year.id, { levels: input.levels.length, subjects: input.subjects.length });
  });
  return c.json({ ok: true }, 201);
});

academicRoutes.post('/academics/levels', async (c) => {
  const auth = requirePerm(c, 'academics.manage');
  const input = await body(c, z.object({ name: z.string().trim().min(1).max(40), stage: z.enum(['pre_primary', 'lower_primary', 'upper_primary', 'junior', 'senior', 'secondary', 'tertiary']) }));
  try {
    const row = await tenant(auth, async (tx) => {
      const r = (await tx.query<{ id: string }>(`insert into levels (institution_id, name, stage, sort_order) values ($1,$2,$3,(select coalesce(max(sort_order),0)+1 from levels)) returning id`, [auth.institutionId, input.name, input.stage])).rows[0];
      await audit(tx, auth, 'level.created', 'level', r.id, input);
      return r;
    });
    return c.json(row, 201);
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'A level with that name already exists', { name: ['Already exists'] });
    throw e;
  }
});

academicRoutes.post('/academics/subjects', async (c) => {
  const auth = requirePerm(c, 'academics.manage');
  const input = await body(c, z.object({ name: z.string().trim().min(2).max(60), code: z.string().trim().max(12).optional(), kind: z.enum(['learning_area', 'subject', 'unit', 'course']), stages: z.array(z.string()).default([]) }));
  try {
    const row = await tenant(auth, async (tx) => {
      const r = (await tx.query<{ id: string }>(`insert into subjects (institution_id, name, code, kind, stages) values ($1,$2,$3,$4,$5) returning id`, [auth.institutionId, input.name, input.code ?? null, input.kind, input.stages])).rows[0];
      await audit(tx, auth, 'subject.created', 'subject', r.id, input);
      return r;
    });
    return c.json(row, 201);
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'That learning area already exists', { name: ['Already exists'] });
    throw e;
  }
});

academicRoutes.post('/academics/periods/:id/current', async (c) => {
  const auth = requirePerm(c, 'academics.manage');
  const id = zUuid.parse(c.req.param('id'));
  await tenant(auth, async (tx) => {
    const p = (await tx.query<{ academic_year_id: string }>('select academic_year_id from academic_periods where id = $1', [id])).rows[0];
    if (!p) throw new HttpError(404, 'Term not found');
    await tx.query('update academic_periods set is_current = (id = $1)', [id]);
    await tx.query('update academic_years set is_current = (id = $1)', [p.academic_year_id]);
    await audit(tx, auth, 'period.set_current', 'academic_period', id);
  });
  return c.json({ ok: true });
});
