-- Owlbrain update, 0031 to 0038. Paste all of it in the Supabase SQL editor and run it once.
-- It only adds things: nothing is deleted. Running it again is safe, finished parts are skipped.
-- If you already ran upgrade-0031-0035.sql, this skips those parts and adds only the new ones.
--   0031  staff receipts
--   0032  departments, staff profiles, recognition
--   0033  chat and joint events
--   0034  exam papers
--   0035  faster admissions
--   0036  school types: sections, day or boarding, who runs it
--   0037  support for learners, scholarships and jobs
--   0038  school websites, logos and the free school page
set search_path = "eduos", public;

-- ═════════════ 0031_staff_receipts.sql ═════════════
do $eduos_0031_staff_receipts$
begin
  if not exists (select 1 from schema_migrations where name = '0031_staff_receipts.sql') then
    execute '-- Staff receipts: anyone on the staff (driver, cook, nurse, teacher…) photographs a receipt for
-- something bought for the school (fuel, food, repairs). Owlbrain reads it (AI, optional), the person
-- checks it and sends it, and someone who manages money approves it into an expense. The photo stays
-- attached to the expense. Safe to re-run.
--   draft      : photographed and read, not sent yet
--   pending    : sent, waiting for the bursar
--   needs_info : the bursar asked a question (staff_note)
--   approved   : recorded as an expense (expense_id)
--   rejected   : not accepted (staff_note is the reason)
create table if not exists expense_claims (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  claimed_by uuid not null references users(id) on delete cascade,
  status text not null default ''draft'' check (status in (''draft'', ''pending'', ''needs_info'', ''approved'', ''rejected'')),
  image text not null check (char_length(image) <= 2100000), -- data URL, about 1.5 MB of JPEG at most
  image_hash text not null,  -- the same photo cannot be sent twice
  ai_provider text,
  ai_read jsonb,             -- what the reader returned, as validated
  ai_confidence numeric(4,3),
  ai_warnings jsonb not null default ''[]'',
  category text check (category is null or char_length(category) <= 60),
  payee text check (payee is null or char_length(payee) <= 120),
  amount numeric(12,2) check (amount is null or amount > 0),
  spent_on date,
  receipt_no text check (receipt_no is null or char_length(receipt_no) <= 60),
  -- ''own'' = the person used their own money and the school owes it back
  paid_from text not null default ''school'' check (paid_from in (''own'', ''school'')),
  method text check (method is null or method in (''mpesa'', ''bank'', ''cash'', ''cheque'')),
  vehicle_reg text check (vehicle_reg is null or char_length(vehicle_reg) <= 20),
  litres numeric(8,2) check (litres is null or litres > 0),
  odometer int check (odometer is null or odometer >= 0),
  note text check (note is null or char_length(note) <= 300),
  staff_note text check (staff_note is null or char_length(staff_note) <= 300),
  expense_id uuid references expenses(id) on delete set null,
  decided_by uuid references users(id) on delete set null,
  decided_at timestamptz,
  repaid_at timestamptz,
  repaid_by uuid references users(id) on delete set null,
  repaid_reference text check (repaid_reference is null or char_length(repaid_reference) <= 60),
  submitted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists expense_claims_photo_uq on expense_claims(institution_id, image_hash)
  where status in (''pending'', ''needs_info'', ''approved'');
create index if not exists expense_claims_status_idx on expense_claims(institution_id, status, created_at desc);
create index if not exists expense_claims_person_idx on expense_claims(claimed_by, created_at desc);
create index if not exists expense_claims_expense_idx on expense_claims(expense_id) where expense_id is not null;

select eduos_protect_tenant_tables();';
    insert into schema_migrations(name) values ('0031_staff_receipts.sql');
  end if;
end $eduos_0031_staff_receipts$;

-- ═════════════ 0032_departments_profiles.sql ═════════════
do $eduos_0032_departments_profiles$
begin
  if not exists (select 1 from schema_migrations where name = '0032_departments_profiles.sql') then
    execute '-- Departments that work, staff profiles, connections between teachers, and recognition.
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
  role text not null default ''member'' check (role in (''head'', ''assistant'', ''member'')),
  added_at timestamptz not null default now(),
  primary key (department_id, staff_id)
);
create index if not exists department_members_staff_idx on department_members(staff_id);
create unique index if not exists department_members_head_uq on department_members(department_id) where role = ''head'';

alter table departments add column if not exists color text check (color is null or color ~ ''^#[0-9a-fA-F]{6}$'');
alter table departments add column if not exists about text check (char_length(about) <= 400);

-- A person''s main department (staff.department_id) always counts as a membership.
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
        when s.name ~* ''literature|english|kiswahili|language|french|german|arabic|chinese|mandarin|communication'' then ''^language''
        when s.name ~* ''math|calculus|statistic'' then ''^math''
        when s.name ~* ''pre-technical|agricultur|home science|computer|business studies|technical|aviation|electric|woodwork|metalwork|power'' then ''^technical''
        when s.name ~* ''biology|chemistry|physics|science|environment|nutrition|health'' then ''^science''
        when s.name ~* ''histor|geograph|religio|\mcre\M|\mire\M|\mhre\M|social|citizen|life skills|community|business'' then ''^humanities''
        when s.name ~* ''creative|\mart|music|dance|theatre|film|sport|physical education'' then ''^creative''
        else ''^$'' end) limit 1) as a,
      (select d.id from departments d where d.institution_id = inst and (
         (s.name ~* ''agricultur|computer|home science|pre-technical'' and d.name ~* ''^science'') or
         (s.name ~* ''business'' and d.name ~* ''^humanities'')) limit 1) as b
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
  status text not null default ''asked'' check (status in (''asked'', ''confirmed'', ''declined'')),
  asked_by uuid references users(id) on delete set null,
  decided_by uuid references users(id) on delete set null,
  decided_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists staff_titles_uq on staff_titles(staff_id, lower(title)) where status <> ''declined'';

-- ───── Recognition
create table if not exists recognitions (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  kind text not null check (kind in (''teacher'', ''class'', ''department'', ''learner'')),
  staff_id uuid references staff(id) on delete cascade,
  class_id uuid references classes(id) on delete cascade,
  department_id uuid references departments(id) on delete cascade,
  student_id uuid references students(id) on delete cascade,
  period_id uuid references academic_periods(id) on delete set null,
  title text not null check (char_length(title) between 2 and 80),
  reason text not null check (char_length(reason) between 2 and 280),
  evidence jsonb not null default ''{}'',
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
  qualifications jsonb not null default ''[]'',
  experience jsonb not null default ''[]'',
  achievements jsonb not null default ''[]'',
  skills text[] not null default ''{}'',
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
  status text not null default ''pending'' check (status in (''pending'', ''accepted'', ''declined'', ''blocked'')),
  blocked_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  answered_at timestamptz,
  check (from_user_id <> to_user_id)
);
create unique index if not exists people_connections_pair_uq on people_connections(least(from_user_id, to_user_id), greatest(from_user_id, to_user_id));
create index if not exists people_connections_to_idx on people_connections(to_user_id, status);

-- Everyone who works at a school: the staff list, plus owners and leaders who sign in without
-- being on it. The reader''s own access rules apply (security_invoker).
create or replace view school_people with (security_invoker = true) as
  select s.institution_id, s.user_id, s.id as staff_id, s.job_title as job, s.full_name as name, s.created_at from staff s where s.user_id is not null and s.status <> ''exited''
  union all
  select distinct on (m.institution_id, m.user_id) m.institution_id, m.user_id, null::uuid, r.name, u.full_name, m.created_at
    from memberships m join roles r on r.id = m.role_id join users u on u.id = m.user_id
    where m.status = ''active'' and r.dashboard in (''principal'', ''teacher'', ''staff'') and not exists (select 1 from staff s where s.institution_id = m.institution_id and s.user_id = m.user_id)
    order by 1, 2, 6;
grant select on school_people to app_user;

-- Yes/no questions the policies need (they look at rows the caller cannot read directly).
create or replace function eduos_people_connected(a uuid, b uuid) returns boolean
language sql stable security definer set search_path from current as $$
  select exists (select 1 from people_connections c where c.status = ''accepted''
                 and least(c.from_user_id, c.to_user_id) = least(a, b) and greatest(c.from_user_id, c.to_user_id) = greatest(a, b))
