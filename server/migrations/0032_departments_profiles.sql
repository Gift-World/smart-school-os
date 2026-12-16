-- Departments that work, staff profiles, connections between teachers, and recognition.
--
--   department_subjects   which learning areas belong to a department
--   department_members    people in a department (a person can be in many) and who heads it
--   staff_titles          extra titles a person asks for; the school confirms them
--   staff_profiles        the professional profile a person owns and edits (like a CV)
--   people_connections    person-to-person connections between schools
--   recognitions          teachers, classes, departments and learners the school has celebrated

-- ───── Departments
create table if not exists department_subjects (
  institution_id uuid not null references institutions(id) on delete cascade,
  department_id uuid not null references departments(id) on delete cascade,
  subject_id uuid not null references subjects(id) on delete cascade,
  primary key (department_id, subject_id)
);
create index if not exists department_subjects_subject_idx on department_subjects(subject_id);

create table if not exists department_members (
  institution_id uuid not null references institutions(id) on delete cascade,
  department_id uuid not null references departments(id) on delete cascade,
  staff_id uuid not null references staff(id) on delete cascade,
  role text not null default 'member' check (role in ('head', 'assistant', 'member')),
  added_at timestamptz not null default now(),
  primary key (department_id, staff_id)
);
create index if not exists department_members_staff_idx on department_members(staff_id);
create unique index if not exists department_members_head_uq on department_members(department_id) where role = 'head';

alter table departments add column if not exists color text check (color is null or color ~ '^#[0-9a-fA-F]{6}$');
alter table departments add column if not exists about text check (char_length(about) <= 400);

-- A person's main department (staff.department_id) always counts as a membership.
create or replace function eduos_staff_main_department() returns trigger language plpgsql set search_path from current as $$
begin
  if new.department_id is not null then
    insert into department_members (institution_id, department_id, staff_id) values (new.institution_id, new.department_id, new.id) on conflict do nothing;
  end if;
  return new;
end $$;
drop trigger if exists staff_main_department on staff;
create trigger staff_main_department after insert or update of department_id on staff for each row execute function eduos_staff_main_department();

-- A sensible first guess at which subject sits in which department. Schools change it on screen.
create or replace function eduos_default_department_subjects(inst uuid) returns int language sql set search_path from current as $$
  with guess as (
    select s.id as subject_id, (
      select d.id from departments d where d.institution_id = inst and d.name ~* (case
        when s.name ~* 'literature|english|kiswahili|language|french|german|arabic|chinese|mandarin|communication' then '^language'
        when s.name ~* 'math|calculus|statistic' then '^math'
        when s.name ~* 'pre-technical|agricultur|home science|computer|business studies|technical|aviation|electric|woodwork|metalwork|power' then '^technical'
        when s.name ~* 'biology|chemistry|physics|science|environment|nutrition|health' then '^science'
        when s.name ~* 'histor|geograph|religio|\mcre\M|\mire\M|\mhre\M|social|citizen|life skills|community|business' then '^humanities'
        when s.name ~* 'creative|\mart|music|dance|theatre|film|sport|physical education' then '^creative'
        else '^$' end) limit 1) as a,
      (select d.id from departments d where d.institution_id = inst and (
         (s.name ~* 'agricultur|computer|home science|pre-technical' and d.name ~* '^science') or
         (s.name ~* 'business' and d.name ~* '^humanities')) limit 1) as b
    from subjects s where s.institution_id = inst and not exists (select 1 from department_subjects x where x.subject_id = s.id)
  ), put as (
    insert into department_subjects (institution_id, department_id, subject_id)
    select inst, coalesce(a, b), subject_id from guess where coalesce(a, b) is not null
    on conflict do nothing returning 1)
  select count(*)::int from put
$$;

insert into department_members (institution_id, department_id, staff_id)
  select institution_id, department_id, id from staff where department_id is not null on conflict do nothing;
select eduos_default_department_subjects(id) from institutions;

