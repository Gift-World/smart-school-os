-- Account security (password reset, two-step sign-in, sessions) and admissions.

-- ───────────── Account security (global, keyed by user) ─────────────
-- These tables hold secrets. Only the system context (the migrator role, used by the API for
-- authentication) may touch them: app_user gets no grant at all, and RLS is forced with a
-- single system_context policy so nothing else can read them even if a grant slips in later.

alter table users add column if not exists password_changed_at timestamptz;
alter table sessions add column if not exists last_seen_at timestamptz;

-- Single-use password reset links (the token itself is never stored, only its SHA-256).
create table password_resets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  used_at timestamptz,
  requested_ip text,
  created_at timestamptz not null default now()
);
create index password_resets_user_idx on password_resets(user_id, created_at desc);

-- TOTP (RFC 6238). enabled_at is null while the user is still confirming the first code.
create table user_two_factor (
  user_id uuid primary key references users(id) on delete cascade,
  secret text not null,
  enabled_at timestamptz,
  last_used_step bigint,
  created_at timestamptz not null default now()
);

-- One-time backup codes, hashed.
create table user_backup_codes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  code_hash text not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index user_backup_codes_user_idx on user_backup_codes(user_id);

-- Password accepted, second step pending: a short-lived challenge instead of a session.
create table login_challenges (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  user_id uuid not null references users(id) on delete cascade,
  attempts int not null default 0,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index login_challenges_user_idx on login_challenges(user_id);

do $$
declare t text;
begin
  foreach t in array array['password_resets', 'user_two_factor', 'user_backup_codes', 'login_challenges'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy system_context on %I to %I using (true) with check (true)', t, current_user);
    execute format('revoke all on %I from app_user', t);
    execute format('revoke all on %I from public', t);
  end loop;
end $$;

-- ───────────── Admissions (tenant tables) ─────────────
create table admission_settings (
  institution_id uuid primary key references institutions(id) on delete cascade,
  is_open boolean not null default false,
  intake_year int not null,
  level_ids uuid[] not null default '{}',
  programmes text[] not null default '{}',
  required_documents text[] not null default '{}',
  fee_note text,
  closes_on date,
  intro text,
  updated_by uuid references users(id) on delete set null,
  updated_at timestamptz not null default now()
);

create table admission_counters (
  institution_id uuid not null references institutions(id) on delete cascade,
  year int not null,
  last int not null default 0,
  primary key (institution_id, year)
);

create table admission_applications (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  reference text not null,
  intake_year int not null,
  level_id uuid references levels(id) on delete set null,
  level_name text not null,
  programme text,
  first_name text not null,
  last_name text not null,
  other_names text,
  gender text check (gender in ('female','male')),
  date_of_birth date,
  previous_school text,
  previous_level text,
  guardian_name text not null,
  guardian_phone text not null,
  guardian_email text,
  guardian_relationship text not null default 'guardian',
  documents jsonb not null default '[]',
  consents jsonb not null default '{}',
  applicant_note text,
  source text not null default 'online' check (source in ('online','walk_in')),
  status text not null default 'submitted' check (status in
    ('submitted','reviewing','interview_scheduled','offered','accepted','enrolled','waitlisted','rejected','withdrawn')),
  status_changed_at timestamptz not null default now(),
  decided_at timestamptz,
  interview_at timestamptz,
  interview_location text,
  interview_panel text,
  offer_text text,
  offered_at timestamptz,
  student_id uuid references students(id) on delete set null,
  enrolled_at timestamptz,
  created_at timestamptz not null default now(),
  unique (institution_id, reference)
);
create index admission_applications_inst_idx on admission_applications(institution_id, status, created_at desc);

create table admission_events (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  application_id uuid not null references admission_applications(id) on delete cascade,
  kind text not null check (kind in ('note','status','interview','offer','message','enrolled')),
  body text not null,
  from_status text,
  to_status text,
  author_user_id uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index admission_events_app_idx on admission_events(application_id, created_at);

select eduos_protect_tenant_tables();
