-- Smart School OS — foundation schema
-- Tenant tables carry institution_id and are protected by RLS in 0002_rls.sql.

-- ───────────── Global (non-tenant) tables ─────────────
create table users (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  full_name text not null,
  phone text,
  password_hash text,
  is_platform_admin boolean not null default false,
  created_at timestamptz not null default now(),
  last_login_at timestamptz
);
create unique index users_email_uq on users (lower(email));

create table institution_groups (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now()
);

create table institutions (
  id uuid primary key default gen_random_uuid(),
  group_id uuid references institution_groups(id),
  name text not null,
  slug text not null unique,
  institution_type text not null check (institution_type in
    ('primary','comprehensive','junior','senior','secondary','tvet','college','university')),
  curriculum text not null default 'CBE',
  -- Locale is configuration, not code: defaults come from the country registry
  -- (server/src/core/locale/countries.ts) at registration and can be changed.
  region text,                       -- County / District / State / Region
  country text not null default 'KE' check (country ~ '^[A-Z]{2}$'),
  currency text not null default 'KES' check (currency ~ '^[A-Z]{3}$'),
  locale text not null default 'en-KE',
  motto text,
  phone text,
  email text,
  logo_url text,
  primary_color text not null default '#2563eb',
  timezone text not null default 'Africa/Nairobi',
  status text not null default 'active' check (status in ('pending','active','suspended')),
  kiosk_secret text not null default (replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-','')),
  created_at timestamptz not null default now()
);

create table sessions (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  user_id uuid not null references users(id) on delete cascade,
  institution_id uuid references institutions(id) on delete set null,
  active_role_id uuid,
  ip text,
  user_agent text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index sessions_user_idx on sessions(user_id);

-- Plans & prices are data, never hardcoded.
create table plans (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  description text,
  modules text[] not null default '{}',
  limits jsonb not null default '{}',
  sort_order int not null default 0,
  is_active boolean not null default true
);

create table plan_prices (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references plans(id) on delete cascade,
  billing_model text not null check (billing_model in ('monthly','termly','annual','per_learner_term','quote')),
  currency text not null default 'KES',
  amount numeric(12,2),
  unique (plan_id, billing_model, currency)
);

-- ───────────── Tenant tables ─────────────
create table subscriptions (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  plan_id uuid not null references plans(id),
  status text not null check (status in ('trialing','active','past_due','grace','cancelled')),
  billing_model text not null default 'termly',
  trial_ends_at timestamptz,
  current_period_end timestamptz,
  created_at timestamptz not null default now()
);
create index subscriptions_inst_idx on subscriptions(institution_id);

create table roles (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  key text not null,
  name text not null,
  dashboard text not null check (dashboard in ('principal','teacher','student','parent','staff')),
  permissions text[] not null default '{}',
  is_system boolean not null default false,
  unique (institution_id, key)
);

create table memberships (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  role_id uuid not null references roles(id) on delete cascade,
  status text not null default 'active' check (status in ('active','disabled')),
  created_at timestamptz not null default now(),
  unique (institution_id, user_id, role_id)
);
create index memberships_user_idx on memberships(user_id);

create table invitations (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  email text not null,
  full_name text not null,
  role_id uuid not null references roles(id) on delete cascade,
  staff_id uuid,
  guardian_id uuid,
  student_id uuid,
  token_hash text not null unique,
  invited_by uuid references users(id),
  expires_at timestamptz not null,
  accepted_at timestamptz,
  created_at timestamptz not null default now()
);

create table departments (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  name text not null,
  kind text not null default 'academic' check (kind in ('academic','administrative','faculty','school')),
  unique (institution_id, name)
);

create table staff (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  user_id uuid references users(id) on delete set null,
  staff_no text not null,
  full_name text not null,
  email text,
  phone text,
  tsc_no text,
  job_title text not null default 'Teacher',
  department_id uuid references departments(id) on delete set null,
  employment_type text not null default 'permanent' check (employment_type in ('permanent','contract','bom','intern','volunteer')),
  is_teaching boolean not null default true,
  status text not null default 'active' check (status in ('active','on_leave','exited')),
  created_at timestamptz not null default now(),
  unique (institution_id, staff_no)
);
create index staff_user_idx on staff(user_id);

create table academic_years (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  name text not null,
  starts_on date not null,
  ends_on date not null,
  is_current boolean not null default false,
  unique (institution_id, name),
  check (ends_on > starts_on)
);

create table academic_periods (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  academic_year_id uuid not null references academic_years(id) on delete cascade,
  kind text not null default 'term' check (kind in ('term','semester','trimester')),
  name text not null,
  starts_on date not null,
  ends_on date not null,
  is_current boolean not null default false,
  check (ends_on > starts_on)
);

create table levels (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  name text not null,
  stage text not null check (stage in ('pre_primary','lower_primary','upper_primary','junior','senior','secondary','tertiary')),
  sort_order int not null default 0,
  unique (institution_id, name)
);

create table subjects (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  name text not null,
  code text,
  kind text not null default 'learning_area' check (kind in ('learning_area','subject','unit','course')),
  stages text[] not null default '{}',
  unique (institution_id, name)
);

create table classes (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  level_id uuid not null references levels(id) on delete restrict,
  academic_year_id uuid references academic_years(id) on delete set null,
  name text not null,
  stream text,
  room text,
  capacity int,
  class_teacher_id uuid references staff(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (institution_id, name)
);

create table class_subjects (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  class_id uuid not null references classes(id) on delete cascade,
  subject_id uuid not null references subjects(id) on delete cascade,
  teacher_id uuid references staff(id) on delete set null,
  unique (class_id, subject_id)
);

create table students (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  user_id uuid references users(id) on delete set null,
  admission_no text not null,
  upi text,
  first_name text not null,
  last_name text not null,
  other_names text,
  gender text check (gender in ('female','male')),
  date_of_birth date,
  class_id uuid references classes(id) on delete set null,
  status text not null default 'active' check (status in ('active','transferred','graduated','withdrawn')),
  admitted_on date not null default current_date,
  created_at timestamptz not null default now(),
  unique (institution_id, admission_no)
);
create index students_class_idx on students(class_id);
create index students_user_idx on students(user_id);

create table guardians (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  user_id uuid references users(id) on delete set null,
  full_name text not null,
  phone text not null,
  email text,
  relationship text not null default 'parent',
  created_at timestamptz not null default now()
);
create index guardians_user_idx on guardians(user_id);

create table student_guardians (
  institution_id uuid not null references institutions(id) on delete cascade,
  student_id uuid not null references students(id) on delete cascade,
  guardian_id uuid not null references guardians(id) on delete cascade,
  is_primary boolean not null default false,
  can_pickup boolean not null default true,
  receives_notifications boolean not null default true,
  primary key (student_id, guardian_id)
);

-- Kenya DPA 2019: record purpose-specific guardian consent for learner data processing.
create table consents (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  student_id uuid not null references students(id) on delete cascade,
  guardian_id uuid references guardians(id) on delete set null,
  purpose text not null check (purpose in ('core_records','parent_portal','sms_notifications','photos','location_attendance','ai_assistance')),
  granted boolean not null,
  recorded_by uuid references users(id),
  recorded_at timestamptz not null default now()
);

create table attendance_policies (
  institution_id uuid primary key references institutions(id) on delete cascade,
  school_starts_at time not null default '07:30',
  late_after_minutes int not null default 15 check (late_after_minutes between 0 and 240),
  register_cutoff_minutes int not null default 60 check (register_cutoff_minutes between 0 and 480),
  staff_clock_in_by time not null default '07:30',
  staff_clock_out_after time not null default '16:30',
  methods text[] not null default '{manual,qr}',
  allow_self_clock_in boolean not null default false,
  notify_guardians_on_absence boolean not null default true,
  geofence_enabled boolean not null default false,
  register_mode text not null default 'daily' check (register_mode in ('daily','per_lesson')),
  configured boolean not null default false,
  updated_at timestamptz not null default now()
);

create table attendance_records (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  student_id uuid not null references students(id) on delete cascade,
  class_id uuid references classes(id) on delete set null,
  date date not null,
  session text not null default 'morning' check (session in ('morning','afternoon','boarding')),
  status text not null check (status in ('present','absent','late','excused')),
  method text not null default 'manual' check (method in ('manual','qr','rfid','nfc','biometric','import')),
  note text,
  recorded_by uuid references users(id),
  recorded_at timestamptz not null default now(),
  client_ref text,
  unique (student_id, date, session)
);
create index attendance_records_inst_date_idx on attendance_records(institution_id, date);
create index attendance_records_class_date_idx on attendance_records(class_id, date);
create unique index attendance_records_client_ref_uq on attendance_records(institution_id, client_ref) where client_ref is not null;

create table staff_attendance (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  staff_id uuid not null references staff(id) on delete cascade,
  date date not null,
  clock_in_at timestamptz,
  clock_out_at timestamptz,
  method text not null default 'qr' check (method in ('manual','qr','rfid','nfc','biometric','admin')),
  status text not null default 'on_time' check (status in ('on_time','late','absent','leave')),
  self_reported boolean not null default false,
  early_departure boolean not null default false,
  duplicate_scans int not null default 0,
  device_info text,
  unique (staff_id, date)
);
create index staff_attendance_inst_date_idx on staff_attendance(institution_id, date);

create table announcements (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  title text not null,
  body text not null,
  audience text[] not null default '{all}',
  published_by uuid references users(id),
  published_at timestamptz not null default now()
);

create table insight_states (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  insight_key text not null,
  for_date date not null,
  status text not null check (status in ('open','acknowledged','resolved')),
  note text,
  updated_by uuid references users(id),
  updated_at timestamptz not null default now(),
  unique (institution_id, insight_key, for_date)
);

create table audit_log (
  id bigserial primary key,
  institution_id uuid references institutions(id) on delete set null,
  actor_user_id uuid references users(id) on delete set null,
  action text not null,
  entity text not null,
  entity_id text,
  data jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index audit_log_inst_idx on audit_log(institution_id, created_at desc);
