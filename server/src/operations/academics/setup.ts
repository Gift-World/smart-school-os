import { z } from 'zod';
import type { TenantAuth } from '../../core/identity/context.js';
import type { Tx } from '../../core/db/client.js';
import { zDate } from '../../core/lib/http.js';
import { clock, localDate } from '../../core/lib/time.js';
import { roleNameFor } from '../../core/tenancy/bootstrap.js';
import { departmentsReady } from '../departments/service.js';
import { departmentKind, type InstitutionType, type Stage } from './presets.js';
import { curriculumLabel, departmentFor, isSection, planningYear, sectionOf, SECTIONS, sectionsFor, structureFor, tidySections, typeFor, type Section } from './sections.js';
import type { Change, Known } from './understand.js';

/**
 * Setting a school up and changing it later: its sections, classes and streams, subjects and the
 * departments they sit in. Everything here adds; nothing that already exists is lost.
 */

/** True once update 0036 is applied. Before that a school keeps its single type. */
let ready = false;
export async function typesReady(tx: Tx): Promise<boolean> {
  ready ||= !!(await tx.query(`select 1 from information_schema.columns where table_schema = current_schema() and table_name = 'institutions' and column_name = 'sections'`)).rows.length;
  return ready;
}

export interface SchoolProfile {
  type: InstitutionType; sections: Section[]; dayBoarding: string | null; ownership: string | null; learnerMix: string | null; divisionWord: string | null; website: string | null;
}
export async function schoolProfile(tx: Tx, institutionId: string): Promise<SchoolProfile> {
  const r = (await tx.query<any>(`select institution_type as type, to_jsonb(i) as j from institutions i where id = $1`, [institutionId])).rows[0];
  const j = typeof r.j === 'string' ? JSON.parse(r.j) : r.j;
  return {
    type: r.type, sections: j.sections?.length ? tidySections(j.sections) : sectionsFor(r.type), dayBoarding: j.day_boarding ?? null, ownership: j.ownership ?? null,
    learnerMix: j.learner_mix ?? null, divisionWord: j.division_word ?? null, website: j.website ?? null,
  };
}

/** Changing what a school runs also changes its type, and the role names nobody has edited. */
export async function setSections(tx: Tx, auth: TenantAuth, sections: Section[]) {
  if (!sections.length || !(await typesReady(tx))) return;
  const before = await schoolProfile(tx, auth.institutionId);
  const type = typeFor(sections);
  await tx.query(`update institutions set sections = $2, institution_type = $3, curriculum = $4 where id = $1`, [auth.institutionId, sections, type, curriculumLabel(sections)]);
  if (type === before.type) return;
  for (const r of (await tx.query<{ id: string; key: string; name: string }>(`select id, key, name from roles where is_system`)).rows) {
    const now = roleNameFor(type, r.key);
    if (r.name === roleNameFor(before.type, r.key) && now !== r.name) await tx.query('update roles set name = $2 where id = $1', [r.id, now]);
  }
}

