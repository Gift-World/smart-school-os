import { writeFileSync } from 'node:fs';
import { initDb, closeDb, withSystem, SCHEMA } from './client.js';
import { seedDemo } from './seed.js';

/**
 * Writes supabase/demo-fill-1.sql and -2.sql (the Supabase editor likes less than 1 MB): they fill the parts of EXISTING demo schools that are still empty
 * (support, jobs, homework, exams, admissions, stores, boarding, payroll, Network, chat and more).
 *
 * The demo schools in another database have other ids, so people and classes are found by admission
 * number, staff number, email or name. Only demo schools are touched, only empty parts are filled,
 * and running them again adds nothing. Each file works alone.
 *
 *   npm run db:export-fill
 */
process.env.NODE_ENV = 'test'; // quiet migration logs
process.env.DEMO_SHOWCASE = '1';
process.env.DATABASE_URL = '';

// A module is filled at a school when `unless` finds nothing there ($i is the school).
interface Module { name: string; unless: string; tables: [table: string, where?: string][] }
const none = (t: string, extra = '') => `select 1 from ${t} where institution_id = $i${extra}`;
const MODULES: Module[] = [
  { name: 'support', unless: none('support_pledges', ` and reference ~ '^SP-(DEMO|SAMPLE)'`), tables: [['support_needs'], ['support_pledges'], ['support_receipts'], ['support_offers']] },
  { name: 'jobs', unless: none('job_applications', ` and reference ~ '^JB-(DEMO|SAMPLE)'`), tables: [['job_openings'], ['job_applications']] },
  { name: 'recognition', unless: none('recognitions', ` and title = 'Best attendance this month'`), tables: [['recognitions']] },
  { name: 'receipts', unless: none('expense_claims', ` and image_hash like 'sample-%'`), tables: [['expense_claims']] },
  { name: 'papers', unless: none('exam_paper_docs', ` and status <> 'draft'`), tables: [['exam_paper_docs'], ['exam_paper_opens']] },
  { name: 'chat', unless: none('chat_threads', ` and title = 'Staff notices'`), tables: [['chat_threads', `(kind <> 'direct' or title is null) and coalesce(title,'') not in (select name from departments)`], ['chat_members'], ['chat_messages']] },
  {
    name: 'homework', unless: none('homework'),
    tables: [['homework', `id in (select id from (select id, row_number() over (partition by class_id order by created_at desc, id) as n from homework) h where n <= 5)`], ['homework_submissions']],
  },
  { name: 'exams', unless: none('exam_sessions'), tables: [['exam_sessions'], ['exam_papers'], ['exam_invigilators']] },
  {
    name: 'admissions', unless: none('admission_applications'),
    tables: [['admission_settings'], ['admission_counters'], ['admission_applications'], ['admission_events'], ['admission_places'], ['returning_rounds'], ['returning_answers']],
  },
  {
    name: 'boarding', unless: none('boarding_houses'),
    tables: [['boarding_houses'], ['boarding_beds'], ['boarding_allocations'], ['boarding_duties'], ['boarding_roll_calls'], ['boarding_roll_marks'], ['boarding_exeats'], ['boarding_points'], ['boarding_visiting_days']],
  },
  {
    name: 'inventory', unless: none('inv_stores'),
    tables: [['inv_stores'], ['inv_suppliers'], ['inv_items'], ['inv_stock'], ['inv_purchase_orders'], ['inv_po_lines'], ['inv_requisitions'], ['inv_requisition_lines'], ['inv_batches'], ['inv_movements', `id in (select id from (select id, row_number() over (partition by item_id order by recorded_at desc, id) as n from inv_movements) m where n <= 5)`], ['inv_assets'], ['inv_asset_loans']],
  },
  {
    name: 'payroll', unless: none('payroll_runs'),
    tables: [['payroll_rates'], ['payroll_profiles'], ['payroll_items'], ['expenses', `id in (select expense_id from payroll_runs)`], ['payroll_runs'], ['payslips']],
  },
  { name: 'registration', unless: none('unit_registrations'), tables: [['registration_settings'], ['registration_windows'], ['unit_offerings'], ['unit_registrations', `offering_id in (select o.id from unit_offerings o join academic_periods p on p.id = o.period_id where p.is_current)`]] },
  { name: 'sickbay', unless: none('sickbay_visits', ` and visited_at > now() - interval '7 days'`), tables: [['sickbay_visits', `visited_at > now() - interval '7 days'`]] },
  {
    name: 'network', unless: 'select 1 from network_posts',
    tables: [['network_posts'], ['network_event_schools'], ['network_comments'], ['network_reactions'], ['network_rsvps'], ['network_follows'], ['network_notifications']],
  },
];

