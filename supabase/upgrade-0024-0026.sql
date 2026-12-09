-- EduOS update: migrations 0024 (language), 0025 (house parent/storekeeper roles, supplementary exams, bank branch), 0026 (NSSF year 5).
-- Safe to re-run: each part runs only once. Keeps all data.
set search_path = "eduos", public;
create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now());

-- ═════════════ 0024_locale.sql ═════════════
do $eduos_0024_locale_sql$
begin
  if not exists (select 1 from schema_migrations where name = '0024_locale.sql') then
    execute '-- Language preference: English or Kiswahili. Drives the app''s words for the signed-in user and
-- the language of SMS and emails sent to them (attendance alerts, fee reminders, receipts,
-- sign-in codes, invitations). Before sign-in the browser remembers the choice instead.
alter table users add column if not exists language text not null default ''en'';
alter table users drop constraint if exists users_language_check;
alter table users add constraint users_language_check check (language in (''en'', ''sw''));

-- Tenant code reads it to pick the language of a message to a guardian or staff member.
grant select (language) on users to app_user;';
    insert into schema_migrations(name) values ('0024_locale.sql');
    raise notice 'applied %', '0024_locale.sql';
  end if;
end $eduos_0024_locale_sql$;

-- ═════════════ 0025_roles_sups_bank.sql ═════════════
do $eduos_0025_roles_sups_bank_sql$
begin
  if not exists (select 1 from schema_migrations where name = '0025_roles_sups_bank.sql') then
    execute '-- House parent / matron and storekeeper roles for existing schools, supplementary exam sittings
-- for higher education, and the bank branch for payroll bank transfer lists.
-- New institutions get the roles from ROLE_TEMPLATES (server/src/core/authz/permissions.ts).

-- ───── Roles
create or replace function pg_temp.grant_perms(role_key text, perms text[]) returns void language sql as $$
  update roles set permissions = array(select distinct unnest(permissions || perms))
  where is_system and key = role_key;
$$;

select pg_temp.grant_perms(''owner'', array[''boarding.house'']);
select pg_temp.grant_perms(''principal'', array[''boarding.house'']);
select pg_temp.grant_perms(''deputy'', array[''boarding.house'']);

insert into roles (institution_id, key, name, dashboard, permissions, is_system)
select i.id, r.key,
  case when r.key = ''house_parent'' and i.institution_type = ''university'' then ''Hall Warden''
       when r.key = ''house_parent'' and i.institution_type in (''tvet'', ''college'') then ''Hostel Warden''
       else r.name end,
  ''staff'', r.perms, true
from institutions i
cross join (values
  (''house_parent'', ''House parent / Matron'', array[''attendance.clock'',''announcements.view'',''calendar.view'',''leave.request'',''ai.use'',''boarding.house'',''meals.view'']),
  (''storekeeper'', ''Storekeeper'', array[''attendance.clock'',''announcements.view'',''calendar.view'',''leave.request'',''ai.use'',''inventory.manage''])
) as r(key, name, perms)
on conflict (institution_id, key) do nothing;

-- ───── Payroll: bank branch (the account number itself is still never stored, only its last 4 digits)
alter table payroll_profiles add column if not exists bank_branch text check (bank_branch is null or char_length(bank_branch) <= 80);
alter table payslips add column if not exists bank_branch text;

-- ───── Higher education: supplementary examinations
-- Highest final mark a passed supplementary can earn; null = the lowest passing grade''s minimum.
alter table registration_settings add column if not exists sup_cap numeric(5,2) check (sup_cap is null or sup_cap between 0 and 100);

create table supplementary_sittings (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  subject_id uuid not null references subjects(id) on delete cascade,
  sits_on date not null,
  starts_at time,
  venue text check (venue is null or char_length(venue) <= 120),
  notes text check (notes is null or char_length(notes) <= 500),
  results_published boolean not null default false,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index supplementary_sittings_idx on supplementary_sittings(institution_id, sits_on);

create table supplementary_entries (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  sitting_id uuid not null references supplementary_sittings(id) on delete cascade,
  student_id uuid not null references students(id) on delete cascade,
  -- The failed attempt this supplementary replaces once passed and published.
  registration_id uuid not null references unit_registrations(id) on delete cascade,
  mark numeric(5,2) check (mark is null or mark between 0 and 100), -- as sat
  final_mark numeric(5,2), -- after the cap
  grade text,
  grade_points numeric(3,1),
  absent boolean not null default false,
  created_at timestamptz not null default now(),
  unique (sitting_id, student_id)
);
create index supplementary_entries_student_idx on supplementary_entries(institution_id, student_id);
create index supplementary_entries_registration_idx on supplementary_entries(registration_id);

select eduos_protect_tenant_tables();';
    insert into schema_migrations(name) values ('0025_roles_sups_bank.sql');
    raise notice 'applied %', '0025_roles_sups_bank.sql';
  end if;
end $eduos_0025_roles_sups_bank_sql$;

-- ═════════════ 0026_nssf_year5.sql ═════════════
do $eduos_0026_nssf_year5_sql$
begin
  if not exists (select 1 from schema_migrations where name = '0026_nssf_year5.sql') then
    execute '-- NSSF year 5 (from 1 February 2026): lower earnings limit KES 9,000, upper KES 108,000
-- (6% employee + 6% employer, maximum KES 6,480 each a month). Adds a new effective-dated
-- rate row for every school that already has payroll rates, copying its latest rates and
-- changing only the NSSF limits. Past runs keep the rates they were calculated with.
insert into payroll_rates (institution_id, effective_from, rates, note)
select distinct on (r.institution_id)
  r.institution_id,
  date ''2026-02-01'',
  jsonb_set(jsonb_set(r.rates::jsonb, ''{nssf,tier1Limit}'', ''9000''::jsonb), ''{nssf,tier2Limit}'', ''108000''::jsonb),
  ''NSSF year 5 from February 2026: lower limit 9,000, upper 108,000 (added by EduOS update). Verify before each run.''
from payroll_rates r
where r.effective_from < date ''2026-02-01''
  and not exists (select 1 from payroll_rates x where x.institution_id = r.institution_id and x.effective_from >= date ''2026-02-01'')
order by r.institution_id, r.effective_from desc;';
    insert into schema_migrations(name) values ('0026_nssf_year5.sql');
    raise notice 'applied %', '0026_nssf_year5.sql';
  end if;
end $eduos_0026_nssf_year5_sql$;