const STAGES = ['pre_primary', 'lower_primary', 'upper_primary', 'junior', 'senior', 'secondary', 'tertiary'] as const;
export const zName = z.string().trim().min(2).max(60);
export const profileSchema = z.object({
  dayBoarding: z.enum(['day', 'boarding', 'both']).nullable().optional(),
  ownership: z.enum(['public', 'private', 'faith', 'community']).nullable().optional(),
  learnerMix: z.enum(['mixed', 'boys', 'girls']).nullable().optional(),
  divisionWord: z.enum(['department', 'school', 'faculty']).nullable().optional(),
});
export const setupSchema = z.object({
  sections: z.array(z.string()).max(13).optional(),
  profile: profileSchema.optional(),
  yearName: z.string().trim().min(4).max(20).optional(),
  periods: z
    .array(z.object({ name: z.string().trim().min(2).max(40), startsOn: zDate, endsOn: zDate }))
    .max(4)
    .refine((ps) => ps.every((p) => p.endsOn > p.startsOn), 'Each term must end after it starts')
    .optional(),
  levels: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(40),
        stage: z.enum(STAGES),
        curriculum: z.enum(['cbe', '844', 'cambridge', 'tvet', 'university']).nullable().optional(),
        classes: z.boolean().default(false),
        streams: z.array(z.string().trim().min(1).max(30)).max(26).default([]),
      }),
    )
    .max(60)
    .default([]),
  subjects: z
    .array(
      z.object({
        name: zName,
        code: z.string().trim().max(12).optional(),
        kind: z.enum(['learning_area', 'subject', 'unit', 'course']),
        stages: z.array(z.enum(STAGES)).min(1),
        offeredIn: z.array(z.string().max(40)).max(40).default([]),
        levels: z.array(z.string()).max(60).optional(),
      }),
    )
    .max(400)
    .default([]),
  departments: z
    .array(z.object({ name: zName, kind: z.enum(['academic', 'administrative', 'faculty', 'school']).optional(), subjects: z.array(zName).max(200).default([]) }))
    .max(80)
    .default([]),
});
export type Setup = z.output<typeof setupSchema>;

const json = <T,>(v: unknown): T => (typeof v === 'string' ? JSON.parse(v) : v) as T;
/** Does subject s belong to a class at level l? A Cambridge Year 8 does not take the CBE learning areas. */
const attaches = (types: boolean) =>
  types ? `l.stage = any(s.stages) and (cardinality(s.offered_in) = 0 or l.curriculum is null or (l.curriculum || ':' || l.stage) = any(s.offered_in))` : `l.stage = any(s.stages)`;

/** Give a class every subject its level takes. */
export async function attachSubjects(tx: Tx, institutionId: string, classId: string) {
  await tx.query(
    `insert into class_subjects (institution_id, class_id, subject_id) select $1, c.id, s.id from classes c join levels l on l.id = c.level_id cross join subjects s
     where c.id = $2 and ${attaches(await typesReady(tx))} on conflict do nothing`,
    [institutionId, classId],
  );
}

/** Classes read in school order even when a section was added later. */
async function sortLevels(tx: Tx, type: string) {
  const rows = (await tx.query<any>(`select l.id, l.name, l.stage, l.sort_order, to_jsonb(l) ->> 'curriculum' as curriculum from levels l`)).rows;
  const at = (r: any) => SECTIONS.indexOf(sectionOf(r.stage, r.curriculum, type));
  const num = (r: any) => Number(r.name.match(/\d+/)?.[0] ?? 0);
  rows.sort((a, b) => at(a) - at(b) || STAGES.indexOf(a.stage) - STAGES.indexOf(b.stage) || num(a) - num(b) || a.sort_order - b.sort_order);
  for (const [i, r] of rows.entries()) if (r.sort_order !== i) await tx.query('update levels set sort_order = $2 where id = $1', [r.id, i]);
}

async function savePeriods(tx: Tx, id: string, input: Setup) {
  const periods = input.periods!;
  const starts = periods.map((x) => x.startsOn).sort()[0], ends = periods.map((x) => x.endsOn).sort().at(-1)!;
  const anyCurrent = (await tx.query('select 1 from academic_years where is_current')).rows.length > 0;
  const year = (
    await tx.query<{ id: string }>(
      `insert into academic_years (institution_id, name, starts_on, ends_on, is_current) values ($1,$2,$3,$4,$5)
       on conflict (institution_id, name) do update set starts_on = excluded.starts_on, ends_on = excluded.ends_on returning id`,
      [id, input.yearName || starts.slice(0, 4), starts, ends, !anyCurrent],
    )
  ).rows[0];
  const kind = (await schoolProfile(tx, id)).type === 'university' ? 'semester' : 'term';
  const today = localDate();
  const current = (await tx.query('select 1 from academic_periods where is_current')).rows.length > 0;
  for (const [i, x] of periods.entries()) {
    const had = await tx.query('update academic_periods set starts_on = $3, ends_on = $4 where academic_year_id = $1 and name = $2', [year.id, x.name, x.startsOn, x.endsOn]);
    if (had.affectedRows) continue;
    // Setting up before the year opens: the first term is the one to work in.
    const now = !current && ((x.startsOn <= today && today <= x.endsOn) || (i === 0 && today < starts));
    await tx.query(`insert into academic_periods (institution_id, academic_year_id, kind, name, starts_on, ends_on, is_current) values ($1,$2,$3,$4,$5,$6,$7)`, [id, year.id, kind, x.name, x.startsOn, x.endsOn, now]);
  }
}

