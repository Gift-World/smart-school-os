-- Timetable (bell schedule, weekly slots, lesson loads), lesson cover, staff leave and
-- attendance corrections. Every table is a tenant table protected by eduos_protect_tenant_tables().

-- ───── Bell schedule: the periods of a school day (lessons, breaks, lunch).
create table bell_periods (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  name text not null,
  starts_at time not null,
  ends_at time not null,
  kind text not null default 'lesson' check (kind in ('lesson','break','lunch','assembly','games')),
  sort_order int not null default 0,
  check (ends_at > starts_at)
);
create index bell_periods_inst_idx on bell_periods(institution_id, sort_order);

-- ───── Weekly lessons per learning area per stage (overrides the built-in CBE defaults).
create table lesson_loads (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  stage text not null,
  subject_id uuid not null references subjects(id) on delete cascade,
  lessons_per_week int not null check (lessons_per_week between 0 and 15),
  unique (institution_id, stage, subject_id)
);

-- ───── Timetable slots: class × weekday × period → learning area + teacher (+ room).
create table timetable_slots (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  class_id uuid not null references classes(id) on delete cascade,
  weekday smallint not null check (weekday between 1 and 5),
  period_id uuid not null references bell_periods(id) on delete cascade,
  subject_id uuid not null references subjects(id) on delete cascade,
  teacher_id uuid references staff(id) on delete set null,
  room text,
  created_at timestamptz not null default now(),
  unique (class_id, weekday, period_id)
);
-- A teacher can only be in one place at a time.
create unique index timetable_slots_teacher_uq on timetable_slots(teacher_id, weekday, period_id) where teacher_id is not null;
create index timetable_slots_inst_idx on timetable_slots(institution_id, weekday);

-- ───── Lesson cover: who teaches a slot on a given date when its teacher is away.
create table lesson_covers (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  slot_id uuid not null references timetable_slots(id) on delete cascade,
  date date not null,
  cover_teacher_id uuid not null references staff(id) on delete cascade,
  reason text,
  note text,
  assigned_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (slot_id, date)
);
create index lesson_covers_inst_date_idx on lesson_covers(institution_id, date);

-- ───── Staff leave.
create table leave_entitlements (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  kind text not null check (kind in ('annual','sick','maternity','paternity','compassionate','study','other')),
  days_per_year int check (days_per_year between 0 and 365),
  unique (institution_id, kind)
);

create table leave_requests (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  staff_id uuid not null references staff(id) on delete cascade,
  kind text not null check (kind in ('annual','sick','maternity','paternity','compassionate','study','other')),
  starts_on date not null,
  ends_on date not null,
  working_days int not null check (working_days >= 0),
  reason text,
  status text not null default 'pending' check (status in ('pending','approved','declined','cancelled')),
  requested_by uuid references users(id) on delete set null,
  decided_by uuid references users(id) on delete set null,
  decided_at timestamptz,
  decision_note text,
  created_at timestamptz not null default now(),
  check (ends_on >= starts_on)
);
create index leave_requests_inst_dates_idx on leave_requests(institution_id, starts_on, ends_on);
create index leave_requests_staff_idx on leave_requests(staff_id);

-- ───── Attendance corrections: requested changes to a learner's register mark.
create table attendance_corrections (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  student_id uuid not null references students(id) on delete cascade,
  class_id uuid references classes(id) on delete set null,
  date date not null,
  session text not null default 'morning' check (session in ('morning','afternoon','boarding')),
  from_status text check (from_status in ('present','absent','late','excused')),
  to_status text not null check (to_status in ('present','absent','late','excused')),
  reason text not null,
  status text not null default 'pending' check (status in ('pending','approved','declined')),
  requested_by uuid references users(id) on delete set null,
  decided_by uuid references users(id) on delete set null,
  decided_at timestamptz,
  decision_note text,
  created_at timestamptz not null default now()
);
create index attendance_corrections_inst_idx on attendance_corrections(institution_id, status, created_at desc);
create unique index attendance_corrections_pending_uq on attendance_corrections(student_id, date, session) where status = 'pending';

select eduos_protect_tenant_tables();
