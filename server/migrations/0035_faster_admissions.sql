-- Faster admissions: places and waiting list, offer reply dates, documents by photo, deposits that
-- hold a place, moving a learner between two Owlbrain schools, and "we are returning" rounds.
-- Safe to run twice.

-- ───── Offers with a reply-by date, and the optional deposit
alter table admission_applications add column if not exists offer_reply_by date;
alter table admission_applications add column if not exists transfer_pack_id uuid;
create unique index if not exists admission_applications_pack_uq on admission_applications(transfer_pack_id) where transfer_pack_id is not null;
alter table admission_applications drop constraint if exists admission_applications_source_check;
alter table admission_applications add constraint admission_applications_source_check check (source in ('online','walk_in','transfer'));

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
  kind text not null check (kind in ('birth_certificate','report_card','passport_photo','other')),
  image text not null check (char_length(image) <= 1700000),
  bytes int not null,
  consented_at timestamptz not null default now(),
  uploaded_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  check (application_id is not null or draft_hash is not null)
);
create index if not exists admission_documents_app_idx on admission_documents(application_id);
create index if not exists admission_documents_draft_idx on admission_documents(institution_id, draft_hash) where application_id is null;

-- ───── Deposits. The money itself is a normal payments row without a learner ('unmatched');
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
  answer text not null check (answer in ('yes','no','unsure')),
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
  status text not null default 'awaiting_consent' check (status in ('awaiting_consent','consented','ready','received','refused','cancelled')),
  include_health boolean not null default false,
  consent_method text check (consent_method in ('portal','signed_form','in_person','phone')),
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
create unique index if not exists transfer_packs_one_open on transfer_packs(student_id) where status in ('awaiting_consent','consented','ready');

alter table transfer_packs enable row level security;
alter table transfer_packs force row level security;
drop policy if exists pack_owner_read on transfer_packs;
drop policy if exists pack_owner_add on transfer_packs;
drop policy if exists pack_owner_change on transfer_packs;
drop policy if exists pack_received_read on transfer_packs;
drop policy if exists system_context on transfer_packs;
create policy pack_owner_read on transfer_packs for select to app_user using (from_institution_id = app_institution_id());
create policy pack_owner_add on transfer_packs for insert to app_user
  with check (from_institution_id = app_institution_id() and status = 'awaiting_consent' and to_institution_id is null and snapshot is null
              and exists (select 1 from students s where s.id = student_id and s.institution_id = app_institution_id()));
-- Once another school has received it, nobody can change it.
create policy pack_owner_change on transfer_packs for update to app_user
  using (from_institution_id = app_institution_id() and status <> 'received')
  with check (from_institution_id = app_institution_id() and status <> 'received' and to_institution_id is null);
create policy pack_received_read on transfer_packs for select to app_user using (to_institution_id = app_institution_id() and status = 'received');
grant select, insert, update on transfer_packs to app_user;
do $$
begin
  execute format('create policy system_context on transfer_packs to %I using (true) with check (true)', current_user);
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
    where t.code_hash = p_code_hash and t.status = 'ready' and t.expires_at > now() and t.from_institution_id <> me for update;
  if not found then return; end if;
  select i.name into my_name from institutions i where i.id = me and i.status = 'active';
  if my_name is null then return; end if;
  update transfer_packs t set status = 'received', to_institution_id = me, received_by_school = my_name, received_at = now() where t.id = k.id;
  insert into audit_log (institution_id, action, entity, entity_id, data)
    values (k.from_institution_id, 'transfer.received', 'student', k.student_id::text, jsonb_build_object('packId', k.id, 'school', my_name));
  return query select k.id, (select i.name from institutions i where i.id = k.from_institution_id), k.snapshot;
end $$;
revoke all on function eduos_claim_transfer(text) from public;
grant execute on function eduos_claim_transfer(text) to app_user;

select eduos_protect_tenant_tables();