/** Adds whatever is new and leaves what exists alone, so it is safe to run again. Returns what it made. */
export async function applySetup(tx: Tx, auth: TenantAuth, input: Setup) {
  const id = auth.institutionId;
  const types = await typesReady(tx);
  const made = { levels: 0, classes: 0, subjects: 0, departments: 0 };
  if (input.sections?.length) await setSections(tx, auth, tidySections(input.sections.filter(isSection)));
  const p = input.profile;
  if (p && types)
    await tx.query(
      `update institutions set day_boarding = case when $2::bool then $3 else day_boarding end, ownership = case when $4::bool then $5 else ownership end,
         learner_mix = case when $6::bool then $7 else learner_mix end, division_word = case when $8::bool then $9 else division_word end where id = $1`,
      [id, p.dayBoarding !== undefined, p.dayBoarding ?? null, p.ownership !== undefined, p.ownership ?? null, p.learnerMix !== undefined, p.learnerMix ?? null, p.divisionWord !== undefined, p.divisionWord ?? null],
    );
  if (input.periods?.length) await savePeriods(tx, id, input);

  // ── Levels
  const order = Number((await tx.query<{ n: number }>('select coalesce(max(sort_order), -1) + 1 as n from levels')).rows[0].n);
  for (const [i, l] of input.levels.entries()) {
    const r = types
      ? await tx.query(`insert into levels (institution_id, name, stage, sort_order, curriculum) values ($1,$2,$3,$4,$5) on conflict (institution_id, name) do nothing`, [id, l.name, l.stage, order + i, l.curriculum ?? null])
      : await tx.query(`insert into levels (institution_id, name, stage, sort_order) values ($1,$2,$3,$4) on conflict (institution_id, name) do nothing`, [id, l.name, l.stage, order + i]);
    made.levels += r.affectedRows ?? 0;
  }
  if (made.levels && order > 0) await sortLevels(tx, (await schoolProfile(tx, id)).type);

  // ── Subjects
  const fresh: { id: string; levels?: string[] }[] = [];
  for (const s of input.subjects) {
    const old = (await tx.query<any>(`select s.id, s.stages, to_jsonb(s) -> 'offered_in' as offered from subjects s where lower(name) = lower($1)`, [s.name])).rows[0];
    if (old) {
      const was: string[] = old.offered ? json<string[]>(old.offered) : [];
      const stages = [...new Set([...(old.stages as string[]), ...s.stages])];
      if (stages.length === old.stages.length && (!was.length || s.offeredIn.every((x) => was.includes(x)))) {
        if (s.levels?.length) fresh.push({ id: old.id, levels: s.levels });
        continue;
      }
      // What it covered before stays covered once it also belongs to a second system.
      const before = was.length ? was : (old.stages as string[]).map((x) => `${x === 'secondary' ? '844' : x === 'tertiary' ? 'tvet' : 'cbe'}:${x}`);
      if (types) await tx.query('update subjects set stages = $2, offered_in = $3 where id = $1', [old.id, stages, s.offeredIn.length ? [...new Set([...before, ...s.offeredIn])] : []]);
      else await tx.query('update subjects set stages = $2 where id = $1', [old.id, stages]);
      fresh.push({ id: old.id, levels: s.levels });
      continue;
    }
    const row = (
      types
        ? await tx.query<{ id: string }>(`insert into subjects (institution_id, name, code, kind, stages, offered_in) values ($1,$2,$3,$4,$5,$6) returning id`, [id, s.name, s.code ?? null, s.kind, s.stages, s.offeredIn])
        : await tx.query<{ id: string }>(`insert into subjects (institution_id, name, code, kind, stages) values ($1,$2,$3,$4,$5) returning id`, [id, s.name, s.code ?? null, s.kind, s.stages])
    ).rows[0];
    made.subjects++;
    fresh.push({ id: row.id, levels: s.levels });
  }

  // ── Departments, each with the subjects it looks after
  const linked = await departmentsReady(tx);
  for (const d of input.departments) {
    const r = await tx.query(`insert into departments (institution_id, name, kind) values ($1,$2,$3) on conflict (institution_id, name) do nothing`, [id, d.name, d.kind ?? departmentKind(d.name)]);
    made.departments += r.affectedRows ?? 0;
    if (!linked) continue;
    for (const name of new Set(d.subjects)) {
      const s = (await tx.query<{ id: string }>('select id from subjects where lower(name) = lower($1)', [name])).rows[0];
      if (!s) continue;
      await tx.query('delete from department_subjects where subject_id = $1', [s.id]);
      await tx.query(`insert into department_subjects (institution_id, department_id, subject_id) select $1, id, $3 from departments where name = $2 on conflict do nothing`, [id, d.name, s.id]);
    }
  }

  // ── Classes that already exist pick up the new subjects; new classes take every subject of their level
  for (const f of fresh)
    await tx.query(
      `insert into class_subjects (institution_id, class_id, subject_id)
       select $1, c.id, s.id from classes c join levels l on l.id = c.level_id join subjects s on s.id = $2
       where ${attaches(types)} and ($3::text[] is null or l.name = any($3)) on conflict do nothing`,
      [id, f.id, f.levels?.length ? f.levels : null],
    );
  const year = (await tx.query<{ id: string }>('select id from academic_years where is_current limit 1')).rows[0]?.id ?? null;
  for (const l of input.levels) {
    if (!l.classes && !l.streams.length) continue;
    const level = (await tx.query<{ id: string }>('select id from levels where name = $1', [l.name])).rows[0];
    for (const stream of l.streams.length ? [...new Set(l.streams)] : [null]) {
      const c = (
        await tx.query<{ id: string }>(
          `insert into classes (institution_id, level_id, academic_year_id, name, stream) values ($1,$2,$3,$4,$5) on conflict (institution_id, name) do nothing returning id`,
          [id, level.id, year, [l.name, stream].filter(Boolean).join(' '), stream],
        )
      ).rows[0];
      if (!c) continue;
      made.classes++;
      await attachSubjects(tx, id, c.id);
    }
  }
  return made;
}

