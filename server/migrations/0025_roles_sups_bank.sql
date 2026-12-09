-- House parent / matron and storekeeper roles for existing schools, supplementary exam sittings
-- for higher education, and the bank branch for payroll bank transfer lists.
-- New institutions get the roles from ROLE_TEMPLATES (server/src/core/authz/permissions.ts).

-- ───── Roles
create or replace function pg_temp.grant_perms(role_key text, perms text[]) returns void language sql as $$
  update roles set permissions = array(select distinct unnest(permissions || perms))
  where is_system and key = role_key;
$$;

select pg_temp.grant_perms('owner', array['boarding.house']);
select pg_temp.grant_perms('principal', array['boarding.house']);
select pg_temp.grant_perms('deputy', array['boarding.house']);

insert into roles (institution_id, key, name, dashboard, permissions, is_system)
select i.id, r.key,
  case when r.key = 'house_parent' and i.institution_type = 'university' then 'Hall Warden'
       when r.key = 'house_parent' and i.institution_type in ('tvet', 'college') then 'Hostel Warden'
       else r.name end,
  'staff', r.perms, true
from institutions i
cross join (values
  ('house_parent', 'House parent / Matron', array['attendance.clock','announcements.view','calendar.view','leave.request','ai.use','boarding.house','meals.view']),
  ('storekeeper', 'Storekeeper', array['attendance.clock','announcements.view','calendar.view','leave.request','ai.use','inventory.manage'])
) as r(key, name, perms)
on conflict (institution_id, key) do nothing;

-- ───── Payroll: bank branch (the account number itself is still never stored, only its last 4 digits)
alter table payroll_profiles add column if not exists bank_branch text check (bank_branch is null or char_length(bank_branch) <= 80);
alter table payslips add column if not exists bank_branch text;

-- ───── Higher education: supplementary examinations
-- Highest final mark a passed supplementary can earn; null = the lowest passing grade's minimum.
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

select eduos_protect_tenant_tables();