-- ───── Titles: people ask, the school confirms.
create table if not exists staff_titles (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  staff_id uuid not null references staff(id) on delete cascade,
  title text not null check (char_length(title) between 2 and 60),
  status text not null default 'asked' check (status in ('asked', 'confirmed', 'declined')),
  asked_by uuid references users(id) on delete set null,
  decided_by uuid references users(id) on delete set null,
  decided_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists staff_titles_uq on staff_titles(staff_id, lower(title)) where status <> 'declined';

-- ───── Recognition
create table if not exists recognitions (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  kind text not null check (kind in ('teacher', 'class', 'department', 'learner')),
  staff_id uuid references staff(id) on delete cascade,
  class_id uuid references classes(id) on delete cascade,
  department_id uuid references departments(id) on delete cascade,
  student_id uuid references students(id) on delete cascade,
  period_id uuid references academic_periods(id) on delete set null,
  title text not null check (char_length(title) between 2 and 80),
  reason text not null check (char_length(reason) between 2 and 280),
  evidence jsonb not null default '{}',
  show_families boolean not null default false,
  published_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  check (num_nonnulls(staff_id, class_id, department_id, student_id) = 1)
);
create index if not exists recognitions_idx on recognitions(institution_id, created_at desc);

select eduos_protect_tenant_tables();

-- ───── The profile belongs to the person, not the school, so it follows them.
create table if not exists staff_profiles (
  user_id uuid primary key references users(id) on delete cascade,
  headline text check (char_length(headline) <= 120),
  about text check (char_length(about) <= 1500),
  qualifications jsonb not null default '[]',
  experience jsonb not null default '[]',
  achievements jsonb not null default '[]',
  skills text[] not null default '{}',
  -- Off until the person chooses to be found by other schools.
  visible_to_schools boolean not null default false,
  updated_at timestamptz not null default now()
);

create table if not exists people_connections (
  id uuid primary key default gen_random_uuid(),
  from_user_id uuid not null references users(id) on delete cascade,
  from_institution_id uuid not null references institutions(id) on delete cascade,
  to_user_id uuid not null references users(id) on delete cascade,
  to_institution_id uuid not null references institutions(id) on delete cascade,
  note text check (char_length(note) <= 280),
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined', 'blocked')),
  blocked_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  answered_at timestamptz,
  check (from_user_id <> to_user_id)
);
create unique index if not exists people_connections_pair_uq on people_connections(least(from_user_id, to_user_id), greatest(from_user_id, to_user_id));
create index if not exists people_connections_to_idx on people_connections(to_user_id, status);

-- Everyone who works at a school: the staff list, plus owners and leaders who sign in without
-- being on it. The reader's own access rules apply (security_invoker).
create or replace view school_people with (security_invoker = true) as
  select s.institution_id, s.user_id, s.id as staff_id, s.job_title as job, s.full_name as name, s.created_at from staff s where s.user_id is not null and s.status <> 'exited'
  union all
  select distinct on (m.institution_id, m.user_id) m.institution_id, m.user_id, null::uuid, r.name, u.full_name, m.created_at
    from memberships m join roles r on r.id = m.role_id join users u on u.id = m.user_id
    where m.status = 'active' and r.dashboard in ('principal', 'teacher', 'staff') and not exists (select 1 from staff s where s.institution_id = m.institution_id and s.user_id = m.user_id)
    order by 1, 2, 6;
grant select on school_people to app_user;

-- Yes/no questions the policies need (they look at rows the caller cannot read directly).
create or replace function eduos_people_connected(a uuid, b uuid) returns boolean
language sql stable security definer set search_path from current as $$
  select exists (select 1 from people_connections c where c.status = 'accepted'
                 and least(c.from_user_id, c.to_user_id) = least(a, b) and greatest(c.from_user_id, c.to_user_id) = greatest(a, b))
$$;
create or replace function eduos_is_colleague(u uuid) returns boolean
language sql stable security definer set search_path from current as $$
  select exists (select 1 from school_people s where s.user_id = u and s.institution_id = app_institution_id())
$$;
create or replace function eduos_works_at(u uuid, inst uuid) returns boolean
language sql stable security definer set search_path from current as $$
  select exists (select 1 from school_people s join institutions i on i.id = s.institution_id where s.user_id = u and s.institution_id = inst and i.status = 'active')
$$;
create or replace function eduos_at_listed_school(u uuid) returns boolean
language sql stable security definer set search_path from current as $$
  select exists (select 1 from school_people s where s.user_id = u and eduos_network_listed(s.institution_id))
$$;

alter table staff_profiles enable row level security;
alter table staff_profiles force row level security;
drop policy if exists profile_own on staff_profiles;
drop policy if exists profile_read on staff_profiles;
drop policy if exists system_context on staff_profiles;
create policy profile_own on staff_profiles to app_user using (user_id = app_user_id()) with check (user_id = app_user_id());
create policy profile_read on staff_profiles for select to app_user
  using (eduos_is_colleague(user_id) or eduos_people_connected(user_id, app_user_id())
         or (visible_to_schools and eduos_network_listed(app_institution_id()) and eduos_at_listed_school(user_id)));
grant select, insert, update on staff_profiles to app_user;

alter table people_connections enable row level security;
alter table people_connections force row level security;
drop policy if exists connection_read on people_connections;
drop policy if exists connection_ask on people_connections;
drop policy if exists connection_answer on people_connections;
drop policy if exists connection_remove on people_connections;
drop policy if exists system_context on people_connections;
create policy connection_read on people_connections for select to app_user using (app_user_id() in (from_user_id, to_user_id));
create policy connection_ask on people_connections for insert to app_user
  with check (from_user_id = app_user_id() and from_institution_id = app_institution_id() and status = 'pending'
              and to_institution_id <> app_institution_id() and eduos_works_at(to_user_id, to_institution_id)
              and eduos_network_listed(app_institution_id()) and eduos_network_listed(to_institution_id));
create policy connection_answer on people_connections for update to app_user
  using (app_user_id() in (from_user_id, to_user_id))
  with check (app_user_id() in (from_user_id, to_user_id) and (status <> 'accepted' or to_user_id = app_user_id())); -- only the person asked can say yes
create policy connection_remove on people_connections for delete to app_user using (app_user_id() in (from_user_id, to_user_id) and (status <> 'blocked' or blocked_by = app_user_id()));
grant select, insert, delete, update (status, blocked_by, answered_at) on people_connections to app_user;

do $$
declare t text;
begin
  foreach t in array array['staff_profiles', 'people_connections'] loop
    execute format('create policy system_context on %I to %I using (true) with check (true)', t, current_user);
  end loop;
end $$;
grant execute on function eduos_people_connected(uuid, uuid) to app_user;
grant execute on function eduos_is_colleague(uuid) to app_user;
grant execute on function eduos_works_at(uuid, uuid) to app_user;
grant execute on function eduos_at_listed_school(uuid) to app_user;

-- People who had already agreed to be contacted by other schools stay findable.
insert into staff_profiles (user_id, about, visible_to_schools)
  select distinct on (user_id) user_id, bio, true from network_people where open_to_chat order by user_id, updated_at desc
  on conflict (user_id) do nothing;

-- Network notices gain connections between people and schools joining an event.
alter table network_notifications drop constraint if exists network_notifications_kind_check;
alter table network_notifications add constraint network_notifications_kind_check check (kind in
  ('connection_request','connection_accepted','reaction','comment','rsvp','follow','message_request','report','person_request','person_accepted','event_join','event_answer'));
