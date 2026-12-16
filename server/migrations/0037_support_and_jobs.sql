-- Support & jobs: needs a school asks for help with, scholarships, job openings and applicants.
-- Owlbrain never holds money here: a pledge is a promise, and "received" is the school saying it came.
-- Safe to run twice.

-- ───── A need. A learner's need can never be open without a guardian's recorded agreement.
create table if not exists support_needs (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  scope text not null check (scope in ('learner','school')),
  kind text not null check (kind in ('fees','uniform','shoes','books','meals','sanitary_towels','transport','boarding','desks','water','building','equipment','other')),
  student_id uuid references students(id) on delete set null,
  -- The only words about the learner that leave the school: a wide grade band, and girl/boy when the group is big enough.
  who_band text check (char_length(who_band) <= 60),
  who_gender text check (who_gender in ('female','male')),
  title text not null check (char_length(title) between 3 and 120),
  story text not null default '' check (char_length(story) <= 800),
  unit text not null default 'KES' check (char_length(unit) between 1 and 40),
  needed numeric(12,2) not null check (needed > 0 and needed <= 100000000),
  deadline date,
  status text not null default 'draft' check (status in ('draft','open','closed')),
  listed boolean not null default true,
  consent_by text check (char_length(consent_by) <= 120),
  consent_relationship text check (char_length(consent_relationship) <= 40),
  consent_method text check (consent_method in ('signed_form','in_person','phone')),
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
    scope = 'school' or status <> 'open'
    or (consent_recorded_at is not null and consent_by is not null and consent_method is not null and consent_on is not null and who_band is not null)),
  constraint support_needs_school_has_no_learner check (scope = 'learner' or student_id is null)
);
create index if not exists support_needs_inst_idx on support_needs(institution_id, status);
create index if not exists support_needs_open_idx on support_needs(published_at desc) where status = 'open';

-- ───── "I will help." The sponsor's contacts are for the school only.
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
  status text not null default 'new' check (status in ('new','contacted','cancelled')),
  created_at timestamptz not null default now(),
  check (phone is not null or email is not null),
  unique (institution_id, reference)
);
create index if not exists support_pledges_need_idx on support_pledges(need_id);

-- ───── What really arrived, in one or more parts. For fees it points at the ordinary payment on the
-- learner's fee account, so money is only ever written down in one place; a payment counts once.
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

