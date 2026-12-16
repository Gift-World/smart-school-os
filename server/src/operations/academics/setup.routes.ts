import { Hono } from 'hono';
import { z } from 'zod';
import { audit, can, requirePerm, requireTenant, tenant, type Env } from '../../core/identity/context.js';
import type { Tx } from '../../core/db/client.js';
import { body, HttpError, isUniqueViolation, query, zUuid } from '../../core/lib/http.js';
import { clock, localDate } from '../../core/lib/time.js';
import { departmentsReady } from '../departments/service.js';
import { externalProviderEnabled } from '../../intelligence/assistant/routes.js';
import { isSection, planningYear, sectionChoices, sectionLabel, sectionOf, SECTIONS, structureFor, tidySections, type Section } from './sections.js';
import { cleanChanges, understand, type Change, type Known } from './understand.js';
import { aiUnderstand } from './understand-ai.js';
import { applySetup, changesToSetup, knownNames, profileSchema, schoolProfile, setSections, setupSchema, typesReady, zName } from './setup.js';

export const setupRoutes = new Hono<Env>();

const SHAPES = ['sections', 'dayBoarding', 'ownership', 'learnerMix'];
const leadersOnly = () => new HttpError(403, 'Only a school leader can change what the school is.');

/** The whole suggestion for this school, or for the sections it is thinking about. */
setupRoutes.get('/academics/suggest', async (c) => {
  const auth = requirePerm(c, 'academics.manage');
  const q = query(c, z.object({ sections: z.string().max(300).optional() }));
  return c.json(
    await tenant(auth, async (tx) => {
      const { type: _t, sections, ...profile } = await schoolProfile(tx, auth.institutionId);
      const asked = (q.sections ?? '').split(',').filter(isSection);
      const year = planningYear(clock.now());
      return { profile, year, canMix: await typesReady(tx), choices: sectionChoices(year), ...structureFor(asked.length ? asked : sections, year) };
    }),
  );
});

setupRoutes.post('/academics/setup', async (c) => {
  const auth = requirePerm(c, 'academics.manage');
  const input = await body(c, setupSchema);
  if ((input.sections || input.profile) && !can(auth, 'institution.manage')) throw leadersOnly();
  try {
    const made = await tenant(auth, async (tx) => {
      const r = await applySetup(tx, auth, input);
      await audit(tx, auth, 'academics.setup', 'institution', auth.institutionId, { ...r, sections: input.sections ?? null });
      return r;
    });
    return c.json({ ok: true, made }, 201);
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'Two items have the same name. Change one of them and save again.');
    throw e;
  }
});

// ───── Say it in your own words
const zKnown = z.object({ subjects: z.array(z.string().max(60)).max(400), departments: z.array(z.string().max(60)).max(100), levels: z.array(z.string().max(40)).max(80), sections: z.array(z.string()).max(13) }).partial();

/** What we understood, for the person to check. Nothing is saved. */
setupRoutes.post('/academics/understand', async (c) => {
  const auth = requirePerm(c, 'academics.manage');
  const input = await body(c, z.object({ text: z.string().trim().min(2, 'Write or say what you want').max(1500), draft: zKnown.optional() }));
  const have = await tenant(auth, (tx) => knownNames(tx, auth));
  const k: Known = { subjects: have.subjects, departments: have.departments, levels: have.levels, sections: have.sections, ...input.draft };
  const year = planningYear(clock.now());
  let changes: Change[] = [];
  if (await externalProviderEnabled(auth)) changes = (await aiUnderstand(input.text, k, year).catch(() => null)) ?? [];
  if (!changes.length) changes = understand(input.text, k, year);
  return c.json({ changes: cleanChanges(changes) });
});

setupRoutes.post('/academics/changes', async (c) => {
  const auth = requirePerm(c, 'academics.manage');
  const changes = cleanChanges((await body(c, z.object({ changes: z.array(z.any()).min(1).max(60) }))).changes);
  if (changes.some((x) => SHAPES.includes(x.op)) && !can(auth, 'institution.manage')) throw leadersOnly();
  const made = await tenant(auth, async (tx) => {
    const r = await applySetup(tx, auth, await changesToSetup(tx, auth, changes));
    await audit(tx, auth, 'academics.changes', 'institution', auth.institutionId, { changes, made: r });
    return r;
  });
  return c.json({ ok: true, made }, 201);
});

// ───── Editing what is there
/** Where something is used, apart from links that can simply go with it. */
async function usedBy(tx: Tx, table: 'subjects' | 'levels', id: string, ignore: string[]) {
  const refs = (
    await tx.query<{ t: string; c: string }>(
      `select cl.relname::text as t, a.attname::text as c from pg_constraint k join pg_class cl on cl.oid = k.conrelid join pg_attribute a on a.attrelid = k.conrelid and a.attnum = k.conkey[1]
       where k.contype = 'f' and k.confrelid = to_regclass($1) and array_length(k.conkey, 1) = 1`,
      [table],
    )
  ).rows.filter((r) => !ignore.includes(r.t));
  for (const r of refs) if ((await tx.query(`select 1 from "${r.t}" where "${r.c}" = $1 limit 1`, [id])).rows.length) return r.t.replace(/_/g, ' ');
  return null;
}
const idOf = (c: any) => {
  const r = zUuid.safeParse(c.req.param('id'));
  if (!r.success) throw new HttpError(404, 'Not found');
  return r.data;
};

