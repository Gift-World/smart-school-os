-- Homework & assignments (set by teachers per class + learning area, submitted online or on
-- paper, marked and returned) and exam timetables (sessions, papers, invigilators).
-- Dates and times are school-local (the institution's timezone), like the calendar.

-- ───── Homework, assignments, projects, reading, practical tasks and CATs.
create table homework (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  class_id uuid not null references classes(id) on delete cascade,
  subject_id uuid not null references subjects(id) on delete cascade,
  teacher_id uuid references staff(id) on delete set null,
  kind text not null default 'homework' check (kind in ('homework','assignment','project','reading','practical','cat')),
  title text not null check (char_length(title) between 2 and 160),
  instructions text check (instructions is null or char_length(instructions) <= 5000),
  set_on date not null,
  due_on date not null,
  due_time time not null default '08:00',
  -- How work is graded: not graded, a score out of max_score, or a rubric level (EE/ME/AE/BE…).
  grading text not null default 'none' check (grading in ('none','score','level')),
  max_score numeric(7,2) check (max_score is null or max_score > 0),
  -- online: text and/or a link; paper: handed in physically, the teacher ticks it off.
  submission_type text not null default 'online' check (submission_type in ('online','paper')),
  resources jsonb not null default '[]',
  status text not null default 'open' check (status in ('open','closed')),
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (due_on >= set_on),
  check (grading <> 'score' or max_score is not null)
);
create index homework_class_due_idx on homework(institution_id, class_id, due_on);
create index homework_teacher_idx on homework(institution_id, teacher_id, due_on);

create table homework_submissions (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  homework_id uuid not null references homework(id) on delete cascade,
  student_id uuid not null references students(id) on delete cascade,
  body text check (body is null or char_length(body) <= 10000),
  link text check (link is null or char_length(link) <= 500),
  on_paper boolean not null default false,
  submitted_at timestamptz,
  submitted_by uuid references users(id) on delete set null,
  is_late boolean not null default false,
  score numeric(7,2),
  level_code text,
  feedback text check (feedback is null or char_length(feedback) <= 2000),
  marked_at timestamptz,
  marked_by uuid references users(id) on delete set null,
  returned_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (homework_id, student_id)
);
create index homework_submissions_student_idx on homework_submissions(institution_id, student_id);

-- ───── Exam timetables.
create table exam_sessions (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  period_id uuid references academic_periods(id) on delete set null,
  name text not null check (char_length(name) between 2 and 120),
  starts_on date not null,
  ends_on date not null,
  notes text check (notes is null or char_length(notes) <= 2000),
  status text not null default 'draft' check (status in ('draft','published')),
  published_at timestamptz,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  check (ends_on >= starts_on)
);
create index exam_sessions_inst_idx on exam_sessions(institution_id, starts_on);

create table exam_papers (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  session_id uuid not null references exam_sessions(id) on delete cascade,
  class_id uuid not null references classes(id) on delete cascade,
  subject_id uuid not null references subjects(id) on delete cascade,
  label text check (label is null or char_length(label) <= 60),
  date date not null,
  starts_at time not null,
  ends_at time not null,
  room text check (room is null or char_length(room) <= 80),
  notes text check (notes is null or char_length(notes) <= 500),
  created_at timestamptz not null default now(),
  check (ends_at > starts_at)
);
create index exam_papers_session_idx on exam_papers(session_id, date, starts_at);
create index exam_papers_date_idx on exam_papers(institution_id, date);

create table exam_invigilators (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  paper_id uuid not null references exam_papers(id) on delete cascade,
  staff_id uuid not null references staff(id) on delete cascade,
  unique (paper_id, staff_id)
);
create index exam_invigilators_staff_idx on exam_invigilators(institution_id, staff_id);

select eduos_protect_tenant_tables();