-- ───── Scholarships and bursaries. A sponsor without an account sends one to a school ('proposed');
-- that school checks it and runs it, so learners' details never go to strangers.
create table if not exists support_offers (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  title text not null check (char_length(title) between 3 and 120),
  sponsor_name text not null check (char_length(sponsor_name) between 2 and 120),
  sponsor_kind text not null default 'school' check (sponsor_kind in ('person','company','church','ngo','alumni','school')),
  who_can_get text not null check (char_length(who_can_get) between 3 and 500),
  value text not null check (char_length(value) between 2 and 160),
  places int check (places between 1 and 5000),
  requirements text[] not null default '{}',
  deadline date,
  status text not null default 'draft' check (status in ('proposed','draft','open','closed')),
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
create index if not exists support_offers_open_idx on support_offers(published_at desc) where status = 'open';

-- ───── A learner put forward for a scholarship. The row belongs to the learner's own school. The school
-- that runs the scholarship reads it only through eduos_offer_nominations(), which leaves out every name
-- until it has said yes AND the guardian has agreed to share the name.
create table if not exists support_nominations (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  offer_id uuid not null references support_offers(id) on delete cascade,
  student_id uuid not null references students(id) on delete cascade,
  who_band text not null check (char_length(who_band) <= 60),
  who_gender text check (who_gender in ('female','male')),
  reason text not null check (char_length(reason) between 3 and 600),
  status text not null default 'sent' check (status in ('sent','accepted','declined','agreed','withdrawn')),
  consent_by text not null check (char_length(consent_by) <= 120),
  consent_relationship text check (char_length(consent_relationship) <= 40),
  consent_method text not null check (consent_method in ('signed_form','in_person','phone')),
  consent_on date not null,
  consent_recorded_by uuid references users(id) on delete set null,
  share_agreed_by text check (char_length(share_agreed_by) <= 120),
  share_agreed_method text check (share_agreed_method in ('signed_form','in_person','phone')),
  share_agreed_at timestamptz,
  shared jsonb,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  check (shared is null or (share_agreed_at is not null and share_agreed_by is not null and status = 'agreed')),
  check (status <> 'agreed' or shared is not null)
);
create unique index if not exists support_nominations_once on support_nominations(offer_id, student_id) where status <> 'withdrawn';
create index if not exists support_nominations_inst_idx on support_nominations(institution_id);

-- ───── Jobs
create table if not exists job_openings (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  title text not null check (char_length(title) between 3 and 120),
  is_teaching boolean not null default true,
  subjects text[] not null default '{}',
  employment_type text not null check (employment_type in ('permanent','bom','contract','intern','part_time','casual')),
  about text not null default '' check (char_length(about) <= 1500),
  requirements text[] not null default '{}',
  ask_tsc boolean not null default false,
  pay text check (char_length(pay) <= 120),
  starts_on date,
  deadline date,
  places int not null default 1 check (places between 1 and 500),
  status text not null default 'draft' check (status in ('draft','open','closed')),
  listed boolean not null default true,
  published_at timestamptz,
  taken_down_at timestamptz,
  taken_down_reason text check (char_length(taken_down_reason) <= 300),
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists job_openings_inst_idx on job_openings(institution_id, status);
create index if not exists job_openings_open_idx on job_openings(published_at desc) where status = 'open';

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
  meets text[] not null default '{}',
  note text check (char_length(note) <= 800),
  stage text not null default 'new' check (stage in ('new','shortlist','interview','hired','declined')),
  stage_at timestamptz not null default now(),
  notes jsonb not null default '[]',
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
  mime text not null check (mime in ('application/pdf','image/jpeg','image/png','image/webp')),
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
  post_kind text not null check (post_kind in ('need','offer','job')),
  post_id uuid not null,
  reason text not null check (reason in ('asks_money','names_child','not_true','other')),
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
  execute format('create policy system_context on opportunity_reports to %I using (true) with check (true)', current_user);
end $$;

-- ───── The two ways across schools for nominations
create or replace function eduos_offer_nominations(p_offer uuid)
returns table (id uuid, who_band text, who_gender text, county text, reason text, status text, created_at timestamptz, shared jsonb)
language sql stable security definer set search_path from current as $$
  select n.id, n.who_band, n.who_gender, i.region, n.reason, n.status, n.created_at, case when n.status = 'agreed' then n.shared end
  from support_nominations n join support_offers o on o.id = n.offer_id join institutions i on i.id = n.institution_id
  where n.offer_id = p_offer and o.institution_id = app_institution_id() and n.status <> 'withdrawn'
  order by n.created_at
$$;

-- Returns 'ok', 'full', or 'gone' (not mine, or already answered).
create or replace function eduos_answer_nomination(p_id uuid, p_yes boolean) returns text
language plpgsql security definer set search_path from current as $$
declare
  o support_offers%rowtype;
  n support_nominations%rowtype;
begin
  -- The offer row is the lock: two people cannot give away the same last place.
  select x.* into o from support_offers x where x.id = (select y.offer_id from support_nominations y where y.id = p_id) and x.institution_id = app_institution_id() for update;
  if not found then return 'gone'; end if;
  select x.* into n from support_nominations x where x.id = p_id and x.status = 'sent' for update;
  if not found then return 'gone'; end if;
  if p_yes and o.places is not null and (select count(*) from support_nominations x where x.offer_id = o.id and x.status in ('accepted','agreed')) >= o.places then return 'full'; end if;
  update support_nominations set status = case when p_yes then 'accepted' else 'declined' end, decided_at = now() where support_nominations.id = n.id;
  insert into audit_log (institution_id, action, entity, entity_id, data)
    values (n.institution_id, case when p_yes then 'nomination.accepted' else 'nomination.declined' end, 'support_nomination', n.id::text, jsonb_build_object('offerId', o.id));
  return 'ok';
end $$;
revoke all on function eduos_offer_nominations(uuid) from public;
revoke all on function eduos_answer_nomination(uuid, boolean) from public;
grant execute on function eduos_offer_nominations(uuid) to app_user;
grant execute on function eduos_answer_nomination(uuid, boolean) to app_user;

select eduos_protect_tenant_tables();