/** The names a school uses or could pick, so "maths" finds Mathematics. */
export async function knownNames(tx: Tx, auth: TenantAuth): Promise<Known & { profile: SchoolProfile; have: string[] }> {
  const names = async (t: 'subjects' | 'departments' | 'levels') => (await tx.query<{ name: string }>(`select name from ${t} order by name`)).rows.map((r) => r.name);
  const profile = await schoolProfile(tx, auth.institutionId);
  const s = structureFor(profile.sections, planningYear(clock.now()));
  const have = await names('subjects'), departments = await names('departments');
  return {
    profile, have, sections: profile.sections, levels: await names('levels'),
    subjects: [...new Set([...have, ...s.subjects.map((x) => x.name)])],
    departments: departments.length ? departments : s.departments.map((x) => x.name),
  };
}

/** Turns approved changes into additions. Removing is done on the page, where you can see what uses it. */
export async function changesToSetup(tx: Tx, auth: TenantAuth, changes: Change[]): Promise<Setup> {
  const known = await knownNames(tx, auth);
  const year = planningYear(clock.now());
  const levels = (await tx.query<any>(`select l.name, l.stage, to_jsonb(l) ->> 'curriculum' as curriculum from levels l order by sort_order`)).rows;
  const sections = changes.find((c) => c.op === 'sections')?.value as Section[] | undefined;
  const s = structureFor([...known.sections, ...(sections ?? [])], year);
  const top = ['tvet', 'college', 'university'].includes(s.type);
  const out: Setup = { levels: [], subjects: [], departments: [] };
  const dept = (name: string) => {
    let d = out.departments.find((x) => x.name === name);
    if (!d) out.departments.push((d = { name, subjects: [] }));
    return d;
  };
  if (sections?.length) {
    const add = s.sections.filter((x) => !known.sections.includes(x));
    out.sections = s.sections;
    out.levels = s.levels.filter((l) => l.on && add.includes(l.section)).map((l) => ({ name: l.name, stage: l.stage, curriculum: l.curriculum, classes: !top, streams: [] }));
    const pairs = new Set(out.levels.map((l) => `${l.curriculum}:${l.stage}`));
    for (const x of s.subjects.filter((x) => x.on && x.offeredIn.some((o) => pairs.has(o)))) {
      out.subjects.push({ name: x.name, code: x.code, kind: x.kind, stages: x.stages, offeredIn: x.offeredIn });
      if (x.department && !known.have.includes(x.name)) dept(x.department).subjects.push(x.name);
    }
  }
  const kind = top ? 'unit' : ['primary', 'comprehensive', 'junior'].includes(s.type) ? 'learning_area' : 'subject';
  const all: { name: string; stage: Stage; curriculum?: string | null }[] = [...levels, ...out.levels, ...s.levels];
  const addSubject = (name: string, only?: string[]) => {
    if (out.subjects.some((x) => x.name === name)) return;
    const preset = s.subjects.find((x) => x.name === name);
    const at = only?.length ? all.filter((l) => only.includes(l.name)) : [];
    const stages = at.length ? at.map((l) => l.stage) : (preset?.stages ?? levels.map((l: any) => l.stage as Stage));
    if (stages.length) out.subjects.push({ name, code: preset?.code, kind, stages: [...new Set(stages)], offeredIn: at.length ? [] : (preset?.offeredIn ?? []), levels: at.length ? only : undefined });
  };
  for (const c of changes) {
    if (c.op === 'subject.add') {
      addSubject(c.name, c.levels);
      const home = c.department || (known.have.includes(c.name) ? null : departmentFor(c.name, known.departments));
      if (home) dept(home).subjects.push(c.name);
    } else if (c.op === 'department.add') {
      const d = dept(c.name);
      for (const x of c.subjects ?? []) {
        addSubject(x);
        d.subjects.push(x);
      }
    } else if (c.op === 'streams') {
      const mine = new Set([...levels.map((l: any) => l.name), ...out.levels.map((l) => l.name)]);
      for (const n of c.levels === 'all' ? mine : c.levels) {
        const l = all.find((x) => x.name === n);
        if (!l) continue;
        const now = out.levels.find((x) => x.name === n);
        if (now) now.streams = c.value;
        else out.levels.push({ name: n, stage: l.stage, curriculum: (l.curriculum ?? null) as any, classes: true, streams: c.value });
      }
    } else if (c.op === 'levels') {
      for (const n of c.value.filter((x) => !levels.some((l: any) => l.name === x) && !out.levels.some((l) => l.name === x))) {
        const l = s.levels.find((x) => x.name === n);
        if (l) out.levels.push({ name: n, stage: l.stage, curriculum: l.curriculum, classes: !top, streams: [] });
      }
    } else if (c.op === 'dayBoarding' || c.op === 'ownership' || c.op === 'learnerMix') out.profile = { ...out.profile, [c.op]: c.value };
  }
  return out;
}