$$;
create or replace function eduos_is_colleague(u uuid) returns boolean
language sql stable security definer set search_path from current as $$
  select exists (select 1 from school_people s where s.user_id = u and s.institution_id = app_institution_id())
$$;
create or replace function eduos_works_at(u uuid, inst uuid) returns boolean
language sql stable security definer set search_path from current as $$
  select exists (select 1 from school_people s join institutions i on i.id = s.institution_id where s.user_id = u and s.institution_id = inst and i.status = ''active'')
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
  with check (from_user_id = app_user_id() and from_institution_id = app_institution_id() and status = ''pending''
              and to_institution_id <> app_institution_id() and eduos_works_at(to_user_id, to_institution_id)
              and eduos_network_listed(app_institution_id()) and eduos_network_listed(to_institution_id));
create policy connection_answer on people_connections for update to app_user
  using (app_user_id() in (from_user_id, to_user_id))
  with check (app_user_id() in (from_user_id, to_user_id) and (status <> ''accepted'' or to_user_id = app_user_id())); -- only the person asked can say yes
create policy connection_remove on people_connections for delete to app_user using (app_user_id() in (from_user_id, to_user_id) and (status <> ''blocked'' or blocked_by = app_user_id()));
grant select, insert, delete, update (status, blocked_by, answered_at) on people_connections to app_user;

do $$
declare t text;
begin
  foreach t in array array[''staff_profiles'', ''people_connections''] loop
    execute format(''create policy system_context on %I to %I using (true) with check (true)'', t, current_user);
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
  (''connection_request'',''connection_accepted'',''reaction'',''comment'',''rsvp'',''follow'',''message_request'',''report'',''person_request'',''person_accepted'',''event_join'',''event_answer''));';
    insert into schema_migrations(name) values ('0032_departments_profiles.sql');
  end if;
end $eduos_0032_departments_profiles$;

-- ═════════════ 0033_chat_joint_events.sql ═════════════
do $eduos_0033_chat_joint_events$
begin
  if not exists (select 1 from schema_migrations where name = '0033_chat_joint_events.sql') then
    execute '-- 0033: staff chat and joint events between schools.
--
--   chat_threads     one-to-one chats, groups and channels (a channel: only admins write)
--   chat_members     who is in a chat, what has reached them, what they have read, who is typing
--   chat_messages    messages (reply, edit, delete)
--   chat_files       photos and documents sent in a chat
--   chat_reactions   one emoji per person per message
--   chat_requests    people of the same school asking to join a group
--   chat_reports     reported messages, with a copy of only the messages around them
--   chat_presence    when a person was last here
--   network_event_schools  schools that are interested in, or have asked to join, a joint event
--   network_posters        poster pictures for events
--
-- Only members can read a chat. People from one school can always chat. People from different
-- schools must be connected with each other first, and the database checks that on every message.
-- Conversations from the earlier Network chat are copied in; nothing is deleted.

create table if not exists chat_threads (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in (''direct'', ''group'', ''channel'')),
  title text check (char_length(title) <= 60),
  about text check (char_length(about) <= 300),
  institution_id uuid not null references institutions(id) on delete cascade, -- the school it was started at
  created_by uuid references users(id) on delete set null,
  department_id uuid unique references departments(id) on delete cascade,
  -- The two people of a one-to-one chat, in a fixed order, so there is only ever one.
  direct_key text unique,
  open_to_ask boolean not null default false,
  created_at timestamptz not null default now(),
  last_message_at timestamptz not null default now(),
  check ((kind = ''direct'') = (direct_key is not null))
);
create index if not exists chat_threads_inst_idx on chat_threads(institution_id) where open_to_ask;