const q = (s: string) => `"${s}"`;
const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

await initDb({ memory: true });
await seedDemo();

const SECOND = ['boarding', 'inventory', 'payroll', 'registration'];
const build = (part: 1 | 2) => withSystem(async (tx) => {
  const PART = MODULES.filter((m) => SECOND.includes(m.name) === (part === 2));
  const rowsOf = async <T = any>(s: string, p: unknown[] = []) => (await tx.query<T>(s, p)).rows;

  // ───── Core rows, with the words that find them in another database
  const KEYS: Record<string, string> = {
    institutions: `select t.id, t.name as a, null as b, null as c from institutions t`,
    users: `select t.id, lower(t.email) as a, null as b, null as c from users t`,
    staff: `select t.id, i.name as a, t.staff_no as b, t.full_name as c from staff t join institutions i on i.id = t.institution_id`,
    students: `select t.id, i.name as a, t.admission_no as b, c.name || '|' || row_number() over (partition by t.class_id order by t.admission_no) as c from students t join institutions i on i.id = t.institution_id join classes c on c.id = t.class_id`,
    guardians: `select distinct on (t.id) t.id, i.name as a, s.admission_no as b, c.name || '|' || n.n as c from guardians t join institutions i on i.id = t.institution_id join student_guardians sg on sg.guardian_id = t.id join students s on s.id = sg.student_id join classes c on c.id = s.class_id
      join (select id, row_number() over (partition by class_id order by admission_no) as n from students) n on n.id = s.id order by t.id, s.admission_no`,
    classes: `select t.id, i.name as a, t.name as b, null as c from classes t join institutions i on i.id = t.institution_id`,
    levels: `select t.id, i.name as a, t.name as b, null as c from levels t join institutions i on i.id = t.institution_id`,
    subjects: `select t.id, i.name as a, t.name as b, null as c from subjects t join institutions i on i.id = t.institution_id`,
    departments: `select t.id, i.name as a, t.name as b, null as c from departments t join institutions i on i.id = t.institution_id`,
    academic_years: `select t.id, i.name as a, t.name as b, null as c from academic_years t join institutions i on i.id = t.institution_id`,
    academic_periods: `select t.id, i.name as a, y.name as b, t.name as c from academic_periods t join academic_years y on y.id = t.academic_year_id join institutions i on i.id = t.institution_id`,
  };
  const core = new Map<string, { kind: string; a: string; b: string | null; c: string | null }>();
  for (const [kind, s] of Object.entries(KEYS)) for (const r of await rowsOf(s)) core.set(r.id, { kind, a: r.a, b: r.b, c: r.c });
  const coreNo = new Map<string, number>(); // only the ones really used
  const newNo = new Map<string, number>();
  const unknown = new Set<string>();

  const words = new Map<string, number>(); // long text that is used again and again
  const seen = new Map<string, number>();

  // ───── Read the rows
  interface Col { name: string; type: string; notNull: boolean; hasDefault: boolean; fk: string | null }
  interface Table { mod: Module; name: string; cols: Col[]; rows: (string | null)[][]; instCol: number }
  const tables: Table[] = [];
  const names = new Set(PART.flatMap((m) => m.tables.map((t) => t[0])));
  for (const mod of PART)
    for (const [name, where] of mod.tables) {
      const cols = await rowsOf<Col & { gen: string; serial: boolean }>(
        `select a.attname as name, format_type(a.atttypid, a.atttypmod) as type, a.attnotnull as "notNull", a.atthasdef as "hasDefault", a.attgenerated as gen,
           pg_get_serial_sequence(quote_ident(c.relname), a.attname) is not null as serial,
           (select p.relname from pg_constraint k join pg_class p on p.oid = k.confrelid where k.contype = 'f' and k.conrelid = c.oid and k.conkey = array[a.attnum] limit 1) as fk
         from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = current_schema() and c.relname = $1 and a.attnum > 0 and not a.attisdropped order by a.attnum`,
        [name],
      );
      const use = cols.filter((c) => !c.gen && !c.serial);
      const selfRef = use.find((c) => c.fk === name)?.name;
      const raw = await rowsOf<Record<string, string | null>>(
        `select ${use.map((c) => (c.type.startsWith('timestamp') ? `date_trunc('second', ${q(c.name)})::text` : `${q(c.name)}::text`) + ` as ${q(c.name)}`).join(', ')} from ${q(name)} t ${where ? `where ${where}` : ''}${selfRef ? ` order by ${q(selfRef)} is not null` : ''}`,
      );
      tables.push({ mod, name, cols: use, rows: raw.map((r) => use.map((c) => r[c.name])), instCol: use.findIndex((c) => c.name === 'institution_id') });
    }

  // Rows whose parent was left out (a trimmed homework, say) are left out too.
  const kept = new Map<string, Set<string>>();
  for (const t of tables) {
    t.rows = t.rows.filter((r) => t.cols.every((c, i) => !c.fk || !names.has(c.fk) || c.fk === t.name || r[i] === null || kept.get(c.fk)!.has(r[i]!)));
    const idAt = t.cols.findIndex((c) => c.name === 'id');
    kept.set(t.name, new Set(idAt < 0 ? [] : t.rows.map((r) => r[idAt]!)));
    for (const r of t.rows) for (const v of r) if (v && v.length > 40) seen.set(v, (seen.get(v) ?? 0) + 1);
  }
  const isNew = new Set([...kept.values()].flatMap((s) => [...s]));

  const ref = (id: string) => {
    if (core.has(id)) {
      if (!coreNo.has(id)) coreNo.set(id, coreNo.size + 1);
      return `~${coreNo.get(id)}~`;
    }
    if (isNew.has(id)) {
      if (!newNo.has(id)) newNo.set(id, newNo.size + 1);
      return `^${newNo.get(id)}^`;
    }
    unknown.add(id);
    return id;
  };
  const cell = (v: string | null): string | null => {
    if (v === null) return null;
    if (/[~^]\d+[~^]/.test(v) || v.startsWith('§')) throw new Error(`text looks like a marker: ${v.slice(0, 80)}`);
    const out = v.length >= 36 ? v.replace(UUID, ref) : v;
    if (out.length > 40 && seen.get(v)! > 1) {
      if (!words.has(out)) words.set(out, words.size + 1);
      return `§${words.get(out)}`;
    }
    return out;
  };

  let body = '';
  const sizes: string[] = [];
  for (const t of tables) {
    const enc = t.rows.map((r) => r.map(cell));
    if (!enc.length) continue;
    const use = t.cols.map((c, i) => ({ c, i })).filter(({ c, i }) => c.hasDefault || enc.some((r) => r[i] !== null));
    const coded = new Set(use.filter(({ i }) => enc.some((r) => r[i] !== null && /[~^]\d+[~^]|^§/.test(r[i]!))).map(({ i }) => i));
    const at = (n: number) => `(r->>${n})`;
    const exprs = use.map(({ c, i }, n) => {
      const v = coded.has(i) ? `pg_temp.fill_text${at(n)}` : at(n);
      // Two people in a direct chat are stored in id order, and ids differ between databases.
      if (t.name === 'chat_threads' && c.name === 'direct_key') return `(select string_agg(x, ':' order by x) from unnest(string_to_array(${v}, ':')) x)`;
      return c.type === 'text' ? v : `${v}::${c.type}`;
    });
    const checks = use.flatMap(({ c }) => {
      const col = `x.${q(c.name)}`;
      const out: string[] = [];
      if (c.fk && c.notNull) out.push(`${col} is not null`);
      if (c.fk && names.has(c.fk) && c.fk !== t.name) out.push(`${c.notNull ? '' : `(${col} is null or `}exists (select 1 from ${q(c.fk)} p where p.id = ${col})${c.notNull ? '' : ')'}`);
      return out;
    });
    const gate = t.instCol >= 0 ? `exists (select 1 from fill_ok k where k.part = ${lit(t.mod.name)} and k.school = x.institution_id)` : `exists (select 1 from fill_ok k where k.part = ${lit(t.mod.name)})`;
    const before = body.length;
    body += `\n-- ${t.name} (${enc.length})\n`;
    for (let i = 0; i < enc.length; i += 500) {
      const json = `[${enc.slice(i, i + 500).map((r) => JSON.stringify(use.map(({ i: n }) => r[n]))).join(',\n')}]`;
      const cols = use.map(({ c }) => q(c.name)).join(', ');
      body += `insert into ${q(t.name)} (${cols})\nselect ${cols} from (select ${exprs.map((e, n) => `${e} as ${q(use[n].c.name)}`).join(', ')} from jsonb_array_elements(${lit(json)}::jsonb) r) x\nwhere ${[gate, ...checks].join(' and ')}\non conflict do nothing;\n`;
    }
    sizes.push(`${t.name} ${enc.length} rows, ${Math.round((body.length - before) / 1024)} KB`);
  }
  if (unknown.size) {
    for (const id of [...unknown].slice(0, 5))
      for (const t of tables) for (const r of t.rows) r.forEach((v, i) => v?.includes(id) && console.error('unknown id in', t.name, t.cols[i].name));
    throw new Error(`${unknown.size} ids point at rows this file does not carry`);
  }
  console.log(sizes.join('\n'));

  // Units that unit registration offers but an older demo school may not have yet.
  const units = await rowsOf(`select i.name as school, s.name, s.code, s.kind, s.stages::text as stages from subjects s join institutions i on i.id = s.institution_id where i.institution_type in ('university','tvet') order by 1, 2`);
  const keyRows = [...coreNo].map(([id, n]) => [n, core.get(id)!.kind, core.get(id)!.a, core.get(id)!.b, core.get(id)!.c]);

  return `-- File ${part} of 2. Fills the empty parts of the SAMPLE schools: ${part === 1 ? 'support, scholarships, jobs, homework, exams,\n-- admissions, exam papers, receipts, recognition, chat, the Network feed and recent attendance' : 'stores, boarding, payroll and\n-- unit registration'}.
-- (Generated by npm run db:export-fill.)
-- Only demo schools are touched. Parts that already have data are left alone. Safe to run again.
begin;
set local search_path = ${q(SCHEMA)}, public;
set local statement_timeout = '10min';

create temp table fill_ok on commit drop as
${PART.map((m) => `select ${lit(m.name)}::text as part, i.id as school from institutions i where i.is_demo and not exists (${m.unless.replaceAll('$i', 'i.id')})`).join('\nunion all ')};

${part === 2 ? `insert into subjects (institution_id, name, code, kind, stages)
select i.id, r->>0, r->>1, r->>2, (r->>3)::text[] from (values
${[...new Set(units.map((u) => u.school))].map((s) => `  (${lit(s)}, ${lit(JSON.stringify(units.filter((u) => u.school === s).map((u) => [u.name, u.code, u.kind, u.stages])))}::jsonb)`).join(',\n')}
) v(school, list) join institutions i on i.name = v.school and i.is_demo cross join jsonb_array_elements(v.list) r
where exists (select 1 from fill_ok k where k.part = 'registration' and k.school = i.id)
on conflict do nothing;
` : ''}
-- Who is who in this database: found by admission number, staff number, email or name.
create temp table fill_key on commit drop as
select (r->>0)::int as n, r->>1 as kind, r->>2 as a, r->>3 as b, r->>4 as c, null::uuid as id from jsonb_array_elements(${lit(`[${keyRows.map((r) => JSON.stringify(r)).join(',\n')}]`)}::jsonb) r;
create temp table fill_student on commit drop as
select i.name as school, s.admission_no, c.name || '|' || row_number() over (partition by s.class_id order by s.admission_no) as place, s.id,
  (select sg.guardian_id from student_guardians sg where sg.student_id = s.id order by sg.is_primary desc, sg.guardian_id limit 1) as guardian
from students s join institutions i on i.id = s.institution_id and i.is_demo join classes c on c.id = s.class_id;
update fill_key k set id = i.id from institutions i where k.kind = 'institutions' and i.name = k.a and i.is_demo;
update fill_key k set id = u.id from users u where k.kind = 'users' and lower(u.email) = k.a;
update fill_key k set id = coalesce(
  (select t.id from staff t join institutions i on i.id = t.institution_id and i.is_demo where i.name = k.a and t.staff_no = k.b and t.full_name = k.c limit 1),
  (select t.id from staff t join institutions i on i.id = t.institution_id and i.is_demo where i.name = k.a and t.full_name = k.c order by t.staff_no limit 1)) where k.kind = 'staff';
update fill_key k set id = coalesce(
  (select case when k.kind = 'guardians' then f.guardian else f.id end from fill_student f where f.school = k.a and f.admission_no = k.b limit 1),
  (select case when k.kind = 'guardians' then f.guardian else f.id end from fill_student f where f.school = k.a and f.place = k.c limit 1)) where k.kind in ('students', 'guardians');
${['classes', 'levels', 'subjects', 'departments', 'academic_years'].map((t) => `update fill_key k set id = t.id from ${t} t join institutions i on i.id = t.institution_id and i.is_demo where k.kind = ${lit(t)} and i.name = k.a and t.name = k.b;`).join('\n')}
update fill_key k set id = t.id from academic_periods t join academic_years y on y.id = t.academic_year_id join institutions i on i.id = t.institution_id and i.is_demo where k.kind = 'academic_periods' and i.name = k.a and y.name = k.b and t.name = k.c;
create unique index on fill_key (n);

create temp table fill_words on commit drop as
select o::int as no, w as txt from jsonb_array_elements_text(${lit(JSON.stringify([...words.keys()]))}::jsonb) with ordinality x(w, o);
create unique index on fill_words (no);
analyze fill_key; analyze fill_words;

create or replace function pg_temp.fill_text(v text) returns text language plpgsql stable as $$
declare m text; num text;
begin
  if v is null then return null; end if;
  if left(v, 1) = '§' then select w.txt into v from pg_temp.fill_words w where w.no = substr(v, 2)::int; end if;
  if v ~ '^~\\d+~$' then return (select k.id::text from pg_temp.fill_key k where k.n = trim(both '~' from v)::int); end if;
  if v ~ '^\\^\\d+\\^$' then return md5('owlbrain-sample-${part}-' || trim(both '^' from v))::uuid::text; end if;
  for m in select distinct x[1] from regexp_matches(v, '([~^]\\d+[~^])', 'g') x loop
    num := trim(both '~^' from m);
    v := replace(v, m, coalesce(case when left(m, 1) = '^' then md5('owlbrain-sample-${part}-' || num)::uuid::text else (select k.id::text from pg_temp.fill_key k where k.n = num::int) end, ''));
  end loop;
  return v;
end $$;
${body}
${part === 1 ? `-- The guardian who agreed is the one this learner really has here.
update support_needs n set consent_by = g.full_name, consent_relationship = g.relationship
from fill_ok k, student_guardians sg join guardians g on g.id = sg.guardian_id
where k.part = 'support' and k.school = n.institution_id and n.scope = 'learner' and sg.student_id = n.student_id and sg.is_primary;

-- The last two weeks of learner registers (weekdays only). One class each has not marked today yet.
insert into attendance_records (institution_id, student_id, class_id, date, status, method, recorded_by, recorded_at)
select s.institution_id, s.id, s.class_id, d::date, case when h < 5 then 'absent' when h < 9 then 'late' else 'present' end, 'manual',
  coalesce(t.user_id, (select st.user_id from staff st where st.institution_id = s.institution_id and st.user_id is not null order by st.staff_no limit 1)), least(now(), (d::date + time '05:20') at time zone 'UTC')
from students s join institutions i on i.id = s.institution_id and i.is_demo join classes c on c.id = s.class_id left join staff t on t.id = c.class_teacher_id
cross join generate_series(current_date - 16, current_date, interval '1 day') d
cross join lateral (select ('x' || substr(md5(s.id::text || d::date::text), 1, 6))::bit(24)::int % 100 as h) z
where s.status = 'active' and extract(isodow from d) < 6
  and exists (select 1 from attendance_records a where a.institution_id = s.institution_id)
  and not exists (select 1 from attendance_records a where a.class_id = s.class_id and a.date = d::date)
  and not (d::date = current_date and c.name = (select max(c2.name) from classes c2 where c2.institution_id = s.institution_id))
on conflict do nothing;

insert into staff_attendance (institution_id, staff_id, date, clock_in_at, method, status)
select s.institution_id, s.id, d::date, (d::date + case when h < 10 then time '04:50' else time '04:05' end + (h % 15) * interval '1 minute') at time zone 'UTC', 'manual', case when h < 10 then 'late' else 'on_time' end
from staff s join institutions i on i.id = s.institution_id and i.is_demo
cross join generate_series(current_date - 16, current_date, interval '1 day') d
cross join lateral (select ('x' || substr(md5(s.id::text || d::date::text), 1, 6))::bit(24)::int % 100 as h) z
where s.status = 'active' and extract(isodow from d) < 6 and h < 96
  and exists (select 1 from staff_attendance a where a.institution_id = s.institution_id)
  and not exists (select 1 from staff_attendance a where a.staff_id = s.id and a.date = d::date)
on conflict do nothing;
` : ''}
commit;

-- What each sample school has now.
set search_path = ${q(SCHEMA)}, public;
select i.name as school, ${(part === 1 ? ['support_needs', 'support_offers', 'job_openings', 'homework', 'exam_papers', 'admission_applications', 'recognitions', 'expense_claims', 'exam_paper_docs'] : ['inv_items', 'boarding_beds', 'payslips', 'unit_registrations']).map((t) => `(select count(*) from ${t} x where x.institution_id = i.id) as ${({ support_needs: 'needs', support_offers: 'scholarships', job_openings: 'jobs', exam_papers: 'exams', admission_applications: 'applications', inv_items: 'stock_items', recognitions: 'recognition', expense_claims: 'receipts', exam_paper_docs: 'papers' } as Record<string, string>)[t] ?? t}`).join(', ')}
from institutions i where i.is_demo and exists (select 1 from staff h where h.institution_id = i.id having count(*) > 10) order by 1;
`;
});
for (const part of [1, 2] as const) {
  const sql = await build(part);
  writeFileSync(`supabase/demo-fill-${part}.sql`, sql);
  console.log(`supabase/demo-fill-${part}.sql: ${Math.round(Buffer.byteLength(sql) / 1024)} KB`);
}
await closeDb();