setupRoutes.patch('/academics/subjects/:id', async (c) => {
  const auth = requirePerm(c, 'academics.manage');
  const id = idOf(c);
  const input = await body(c, z.object({ name: zName.optional(), code: z.string().trim().max(12).nullable().optional(), departmentId: zUuid.nullable().optional() }));
  try {
    await tenant(auth, async (tx) => {
      const r = await tx.query(`update subjects set name = coalesce($2, name), code = case when $3::bool then $4 else code end where id = $1`, [id, input.name ?? null, input.code !== undefined, input.code || null]);
      if (!r.affectedRows) throw new HttpError(404, 'Subject not found');
      if (input.departmentId !== undefined && (await departmentsReady(tx))) {
        await tx.query('delete from department_subjects where subject_id = $1', [id]);
        if (input.departmentId) {
          if (!(await tx.query('select 1 from departments where id = $1', [input.departmentId])).rows.length) throw new HttpError(422, 'Choose one from the list', { departmentId: ['Not found'] });
          await tx.query('insert into department_subjects (institution_id, department_id, subject_id) values ($1,$2,$3)', [auth.institutionId, input.departmentId, id]);
        }
      }
      await audit(tx, auth, 'subject.updated', 'subject', id, input);
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'That name is already used', { name: ['Already exists'] });
    throw e;
  }
  return c.json({ ok: true });
});

async function remove(c: any, table: 'subjects' | 'levels', ignore: string[], what: string) {
  const auth = requirePerm(c, 'academics.manage');
  const id = idOf(c);
  await tenant(auth, async (tx) => {
    const row = (await tx.query<{ name: string }>(`select name from ${table} where id = $1`, [id])).rows[0];
    if (!row) throw new HttpError(404, 'Not found');
    const used = await usedBy(tx, table, id, ignore);
    if (used) throw new HttpError(409, `${row.name} is already used in ${used}, so it has to stay.`);
    await tx.query(`delete from ${table} where id = $1`, [id]);
    await audit(tx, auth, `${what}.deleted`, what, id, { name: row.name });
  });
  return c.json({ ok: true });
}
setupRoutes.delete('/academics/subjects/:id', (c) => remove(c, 'subjects', ['class_subjects', 'department_subjects'], 'subject'));
setupRoutes.delete('/academics/levels/:id', (c) => remove(c, 'levels', [], 'level'));

/** What the school is. Ticking a section here names it; its classes are added in the setup page. */
setupRoutes.put('/academics/profile', async (c) => {
  const auth = requirePerm(c, 'institution.manage');
  const input = await body(c, profileSchema.extend({ sections: z.array(z.string()).min(1).max(13).optional() }));
  await tenant(auth, async (tx) => {
    if (!(await typesReady(tx))) throw new HttpError(503, 'This needs database update 0036.');
    if (input.sections) {
      const next = tidySections(input.sections.filter(isSection));
      if (!next.length) throw new HttpError(422, 'Choose at least one', { sections: ['Choose at least one'] });
      const { type } = await schoolProfile(tx, auth.institutionId);
      const busy = (await tx.query<any>(`select distinct l.stage, to_jsonb(l) ->> 'curriculum' as curriculum from levels l where exists (select 1 from classes c where c.level_id = l.id)`)).rows.map((r) => sectionOf(r.stage, r.curriculum, type));
      const gone = busy.find((x) => !next.includes(x));
      if (gone) throw new HttpError(409, `You still have classes in ${sectionLabel(gone)}, so it has to stay ticked.`);
      await setSections(tx, auth, next);
    }
    await applySetup(tx, auth, setupSchema.parse({ profile: input }));
    await audit(tx, auth, 'institution.profile', 'institution', auth.institutionId, input);
  });
  return c.json({ ok: true });
});

// ───── One line for each section, for the leaders of a school that runs more than one
setupRoutes.get('/sections/today', async (c) => {
  const auth = requireTenant(c);
  if (!can(auth, 'insights.view', 'attendance.view')) return c.json({ sections: [] });
  const today = localDate();
  return c.json(
    await tenant(auth, async (tx) => {
      const { type } = await schoolProfile(tx, auth.institutionId);
      const rows = (
        await tx.query<any>(
          `select l.stage, to_jsonb(l) ->> 'curriculum' as curriculum, c.id,
             (select count(*) from students s where s.class_id = c.id and s.status = 'active')::int as learners, r.marked, r.present,
             (select coalesce(array_agg(distinct cs.teacher_id::text), '{}') from class_subjects cs where cs.class_id = c.id and cs.teacher_id is not null) as teachers
           from classes c join levels l on l.id = c.level_id
           left join lateral (select count(*)::int as marked, count(*) filter (where a.status in ('present','late'))::int as present
             from attendance_records a where a.class_id = c.id and a.date = $1 and a.session = 'morning') r on true`,
          [today],
        )
      ).rows;
      const by = new Map<Section, any>();
      for (const r of rows) {
        const key = sectionOf(r.stage, r.curriculum, type);
        const s = by.get(key) ?? { key, label: sectionLabel(key), classes: 0, learners: 0, marked: 0, present: 0, registersDue: 0, staff: new Set<string>() };
        s.classes++;
        s.learners += r.learners;
        s.marked += r.marked;
        s.present += r.present;
        if (r.learners && !r.marked) s.registersDue++;
        r.teachers.forEach((t: string) => s.staff.add(t));
        by.set(key, s);
      }
      return { sections: SECTIONS.filter((s) => by.has(s)).map((s) => { const { staff, ...x } = by.get(s); return { ...x, teachers: staff.size }; }) };
    }),
  );
});