create table if not exists chat_members (
  thread_id uuid not null references chat_threads(id) on delete cascade,
  institution_id uuid not null references institutions(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  role text not null default ''member'' check (role in (''admin'', ''member'')),
  joined_at timestamptz not null default now(),
  last_delivered_at timestamptz,
  last_read_at timestamptz,
  typing_at timestamptz,
  muted boolean not null default false,
  primary key (thread_id, user_id)
);
create index if not exists chat_members_user_idx on chat_members(user_id, institution_id);

create table if not exists chat_files (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references chat_threads(id) on delete cascade,
  institution_id uuid not null references institutions(id) on delete cascade,
  user_id uuid references users(id) on delete set null,
  name text not null check (char_length(name) between 1 and 120),
  mime text not null,
  size int not null check (size between 1 and 3200000),
  data text not null,
  created_at timestamptz not null default now()
);
create index if not exists chat_files_thread_idx on chat_files(thread_id);

create table if not exists chat_messages (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references chat_threads(id) on delete cascade,
  institution_id uuid not null references institutions(id) on delete cascade,
  user_id uuid references users(id) on delete set null,
  kind text not null default ''text'' check (kind in (''text'', ''note'')), -- note: "Grace added Rose"
  body text not null default '''' check (char_length(body) <= 4000),
  reply_to uuid references chat_messages(id) on delete set null,
  file_id uuid references chat_files(id) on delete set null,
  created_at timestamptz not null default clock_timestamp(),
  edited_at timestamptz,
  deleted_at timestamptz,
  changed_at timestamptz not null default clock_timestamp()
);
create index if not exists chat_messages_thread_idx on chat_messages(thread_id, created_at desc);
create index if not exists chat_messages_changed_idx on chat_messages(thread_id, changed_at);

create table if not exists chat_reactions (
  message_id uuid not null references chat_messages(id) on delete cascade,
  thread_id uuid not null references chat_threads(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  emoji text not null check (char_length(emoji) <= 16),
  created_at timestamptz not null default now(),
  primary key (message_id, user_id)
);
create index if not exists chat_reactions_thread_idx on chat_reactions(thread_id);

create table if not exists chat_requests (
  thread_id uuid not null references chat_threads(id) on delete cascade,
  institution_id uuid not null references institutions(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (thread_id, user_id)
);

create table if not exists chat_reports (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid references chat_threads(id) on delete set null,
  message_id uuid references chat_messages(id) on delete set null,
  institution_id uuid not null references institutions(id) on delete cascade, -- the reporter''s school: its leaders review it
  reported_by uuid references users(id) on delete set null,
  reason text not null check (reason in (''rude'', ''harassment'', ''learner_details'', ''spam'', ''other'')),
  details text check (char_length(details) <= 500),
  copy jsonb not null default ''[]'', -- the reported message and the ten before it, nothing else
  status text not null default ''open'' check (status in (''open'', ''handled'', ''removed'')),
  handled_by uuid references users(id) on delete set null,
  handled_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists chat_reports_idx on chat_reports(institution_id, status);

create table if not exists chat_presence (
  user_id uuid primary key references users(id) on delete cascade,
  last_seen_at timestamptz not null default now()
);

-- ───── Questions the policies ask
create or replace function eduos_chat_role(thread uuid) returns text
language sql stable security definer set search_path from current as $$
  select m.role from chat_members m where m.thread_id = thread and m.user_id = app_user_id() and m.institution_id = app_institution_id()
$$;
create or replace function eduos_chat_started(thread uuid) returns boolean
language sql stable security definer set search_path from current as $$
  select exists (select 1 from chat_threads t where t.id = thread and t.created_by = app_user_id() and t.institution_id = app_institution_id())
$$;
-- May the caller write here? A channel: admins only. One-to-one: colleagues, or connected people.
create or replace function eduos_chat_can_write(thread uuid) returns boolean
language sql stable security definer set search_path from current as $$
  select exists (
    select 1 from chat_threads t join chat_members me on me.thread_id = t.id and me.user_id = app_user_id() and me.institution_id = app_institution_id()
    where t.id = thread and case t.kind
      when ''channel'' then me.role = ''admin''
      when ''direct'' then exists (select 1 from chat_members o where o.thread_id = t.id and o.user_id <> me.user_id
                                  and (eduos_is_colleague(o.user_id) or eduos_people_connected(o.user_id, me.user_id)))
      else true end)
$$;
create or replace function eduos_chat_shares(other uuid) returns boolean
language sql stable security definer set search_path from current as $$
  select exists (select 1 from chat_members a join chat_members b on b.thread_id = a.thread_id where a.user_id = app_user_id() and b.user_id = other)
$$;
-- A changed reaction counts as a changed message, so open chats pick it up.
create or replace function eduos_chat_touch() returns trigger
language plpgsql security definer set search_path from current as $$
begin
  update chat_messages set changed_at = clock_timestamp() where id = coalesce(new.message_id, old.message_id);
  return null;
end $$;
drop trigger if exists chat_reaction_touch on chat_reactions;
create trigger chat_reaction_touch after insert or update or delete on chat_reactions for each row execute function eduos_chat_touch();

-- ───── Joint events
alter table network_posts add column if not exists joint boolean not null default false;
alter table network_posts add column if not exists joint_name text check (char_length(joint_name) <= 120);
alter table network_posts add column if not exists school_limit int check (school_limit is null or school_limit between 2 and 500);
alter table network_posts add column if not exists apply_by date;
alter table network_posts add column if not exists poster_id uuid;

create table if not exists network_posters (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  created_by uuid references users(id) on delete set null,
  mime text not null check (mime in (''image/jpeg'', ''image/png'', ''image/webp'')),
  data text not null check (char_length(data) <= 2800000),
  created_at timestamptz not null default now()
);
create table if not exists network_event_schools (
  post_id uuid not null references network_posts(id) on delete cascade,
  institution_id uuid not null references institutions(id) on delete cascade,
  status text not null check (status in (''interested'', ''applied'', ''accepted'', ''declined'')),
  learners int check (learners is null or learners between 0 and 5000), -- how many are coming, never who
  note text check (char_length(note) <= 300),
  asked_by uuid references users(id) on delete set null,
  answered_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (post_id, institution_id)
);
create or replace function eduos_hosts_event(post uuid) returns boolean
language sql stable security definer set search_path from current as $$
  select exists (select 1 from network_posts p where p.id = post and p.institution_id = app_institution_id())
$$;

-- ───── Who may do what
do $$
declare t text;
declare p record;
begin
  foreach t in array array[''chat_threads'',''chat_members'',''chat_files'',''chat_messages'',''chat_reactions'',''chat_requests'',''chat_reports'',''chat_presence'',''network_posters'',''network_event_schools''] loop
    execute format(''alter table %I enable row level security'', t);
    execute format(''alter table %I force row level security'', t);
    for p in select policyname from pg_policies where schemaname = current_schema() and tablename = t loop
      execute format(''drop policy %I on %I'', p.policyname, t);
    end loop;
    execute format(''create policy system_context on %I to %I using (true) with check (true)'', t, current_user);
  end loop;
end $$;

create policy thread_read on chat_threads for select to app_user
  using (eduos_chat_role(id) is not null or (created_by = app_user_id() and institution_id = app_institution_id())
         or (open_to_ask and kind <> ''direct'' and institution_id = app_institution_id()));
create policy thread_start on chat_threads for insert to app_user
  with check (institution_id = app_institution_id() and created_by = app_user_id() and department_id is null and eduos_is_colleague(app_user_id()));
create policy thread_touch on chat_threads for update to app_user using (eduos_chat_role(id) is not null) with check (eduos_chat_role(id) is not null);
grant select, insert, update (title, about, open_to_ask, last_message_at) on chat_threads to app_user;

create policy member_read on chat_members for select to app_user using (eduos_chat_role(thread_id) is not null or user_id = app_user_id());
create policy member_add on chat_members for insert to app_user
  with check ((eduos_chat_role(thread_id) = ''admin'' or eduos_chat_started(thread_id))
              and (user_id = app_user_id() and institution_id = app_institution_id()
                   or (institution_id = app_institution_id() and eduos_is_colleague(user_id))
                   or (eduos_works_at(user_id, institution_id) and eduos_people_connected(user_id, app_user_id()))));
create policy member_change on chat_members for update to app_user
  using (user_id = app_user_id() or eduos_chat_role(thread_id) = ''admin'')
  with check (user_id = app_user_id() or eduos_chat_role(thread_id) = ''admin'');
create policy member_remove on chat_members for delete to app_user using (user_id = app_user_id() or eduos_chat_role(thread_id) = ''admin'');
grant select, insert, delete, update (role, last_delivered_at, last_read_at, typing_at, muted) on chat_members to app_user;
-- Reading times belong to the person; only an admin may change a role.
create or replace function eduos_chat_member_guard() returns trigger
language plpgsql set search_path from current as $$
begin
  if app_user_id() is null then return new; end if; -- the system itself
  if new.role is distinct from old.role and coalesce(eduos_chat_role(old.thread_id), '''') <> ''admin'' then raise exception ''Only an admin can change who is an admin''; end if;
  if old.user_id <> app_user_id() and (new.last_read_at, new.last_delivered_at, new.typing_at, new.muted) is distinct from (old.last_read_at, old.last_delivered_at, old.typing_at, old.muted)
    then raise exception ''Not yours to change''; end if;
  return new;
end $$;
drop trigger if exists chat_member_guard on chat_members;
create trigger chat_member_guard before update on chat_members for each row execute function eduos_chat_member_guard();

create policy file_read on chat_files for select to app_user using (eduos_chat_role(thread_id) is not null);
create policy file_add on chat_files for insert to app_user with check (institution_id = app_institution_id() and user_id = app_user_id() and eduos_chat_can_write(thread_id));
create policy file_remove on chat_files for delete to app_user using (user_id = app_user_id() or eduos_chat_role(thread_id) = ''admin'');
grant select, insert, delete on chat_files to app_user;

create policy message_read on chat_messages for select to app_user using (eduos_chat_role(thread_id) is not null);
create policy message_send on chat_messages for insert to app_user
  with check (institution_id = app_institution_id() and user_id = app_user_id() and (eduos_chat_can_write(thread_id) or (kind = ''note'' and eduos_chat_role(thread_id) is not null)));
create policy message_change on chat_messages for update to app_user
  using (user_id = app_user_id() or eduos_chat_role(thread_id) = ''admin'') with check (user_id = app_user_id() or eduos_chat_role(thread_id) = ''admin'');
grant select, insert, update (body, file_id, edited_at, deleted_at, changed_at) on chat_messages to app_user;

create policy reaction_read on chat_reactions for select to app_user using (eduos_chat_role(thread_id) is not null);
create policy reaction_own on chat_reactions to app_user using (user_id = app_user_id())
  with check (user_id = app_user_id() and eduos_chat_role(thread_id) is not null and exists (select 1 from chat_messages m where m.id = message_id and m.thread_id = chat_reactions.thread_id));
grant select, insert, update, delete on chat_reactions to app_user;

create policy request_read on chat_requests for select to app_user using (user_id = app_user_id() or eduos_chat_role(thread_id) = ''admin'');
create policy request_ask on chat_requests for insert to app_user
  with check (user_id = app_user_id() and institution_id = app_institution_id()
              and exists (select 1 from chat_threads t where t.id = thread_id and t.open_to_ask and t.institution_id = app_institution_id()));
create policy request_remove on chat_requests for delete to app_user using (user_id = app_user_id() or eduos_chat_role(thread_id) = ''admin'');
grant select, insert, delete on chat_requests to app_user;

create policy report_read on chat_reports for select to app_user using (institution_id = app_institution_id());
create policy report_send on chat_reports for insert to app_user with check (institution_id = app_institution_id() and reported_by = app_user_id() and eduos_chat_role(thread_id) is not null);
create policy report_answer on chat_reports for update to app_user using (institution_id = app_institution_id()) with check (institution_id = app_institution_id());
grant select, insert, update (status, handled_by, handled_at) on chat_reports to app_user;

create policy presence_read on chat_presence for select to app_user
  using (user_id = app_user_id() or eduos_is_colleague(user_id) or eduos_people_connected(user_id, app_user_id()) or eduos_chat_shares(user_id));
create policy presence_own on chat_presence to app_user using (user_id = app_user_id()) with check (user_id = app_user_id());
grant select, insert, update on chat_presence to app_user;

-- A poster is visible wherever its event is visible (the posts'' own rules apply inside).
create policy poster_read on network_posters for select to app_user
  using (institution_id = app_institution_id() or exists (select 1 from network_posts p where p.poster_id = network_posters.id));
create policy poster_add on network_posters for insert to app_user with check (institution_id = app_institution_id() and created_by = app_user_id());
create policy poster_remove on network_posters for delete to app_user using (institution_id = app_institution_id());
grant select, insert, delete on network_posters to app_user;

create policy joining_read on network_event_schools for select to app_user
  using (institution_id = app_institution_id() or status = ''accepted'' or eduos_hosts_event(post_id));
create policy joining_ask on network_event_schools for insert to app_user
  with check (institution_id = app_institution_id() and asked_by = app_user_id() and status in (''interested'', ''applied'') and eduos_network_listed(app_institution_id())
              and exists (select 1 from network_posts p where p.id = post_id and p.joint and p.institution_id <> app_institution_id()));
create policy joining_change on network_event_schools for update to app_user
  using (institution_id = app_institution_id() or eduos_hosts_event(post_id))
  with check ((institution_id = app_institution_id() and status in (''interested'', ''applied'')) or eduos_hosts_event(post_id)); -- only the host can accept
create policy joining_remove on network_event_schools for delete to app_user using (institution_id = app_institution_id());
grant select, insert, delete, update (status, learners, note, asked_by, answered_by, updated_at) on network_event_schools to app_user;

grant execute on function eduos_chat_role(uuid), eduos_chat_started(uuid), eduos_chat_can_write(uuid), eduos_chat_shares(uuid), eduos_hosts_event(uuid) to app_user;

-- ───── Bring the earlier Network conversations along
insert into chat_threads (id, kind, title, institution_id, created_by, direct_key, created_at, last_message_at)
  select distinct on (coalesce(k.key, t.id::text)) t.id, t.kind, left(t.title, 60), t.created_by_institution_id, t.created_by, k.key, t.created_at, t.last_message_at
  from network_threads t
  left join lateral (select string_agg(m.user_id::text, '':'' order by m.user_id::text) as key from network_thread_members m where m.thread_id = t.id having count(*) = 2) k on t.kind = ''direct''
  where t.status in (''active'', ''request'') and (t.kind = ''group'' or k.key is not null)
  order by coalesce(k.key, t.id::text), t.last_message_at desc
  on conflict do nothing;
insert into chat_members (thread_id, institution_id, user_id, role, joined_at, last_delivered_at, last_read_at)
  select distinct on (m.thread_id, m.user_id) m.thread_id, m.institution_id, m.user_id, case when t.kind = ''group'' and m.user_id = t.created_by then ''admin'' else ''member'' end, m.joined_at, m.last_read_at, m.last_read_at
  from network_thread_members m join chat_threads t on t.id = m.thread_id order by m.thread_id, m.user_id, m.joined_at on conflict do nothing;
insert into chat_messages (id, thread_id, institution_id, user_id, body, created_at, changed_at)
  select m.id, m.thread_id, m.institution_id, m.author_user_id, m.body, m.created_at, m.created_at from network_messages m join chat_threads t on t.id = m.thread_id on conflict do nothing;
-- Two people who were already talking count as connected, so their chat stays open.
insert into people_connections (from_user_id, from_institution_id, to_user_id, to_institution_id, status, answered_at)
  select a.user_id, a.institution_id, b.user_id, b.institution_id, ''accepted'', now()
  from network_threads o join chat_threads t on t.id = o.id and t.kind = ''direct'' and o.status = ''active''
  join chat_members a on a.thread_id = t.id and a.user_id = t.created_by join chat_members b on b.thread_id = t.id and b.user_id <> a.user_id
  where a.institution_id <> b.institution_id on conflict do nothing;';
    insert into schema_migrations(name) values ('0033_chat_joint_events.sql');
  end if;
end $eduos_0033_chat_joint_events$;

-- ═════════════ 0034_exam_papers.sql ═════════════
do $eduos_0034_exam_papers$
begin
  if not exists (select 1 from schema_migrations where name = '0034_exam_papers.sql') then
    execute '-- Exam paper maker. Teachers set papers here; only the teacher a paper is given to can open it until
-- it is sent for approval. (exam_papers, from 0017, is the exam TIMETABLE: a date, a room and a class.)
--
--   exam_paper_docs    the paper itself: questions, answers, look and status
--   exam_paper_images  pictures used in a paper (served only to people who may open that paper)
--   exam_paper_opens   who opened, edited, printed, sent, approved or moved a paper, and when
--
-- Safe to run twice.
create table if not exists exam_paper_docs (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  title text not null check (char_length(title) between 2 and 160),
  subject_id uuid not null references subjects(id) on delete cascade,
  class_id uuid references classes(id) on delete set null,
  -- The only person who can open the paper while it is being written.
  setter_staff_id uuid references staff(id) on delete set null,
  exam_paper_id uuid references exam_papers(id) on delete set null, -- optional: the sitting on the exam timetable
  status text not null default ''draft'' check (status in (''draft'', ''submitted'', ''changes_requested'', ''approved'')),
  content jsonb not null default ''{}'' check (octet_length(content::text) <= 600000),
  version int not null default 1,           -- goes up on every save, so two tabs never overwrite each other
  total_marks numeric(7,1) not null default 0,
  question_count int not null default 0,
  due_on date,
  review_note text check (review_note is null or char_length(review_note) <= 500),
  created_by uuid references users(id) on delete set null,
  submitted_at timestamptz,
  reviewed_by uuid references users(id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists exam_paper_docs_status_idx on exam_paper_docs(institution_id, status, updated_at desc);
create index if not exists exam_paper_docs_setter_idx on exam_paper_docs(setter_staff_id, updated_at desc);
create index if not exists exam_paper_docs_exam_idx on exam_paper_docs(exam_paper_id) where exam_paper_id is not null;

create table if not exists exam_paper_images (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  paper_id uuid not null references exam_paper_docs(id) on delete cascade,
  image text not null check (char_length(image) <= 1700000), -- data URL, about 1.2 MB at most
  uploaded_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists exam_paper_images_paper_idx on exam_paper_images(paper_id);

create table if not exists exam_paper_opens (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  paper_id uuid not null references exam_paper_docs(id) on delete cascade,
  user_id uuid references users(id) on delete set null,
  who text not null, -- the name at the time, kept even if the account goes
  action text not null check (action in (''create'', ''open'', ''edit'', ''print'', ''print_answers'', ''submit'', ''withdraw'', ''approve'', ''changes'', ''reassign'')),
  detail text check (detail is null or char_length(detail) <= 500),
  at timestamptz not null default clock_timestamp()
);
create index if not exists exam_paper_opens_paper_idx on exam_paper_opens(paper_id, at desc);

select eduos_protect_tenant_tables();

-- The record of who opened a paper can be added to and read, never changed.
revoke update, delete on exam_paper_opens from app_user;';
    insert into schema_migrations(name) values ('0034_exam_papers.sql');
  end if;
end $eduos_0034_exam_papers$;

-- ═════════════ 0035_faster_admissions.sql ═════════════
do $eduos_0035_faster_admissions$
begin
  if not exists (select 1 from schema_migrations where name = '0035_faster_admissions.sql') then
    execute '-- Faster admissions: places and waiting list, offer reply dates, documents by photo, deposits that
-- hold a place, moving a learner between two Owlbrain schools, and "we are returning" rounds.
-- Safe to run twice.

-- ───── Offers with a reply-by date, and the optional deposit
alter table admission_applications add column if not exists offer_reply_by date;
alter table admission_applications add column if not exists transfer_pack_id uuid;
create unique index if not exists admission_applications_pack_uq on admission_applications(transfer_pack_id) where transfer_pack_id is not null;
alter table admission_applications drop constraint if exists admission_applications_source_check;
alter table admission_applications add constraint admission_applications_source_check check (source in (''online'',''walk_in'',''transfer''));

alter table admission_settings add column if not exists deposit_amount numeric(12,2) check (deposit_amount is null or deposit_amount between 1 and 1000000);
alter table admission_settings add column if not exists deposit_note text check (char_length(deposit_note) <= 300);

-- ───── Places per level and intake year. No row, or places null = no limit.
-- The row is also the lock that stops two people giving away the same last place.
create table if not exists admission_places (
  institution_id uuid not null references institutions(id) on delete cascade,
  intake_year int not null check (intake_year between 2000 and 2100),
  level_id uuid not null references levels(id) on delete cascade,
  places int check (places is null or places between 0 and 5000),
  updated_by uuid references users(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (institution_id, intake_year, level_id)
);

-- ───── Photos of the birth certificate, report card and passport photo.
-- Until the form is sent they belong to a draft (only the hash of its secret is kept).
create table if not exists admission_documents (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  application_id uuid references admission_applications(id) on delete cascade,
  draft_hash text,
  kind text not null check (kind in (''birth_certificate'',''report_card'',''passport_photo'',''other'')),
  image text not null check (char_length(image) <= 1700000),
  bytes int not null,
  consented_at timestamptz not null default now(),
  uploaded_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  check (application_id is not null or draft_hash is not null)
);
create index if not exists admission_documents_app_idx on admission_documents(application_id);
create index if not exists admission_documents_draft_idx on admission_documents(institution_id, draft_hash) where application_id is null;

-- ───── Deposits. The money itself is a normal payments row without a learner (''unmatched'');
-- enrolment gives that same row to the learner, so it can only ever count once.
create table if not exists admission_deposits (
  payment_id uuid primary key references payments(id) on delete cascade,
  institution_id uuid not null references institutions(id) on delete cascade,
  application_id uuid not null references admission_applications(id) on delete cascade,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists admission_deposits_app_idx on admission_deposits(application_id);

-- ───── "Are you coming back next year?"
create table if not exists returning_rounds (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  for_year int not null check (for_year between 2000 and 2100),
  level_ids uuid[] not null,
  reply_by date not null,
  closed_at timestamptz,
  reminded_at timestamptz,
  opened_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (institution_id, for_year)
);
create table if not exists returning_answers (
  round_id uuid not null references returning_rounds(id) on delete cascade,
  student_id uuid not null references students(id) on delete cascade,
  institution_id uuid not null references institutions(id) on delete cascade,
  answer text not null check (answer in (''yes'',''no'',''unsure'')),
  answered_by uuid references users(id) on delete set null,
  by_staff boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (round_id, student_id)
);

-- ───── Moving a learner to another Owlbrain school.
-- Not a tenant table: the old school owns the pack; the new school sees it only after entering the
-- code, which eduos_claim_transfer() checks. The snapshot is written only after consent.
create table if not exists transfer_packs (
  id uuid primary key default gen_random_uuid(),
  from_institution_id uuid not null references institutions(id) on delete cascade,
  student_id uuid references students(id) on delete set null,
  status text not null default ''awaiting_consent'' check (status in (''awaiting_consent'',''consented'',''ready'',''received'',''refused'',''cancelled'')),
  include_health boolean not null default false,
  consent_method text check (consent_method in (''portal'',''signed_form'',''in_person'',''phone'')),
  consent_by text check (char_length(consent_by) <= 120),
  consent_user_id uuid references users(id) on delete set null,
  consented_at timestamptz,
  code_hash text unique,
  expires_at timestamptz,
  snapshot jsonb,
  to_institution_id uuid references institutions(id) on delete set null,
  received_by_school text,
  received_at timestamptz,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  check (snapshot is null or consented_at is not null),
  check (code_hash is null or (snapshot is not null and expires_at is not null))
);
create index if not exists transfer_packs_student_idx on transfer_packs(student_id);
create unique index if not exists transfer_packs_one_open on transfer_packs(student_id) where status in (''awaiting_consent'',''consented'',''ready'');

alter table transfer_packs enable row level security;
alter table transfer_packs force row level security;
drop policy if exists pack_owner_read on transfer_packs;
drop policy if exists pack_owner_add on transfer_packs;
drop policy if exists pack_owner_change on transfer_packs;
drop policy if exists pack_received_read on transfer_packs;
drop policy if exists system_context on transfer_packs;
create policy pack_owner_read on transfer_packs for select to app_user using (from_institution_id = app_institution_id());
create policy pack_owner_add on transfer_packs for insert to app_user
  with check (from_institution_id = app_institution_id() and status = ''awaiting_consent'' and to_institution_id is null and snapshot is null
              and exists (select 1 from students s where s.id = student_id and s.institution_id = app_institution_id()));
-- Once another school has received it, nobody can change it.
create policy pack_owner_change on transfer_packs for update to app_user
  using (from_institution_id = app_institution_id() and status <> ''received'')
  with check (from_institution_id = app_institution_id() and status <> ''received'' and to_institution_id is null);
create policy pack_received_read on transfer_packs for select to app_user using (to_institution_id = app_institution_id() and status = ''received'');
grant select, insert, update on transfer_packs to app_user;
do $$
begin
  execute format(''create policy system_context on transfer_packs to %I using (true) with check (true)'', current_user);
end $$;

-- The only way across: the school that holds the code takes the pack, once, before it expires.
-- Returns nothing for a wrong, used, expired or cancelled code (the caller cannot tell which).
create or replace function eduos_claim_transfer(p_code_hash text)
returns table (pack_id uuid, from_school text, pack_snapshot jsonb)
language plpgsql security definer set search_path from current as $$
declare
  k transfer_packs%rowtype;
  me uuid := app_institution_id();
  my_name text;
begin
  if me is null or p_code_hash is null then return; end if;
  select * into k from transfer_packs t
    where t.code_hash = p_code_hash and t.status = ''ready'' and t.expires_at > now() and t.from_institution_id <> me for update;
  if not found then return; end if;
  select i.name into my_name from institutions i where i.id = me and i.status = ''active'';
  if my_name is null then return; end if;
  update transfer_packs t set status = ''received'', to_institution_id = me, received_by_school = my_name, received_at = now() where t.id = k.id;
  insert into audit_log (institution_id, action, entity, entity_id, data)
    values (k.from_institution_id, ''transfer.received'', ''student'', k.student_id::text, jsonb_build_object(''packId'', k.id, ''school'', my_name));
  return query select k.id, (select i.name from institutions i where i.id = k.from_institution_id), k.snapshot;
end $$;
revoke all on function eduos_claim_transfer(text) from public;
grant execute on function eduos_claim_transfer(text) to app_user;

select eduos_protect_tenant_tables();';
    insert into schema_migrations(name) values ('0035_faster_admissions.sql');
  end if;
end $eduos_0035_faster_admissions$;

-- ═════════════ 0036_school_types.sql ═════════════
do $eduos_0036_school_types$
begin
  if not exists (select 1 from schema_migrations where name = '0036_school_types.sql') then
    execute '-- What a school really is: the sections it runs (one or many), day or boarding, who owns it.
-- Safe to run more than once. Existing schools keep working; their sections are read from their classes.

alter table institutions drop constraint if exists institutions_institution_type_check;
alter table institutions add constraint institutions_institution_type_check check (institution_type in
  (''primary'',''comprehensive'',''junior'',''senior'',''secondary'',''combined'',''international'',''tvet'',''college'',''university''));

alter table institutions add column if not exists sections text[] not null default ''{}'';
alter table institutions add column if not exists day_boarding text check (day_boarding in (''day'',''boarding'',''both''));
alter table institutions add column if not exists ownership text check (ownership in (''public'',''private'',''faith'',''community''));
alter table institutions add column if not exists learner_mix text check (learner_mix in (''mixed'',''boys'',''girls''));
alter table institutions add column if not exists website text check (website is null or (website ~ ''^https?://'' and char_length(website) <= 300));
-- What the school calls its academic groups: a high school has departments, a university has schools or faculties.
alter table institutions add column if not exists division_word text check (division_word in (''department'',''school'',''faculty''));

-- Leaders may change these from the app (the table only allows named columns).
grant update (sections, day_boarding, ownership, learner_mix, website, division_word) on institutions to app_user;

-- A school can run two systems side by side (CBE and 8-4-4, CBE and Cambridge). Null or empty means "any".
-- subjects.offered_in holds pairs such as ''cbe:junior'', so Geography for Year 8 does not appear in Grade 8.
alter table levels add column if not exists curriculum text check (curriculum in (''cbe'',''844'',''cambridge'',''tvet'',''university''));
alter table subjects add column if not exists offered_in text[] not null default ''{}'';

update institutions i set sections = x.s from (
  select institution_id, array_agg(distinct case stage when ''lower_primary'' then ''primary'' when ''upper_primary'' then ''primary'' when ''secondary'' then ''forms'' else stage end) as s
  from levels where stage <> ''tertiary'' group by institution_id) x
where x.institution_id = i.id and i.sections = ''{}'';
update institutions set sections = array[institution_type] where sections = ''{}'' and institution_type in (''tvet'',''college'',''university'');
update institutions set division_word = ''school'' where division_word is null and institution_type = ''university'';

-- Existing classes follow the system their level belongs to, so a section added later does not mix with them.
update levels l set curriculum = case l.stage when ''secondary'' then ''844'' when ''tertiary'' then case i.institution_type when ''university'' then ''university'' else ''tvet'' end else ''cbe'' end
from institutions i where i.id = l.institution_id and l.curriculum is null;
update subjects s set offered_in = (
  select array_agg(distinct case st when ''secondary'' then ''844'' when ''tertiary'' then case i.institution_type when ''university'' then ''university'' else ''tvet'' end else ''cbe'' end || '':'' || st) from unnest(s.stages) st)
from institutions i where i.id = s.institution_id and s.offered_in = ''{}'' and cardinality(s.stages) > 0;';
    insert into schema_migrations(name) values ('0036_school_types.sql');
  end if;
end $eduos_0036_school_types$;

-- ═════════════ 0037_support_and_jobs.sql ═════════════
do $eduos_0037_support_and_jobs$
begin
  if not exists (select 1 from schema_migrations where name = '0037_support_and_jobs.sql') then
    execute '-- Support & jobs: needs a school asks for help with, scholarships, job openings and applicants.
-- Owlbrain never holds money here: a pledge is a promise, and "received" is the school saying it came.
-- Safe to run twice.

-- ───── A need. A learner''s need can never be open without a guardian''s recorded agreement.
create table if not exists support_needs (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  scope text not null check (scope in (''learner'',''school'')),
  kind text not null check (kind in (''fees'',''uniform'',''shoes'',''books'',''meals'',''sanitary_towels'',''transport'',''boarding'',''desks'',''water'',''building'',''equipment'',''other'')),
  student_id uuid references students(id) on delete set null,
  -- The only words about the learner that leave the school: a wide grade band, and girl/boy when the group is big enough.
  who_band text check (char_length(who_band) <= 60),
  who_gender text check (who_gender in (''female'',''male'')),
  title text not null check (char_length(title) between 3 and 120),
  story text not null default '''' check (char_length(story) <= 800),
  unit text not null default ''KES'' check (char_length(unit) between 1 and 40),
  needed numeric(12,2) not null check (needed > 0 and needed <= 100000000),
  deadline date,
  status text not null default ''draft'' check (status in (''draft'',''open'',''closed'')),
  listed boolean not null default true,
  consent_by text check (char_length(consent_by) <= 120),
  consent_relationship text check (char_length(consent_relationship) <= 40),
  consent_method text check (consent_method in (''signed_form'',''in_person'',''phone'')),
  consent_on date,
  consent_recorded_by uuid references users(id) on delete set null,
  consent_recorded_at timestamptz,
  thank_you text check (char_length(thank_you) <= 600),
  published_at timestamptz,
  taken_down_at timestamptz,
  taken_down_reason text check (char_length(taken_down_reason) <= 300),
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint support_needs_consent check (
    scope = ''school'' or status <> ''open''
    or (consent_recorded_at is not null and consent_by is not null and consent_method is not null and consent_on is not null and who_band is not null)),
  constraint support_needs_school_has_no_learner check (scope = ''learner'' or student_id is null)
);
create index if not exists support_needs_inst_idx on support_needs(institution_id, status);
create index if not exists support_needs_open_idx on support_needs(published_at desc) where status = ''open'';

-- ───── "I will help." The sponsor''s contacts are for the school only.
create table if not exists support_pledges (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  need_id uuid not null references support_needs(id) on delete cascade,
  reference text not null,
  name text not null check (char_length(name) between 2 and 120),
  phone text,
  email text,
  amount numeric(12,2) not null check (amount > 0),
  message text check (char_length(message) <= 500),
  hide_name boolean not null default false,
  status text not null default ''new'' check (status in (''new'',''contacted'',''cancelled'')),
  created_at timestamptz not null default now(),
  check (phone is not null or email is not null),
  unique (institution_id, reference)
);
create index if not exists support_pledges_need_idx on support_pledges(need_id);

-- ───── What really arrived, in one or more parts. For fees it points at the ordinary payment on the
-- learner''s fee account, so money is only ever written down in one place; a payment counts once.
create table if not exists support_receipts (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  need_id uuid not null references support_needs(id) on delete cascade,
  pledge_id uuid not null references support_pledges(id) on delete cascade,
  amount numeric(12,2) not null check (amount > 0),
  received_on date not null,
  payment_id uuid unique references payments(id) on delete cascade,
  recorded_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists support_receipts_pledge_idx on support_receipts(pledge_id);
create index if not exists support_receipts_need_idx on support_receipts(need_id);

-- ───── Scholarships and bursaries. A sponsor without an account sends one to a school (''proposed'');
-- that school checks it and runs it, so learners'' details never go to strangers.
create table if not exists support_offers (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  title text not null check (char_length(title) between 3 and 120),
  sponsor_name text not null check (char_length(sponsor_name) between 2 and 120),
  sponsor_kind text not null default ''school'' check (sponsor_kind in (''person'',''company'',''church'',''ngo'',''alumni'',''school'')),
  who_can_get text not null check (char_length(who_can_get) between 3 and 500),
  value text not null check (char_length(value) between 2 and 160),
  places int check (places between 1 and 5000),
  requirements text[] not null default ''{}'',
  deadline date,
  status text not null default ''draft'' check (status in (''proposed'',''draft'',''open'',''closed'')),
  listed boolean not null default true,
  contact_name text,
  contact_phone text,
  contact_email text,
  published_at timestamptz,
  taken_down_at timestamptz,
  taken_down_reason text check (char_length(taken_down_reason) <= 300),
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists support_offers_inst_idx on support_offers(institution_id, status);
create index if not exists support_offers_open_idx on support_offers(published_at desc) where status = ''open'';

-- ───── A learner put forward for a scholarship. The row belongs to the learner''s own school. The school
-- that runs the scholarship reads it only through eduos_offer_nominations(), which leaves out every name
-- until it has said yes AND the guardian has agreed to share the name.
create table if not exists support_nominations (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  offer_id uuid not null references support_offers(id) on delete cascade,
  student_id uuid not null references students(id) on delete cascade,
  who_band text not null check (char_length(who_band) <= 60),
  who_gender text check (who_gender in (''female'',''male'')),
  reason text not null check (char_length(reason) between 3 and 600),
  status text not null default ''sent'' check (status in (''sent'',''accepted'',''declined'',''agreed'',''withdrawn'')),
  consent_by text not null check (char_length(consent_by) <= 120),
  consent_relationship text check (char_length(consent_relationship) <= 40),
  consent_method text not null check (consent_method in (''signed_form'',''in_person'',''phone'')),
  consent_on date not null,
  consent_recorded_by uuid references users(id) on delete set null,
  share_agreed_by text check (char_length(share_agreed_by) <= 120),
  share_agreed_method text check (share_agreed_method in (''signed_form'',''in_person'',''phone'')),
  share_agreed_at timestamptz,
  shared jsonb,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  check (shared is null or (share_agreed_at is not null and share_agreed_by is not null and status = ''agreed'')),
  check (status <> ''agreed'' or shared is not null)
);
create unique index if not exists support_nominations_once on support_nominations(offer_id, student_id) where status <> ''withdrawn'';
create index if not exists support_nominations_inst_idx on support_nominations(institution_id);

-- ───── Jobs
create table if not exists job_openings (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  title text not null check (char_length(title) between 3 and 120),
  is_teaching boolean not null default true,
  subjects text[] not null default ''{}'',
  employment_type text not null check (employment_type in (''permanent'',''bom'',''contract'',''intern'',''part_time'',''casual'')),
  about text not null default '''' check (char_length(about) <= 1500),
  requirements text[] not null default ''{}'',
  ask_tsc boolean not null default false,
  pay text check (char_length(pay) <= 120),
  starts_on date,
  deadline date,
  places int not null default 1 check (places between 1 and 500),
  status text not null default ''draft'' check (status in (''draft'',''open'',''closed'')),
  listed boolean not null default true,
  published_at timestamptz,
  taken_down_at timestamptz,
  taken_down_reason text check (char_length(taken_down_reason) <= 300),
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists job_openings_inst_idx on job_openings(institution_id, status);
create index if not exists job_openings_open_idx on job_openings(published_at desc) where status = ''open'';

-- Applicants. Deleted with their papers 12 months after they applied (the form says so).
create table if not exists job_applications (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  job_id uuid not null references job_openings(id) on delete cascade,
  reference text not null,
  name text not null check (char_length(name) between 3 and 120),
  phone text not null,
  email text,
  tsc_no text check (char_length(tsc_no) <= 20),
  meets text[] not null default ''{}'',
  note text check (char_length(note) <= 800),
  stage text not null default ''new'' check (stage in (''new'',''shortlist'',''interview'',''hired'',''declined'')),
  stage_at timestamptz not null default now(),
  notes jsonb not null default ''[]'',
  staff_id uuid references staff(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (job_id, phone),
  unique (institution_id, reference)
);
create index if not exists job_applications_job_idx on job_applications(job_id, stage);
create index if not exists job_applications_age_idx on job_applications(created_at);

-- CVs and certificates. Until the form is sent they belong to a draft (only the hash of its secret is kept).
create table if not exists job_files (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  job_id uuid not null references job_openings(id) on delete cascade,
  application_id uuid references job_applications(id) on delete cascade,
  draft_hash text,
  name text not null check (char_length(name) <= 120),
  mime text not null check (mime in (''application/pdf'',''image/jpeg'',''image/png'',''image/webp'')),
  data text not null check (char_length(data) <= 4100000),
  bytes int not null,
  created_at timestamptz not null default now(),
  check (application_id is not null or draft_hash is not null)
);
create index if not exists job_files_app_idx on job_files(application_id);
create index if not exists job_files_draft_idx on job_files(draft_hash) where application_id is null;

-- ───── "Something is wrong with this post." Read by the platform only: a school must not see who reported it.
create table if not exists opportunity_reports (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references institutions(id) on delete cascade,
  post_kind text not null check (post_kind in (''need'',''offer'',''job'')),
  post_id uuid not null,
  reason text not null check (reason in (''asks_money'',''names_child'',''not_true'',''other'')),
  detail text check (char_length(detail) <= 500),
  created_at timestamptz not null default now(),
  handled_at timestamptz,
  handled_by uuid references users(id) on delete set null
);
create index if not exists opportunity_reports_open_idx on opportunity_reports(created_at desc) where handled_at is null;
alter table opportunity_reports enable row level security;
alter table opportunity_reports force row level security;
drop policy if exists system_context on opportunity_reports;
do $$
begin
  execute format(''create policy system_context on opportunity_reports to %I using (true) with check (true)'', current_user);
end $$;

-- ───── The two ways across schools for nominations
create or replace function eduos_offer_nominations(p_offer uuid)
returns table (id uuid, who_band text, who_gender text, county text, reason text, status text, created_at timestamptz, shared jsonb)
language sql stable security definer set search_path from current as $$
  select n.id, n.who_band, n.who_gender, i.region, n.reason, n.status, n.created_at, case when n.status = ''agreed'' then n.shared end
  from support_nominations n join support_offers o on o.id = n.offer_id join institutions i on i.id = n.institution_id
  where n.offer_id = p_offer and o.institution_id = app_institution_id() and n.status <> ''withdrawn''
  order by n.created_at
$$;

-- Returns ''ok'', ''full'', or ''gone'' (not mine, or already answered).
create or replace function eduos_answer_nomination(p_id uuid, p_yes boolean) returns text
language plpgsql security definer set search_path from current as $$
declare
  o support_offers%rowtype;
  n support_nominations%rowtype;
begin
  -- The offer row is the lock: two people cannot give away the same last place.
  select x.* into o from support_offers x where x.id = (select y.offer_id from support_nominations y where y.id = p_id) and x.institution_id = app_institution_id() for update;
  if not found then return ''gone''; end if;
  select x.* into n from support_nominations x where x.id = p_id and x.status = ''sent'' for update;
  if not found then return ''gone''; end if;
  if p_yes and o.places is not null and (select count(*) from support_nominations x where x.offer_id = o.id and x.status in (''accepted'',''agreed'')) >= o.places then return ''full''; end if;
  update support_nominations set status = case when p_yes then ''accepted'' else ''declined'' end, decided_at = now() where support_nominations.id = n.id;
  insert into audit_log (institution_id, action, entity, entity_id, data)
    values (n.institution_id, case when p_yes then ''nomination.accepted'' else ''nomination.declined'' end, ''support_nomination'', n.id::text, jsonb_build_object(''offerId'', o.id));
  return ''ok'';
end $$;
revoke all on function eduos_offer_nominations(uuid) from public;
revoke all on function eduos_answer_nomination(uuid, boolean) from public;
grant execute on function eduos_offer_nominations(uuid) to app_user;
grant execute on function eduos_answer_nomination(uuid, boolean) to app_user;

select eduos_protect_tenant_tables();';
    insert into schema_migrations(name) values ('0037_support_and_jobs.sql');
  end if;
end $eduos_0037_support_and_jobs$;

-- ═════════════ 0038_school_website.sql ═════════════
do $eduos_0038_school_website$
begin
  if not exists (select 1 from schema_migrations where name = '0038_school_website.sql') then
    execute '-- A school''s own website, and a free public page for schools that have none.
--   school_sites     what the public page says; OFF until a leader turns it on
--   school_files     the school''s logo and the photos on its page (small, already resized)
--   website_reads    when the school''s website was read, and by whom (also the hourly limit)
-- Safe to run more than once. Needs 0036 (institutions.website and the kind-of-school columns).

-- The tenant role may only change the institution columns it was given. These are the new ones.
grant update (website, sections, day_boarding, ownership, learner_mix, division_word) on institutions to app_user;

create table if not exists school_sites (
  institution_id uuid primary key references institutions(id) on delete cascade,
  published boolean not null default false,
  published_at timestamptz,
  about text check (char_length(about) <= 1500),
  mission text check (char_length(mission) <= 600),
  vision text check (char_length(vision) <= 600),
  postal_address text check (char_length(postal_address) <= 160),
  map_url text check (map_url is null or (map_url ~ ''^https://'' and char_length(map_url) <= 500)),
  whatsapp text check (char_length(whatsapp) <= 20),
  other_phones text[] not null default ''{}'' check (cardinality(other_phones) <= 4),
  clubs text[] not null default ''{}'' check (cardinality(clubs) <= 30),
  socials jsonb not null default ''{}'',
  fee_links jsonb not null default ''[]'',
  show_terms boolean not null default true,
  updated_by uuid references users(id) on delete set null,
  updated_at timestamptz not null default now()
);

create table if not exists school_files (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  kind text not null check (kind in (''logo'',''photo'')),
  mime text not null check (mime in (''image/png'',''image/jpeg'',''image/webp'')),
  data text not null check (char_length(data) <= 1700000),
  caption text check (char_length(caption) <= 120),
  -- Photos go on a public page: somebody confirmed that everyone shown has agreed.
  permission_at timestamptz,
  uploaded_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  check (kind <> ''photo'' or permission_at is not null)
);
create index if not exists school_files_inst_idx on school_files(institution_id, kind, created_at);

create table if not exists website_reads (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  url text not null check (char_length(url) <= 300),
  outcome text not null default ''started'' check (char_length(outcome) <= 40),
  found int not null default 0,
  read_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists website_reads_inst_idx on website_reads(institution_id, created_at desc);

-- News and events are for the school only, until a leader marks one for the public.
alter table announcements add column if not exists public_at timestamptz;
alter table calendar_events add column if not exists public_at timestamptz;

select eduos_protect_tenant_tables();';
    insert into schema_migrations(name) values ('0038_school_website.sql');
  end if;
end $eduos_0038_school_website$;

-- ═════════════ Sample profiles for the demo schools only. Real schools and anything already written are left alone. ═════════════
insert into staff_profiles (user_id, headline, about, experience, qualifications, achievements, skills, visible_to_schools)
select u.id, d.line, d.about, d.jobs::jsonb, d.quals::jsonb, d.wins::jsonb, d.skills, true
from (values
  ('head@elimubora.test', 'Small school, big ideas', 'Opening Grade 9 next year. Always keen to learn from other heads.

I enjoy helping new teachers settle in, and I am happy to share how we plan a new grade.', '[{"role":"Headteacher","place":"Elimu Bora Academy","from":2019,"to":null},{"role":"Deputy headteacher","place":"Elimu Bora Academy","from":2014,"to":2019}]', '[{"title":"Master of Education, Leadership","place":"Kenyatta University","year":2017},{"title":"Bachelor of Education","place":"Moi University","year":2008}]', '[{"title":"Opened our Junior School wing","year":2023}]', array['School planning', 'Mentoring', 'Junior School']::text[]),
  ('principal@hekima.test', 'Every child reads by Grade 3', 'I lead a primary school where reading comes first. Ask me about our morning reading hour and our parent reading club.', '[{"role":"Headteacher","place":"Hekima Primary School","from":2018,"to":null},{"role":"Senior teacher","place":"Hekima Primary School","from":2011,"to":2018}]', '[{"title":"Bachelor of Education, Primary","place":"Maasai Mara University","year":2012}]', '[{"title":"Reading club grew to 60 families","year":2025}]', array['Early reading', 'Parent groups', 'CBE']::text[]),
  ('principal@imara.test', 'Helping learners choose the right pathway', 'We moved to the three senior school pathways early. I can share our subject choice forms and how we talk to parents about them.', '[{"role":"Principal","place":"Imara Senior School","from":2017,"to":null},{"role":"Head of Sciences","place":"Imara Senior School","from":2009,"to":2017}]', '[{"title":"Master of Education","place":"University of Nairobi","year":2014},{"title":"Bachelor of Education, Science","place":"Egerton University","year":2005}]', '[{"title":"Hosted the county science fair","year":2025}]', array['Pathways', 'Science fairs', 'Career days']::text[]),
  ('principal@kisima.test', 'Steady work, every day', 'I have led our last KCSE classes and our move to CBE side by side. Happy to compare notes on staffing both.', '[{"role":"Principal","place":"Kisima Secondary School","from":2016,"to":null}]', '[{"title":"Bachelor of Education, Arts","place":"Kenyatta University","year":2003}]', '[{"title":"Inter-house athletics trophy","year":2024}]', array['8-4-4', 'Moving to CBE', 'Athletics']::text[]),
  ('principal@mlima.test', 'Skills that earn a living', 'Our trainees spend a term in real workshops. Ask me how we find employers and keep them.', '[{"role":"Principal","place":"Mlima Technical and Vocational College","from":2018,"to":null}]', '[{"title":"Master of Technology Education","place":"University of Eldoret","year":2015}]', '[{"title":"40 local workshops now take our trainees","year":2025}]', array['Industry placement', 'CBET', 'Apprenticeships']::text[]),
  ('principal@kilele.test', 'Open doors to research', 'We run open days for Grade 12 learners. I am glad to send lecturers to speak at schools.', '[{"role":"Vice-Chancellor","place":"Kilele University","from":2020,"to":null}]', '[{"title":"PhD, Education","place":"University of Nairobi","year":2009}]', '[{"title":"First open day for Senior School","year":2025}]', array['Research', 'Open days', 'Scholarships']::text[]),
  ('teacher@hekima.test', 'Learning through play and song', 'I teach younger grades and make most of my own charts and counting games. I share them freely.', '[{"role":"Class teacher","place":"Hekima Primary School","from":2016,"to":null}]', '[{"title":"Primary Teacher Certificate","place":"Thogoto Teachers College","year":2013}]', '[{"title":"Best classroom display","year":2025}]', array['Counting games', 'Music', 'Phonics']::text[]),
  ('agnes.simiyu@hekima.test', 'Science you can touch', 'We grow vegetables and measure them in class. Ask me for the kitchen garden lesson plans.', '[{"role":"Teacher","place":"Hekima Primary School","from":2015,"to":null}]', '[{"title":"Diploma in Primary Education","place":"Kibabii Diploma College","year":2012}]', '[{"title":"School garden feeds 80 learners","year":2025}]', array['Kitchen garden', 'Young scientists', 'Agriculture']::text[]),
  ('teacher@imara.test', 'Maths for everyone, not just the few', 'I run a Saturday maths clinic for learners who are behind. Happy to swap past papers and marking guides.', '[{"role":"Teacher","place":"Imara Senior School","from":2015,"to":null},{"role":"Teacher","place":"Machakos Boys","from":2011,"to":2015}]', '[{"title":"Bachelor of Education, Mathematics","place":"Moi University","year":2010}]', '[{"title":"Maths clinic: 35 learners moved up","year":2025}]', array['Maths clinic', 'Setting papers', 'Chess club']::text[]),
  ('sarah.kosgei@imara.test', 'Curious minds ask better questions', 'I coach our science fair team. I can share low-cost practicals that work without a full lab.', '[{"role":"Teacher","place":"Imara Senior School","from":2014,"to":null}]', '[{"title":"Bachelor of Science, Education","place":"Egerton University","year":2011}]', '[{"title":"County science fair, second place","year":2025}]', array['Low-cost practicals', 'Science fair', 'First aid']::text[]),
  ('teacher@kisima.test', 'Good writing starts with good reading', 'I run the debate club and the school magazine. Looking for schools to debate with next term.', '[{"role":"Teacher","place":"Kisima Secondary School","from":2013,"to":null}]', '[{"title":"Bachelor of Education, Arts","place":"Maseno University","year":2011}]', '[{"title":"Regional debate finalists","year":2025}]', array['Debate', 'School magazine', 'Set books']::text[]),
  ('gerald.kirimi@kisima.test', 'Break it down, then build it up', 'I make short practice sheets for hard topics. Tell me the topic and I will send what I have.', '[{"role":"Teacher","place":"Kisima Secondary School","from":2012,"to":null}]', '[{"title":"Bachelor of Education, Science","place":"Chuka University","year":2010}]', '[{"title":"Robotics club started","year":2024}]', array['Practice sheets', 'Robotics club', 'Football']::text[]),
  ('teacher@mlima.test', 'From the classroom to the workshop', 'I train young people for their first job. I welcome school visits to our workshops.', '[{"role":"Trainer","place":"Mlima Technical and Vocational College","from":2017,"to":null}]', '[{"title":"Higher Diploma","place":"Technical University of Kenya","year":2014}]', '[{"title":"All 2024 trainees placed","year":2024}]', array['Workshop safety', 'Career talks', 'Networking labs']::text[]),
  ('samuel.njenga@mlima.test', 'Safe hands, steady work', 'I teach electrical work and help nearby schools check their solar systems.', '[{"role":"Trainer","place":"Mlima Technical and Vocational College","from":2014,"to":null}]', '[{"title":"Diploma in Electrical Engineering","place":"Kenya Polytechnic","year":2008}]', '[{"title":"Solar lights for three schools","year":2025}]', array['Solar', 'Electrical safety']::text[]),
  ('teacher@kilele.test', 'Code is a way of thinking', 'I teach programming and run a free holiday coding camp for high school learners.', '[{"role":"Lecturer","place":"Kilele University","from":2018,"to":null}]', '[{"title":"Master of Science, Computing","place":"JKUAT","year":2016}]', '[{"title":"Holiday coding camp: 120 learners","year":2025}]', array['Coding camp', 'Python', 'Robotics']::text[]),
  ('agnes.wambua@kilele.test', 'Numbers tell stories', 'I research how learners meet statistics for the first time, and I like working with high school teachers.', '[{"role":"Lecturer","place":"Kilele University","from":2015,"to":null}]', '[{"title":"PhD, Mathematics","place":"University of Nairobi","year":2014}]', '[{"title":"Maths talk series for schools","year":2025}]', array['Statistics', 'Maths talks', 'Research']::text[])
) as d(email, line, about, jobs, quals, wins, skills)
join users u on lower(u.email) = d.email
where exists (select 1 from school_people s join institutions i on i.id = s.institution_id where s.user_id = u.id and i.is_demo)
on conflict (user_id) do update set headline = excluded.headline, about = excluded.about, experience = excluded.experience, qualifications = excluded.qualifications,
  achievements = excluded.achievements, skills = excluded.skills, visible_to_schools = true, updated_at = now()
where staff_profiles.qualifications = '[]'::jsonb and staff_profiles.experience = '[]'::jsonb;

select name as "done" from schema_migrations where name >= '0031' order by name;
