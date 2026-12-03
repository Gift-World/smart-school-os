-- CBE assessments, portfolios and report cards.
-- Rubrics are per institution (levels stored as data so schools can edit descriptors
-- or switch to the Junior School 8-point scale). Results keep the points awarded under
-- the rubric that was active when the assessment was created, so a later rubric change
-- never rewrites history; aggregation rescales to the active rubric.

create table rubrics (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  name text not null,
  scale text not null check (scale in ('cbe4','jss8','custom')),
  -- [{ code, label, points, band, descriptor, minPercent }], points are 1..max
  levels jsonb not null,
  max_points int not null check (max_points between 2 and 10),
  is_active boolean not null default false,
  created_at timestamptz not null default now(),
  unique (institution_id, scale)
);
create unique index rubrics_one_active on rubrics(institution_id) where is_active;

-- Strands (parent_id null) and sub-strands (parent_id = strand) per learning area.
create table strands (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  subject_id uuid not null references subjects(id) on delete cascade,
  parent_id uuid references strands(id) on delete cascade,
  name text not null check (char_length(name) between 2 and 120),
  sort_order int not null default 0,
  created_at timestamptz not null default now()
);
create index strands_subject_idx on strands(institution_id, subject_id);

create table assessments (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  class_id uuid not null references classes(id) on delete cascade,
  subject_id uuid not null references subjects(id) on delete cascade,
  period_id uuid not null references academic_periods(id) on delete cascade,
  rubric_id uuid not null references rubrics(id) on delete restrict,
  strand_id uuid references strands(id) on delete set null,
  sub_strand_id uuid references strands(id) on delete set null,
  kind text not null check (kind in ('formative','summative','project','observation','written_test')),
  title text not null check (char_length(title) between 2 and 160),
  description text,
  assessed_on date not null,
  max_score numeric(6,1) check (max_score is null or max_score > 0),
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index assessments_class_idx on assessments(institution_id, class_id, subject_id, period_id);
create index assessments_period_idx on assessments(institution_id, period_id, assessed_on);

create table assessment_results (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  assessment_id uuid not null references assessments(id) on delete cascade,
  student_id uuid not null references students(id) on delete cascade,
  level_code text not null,
  points int not null check (points between 1 and 10),
  score numeric(6,1),
  comment text check (comment is null or char_length(comment) <= 500),
  recorded_by uuid references users(id) on delete set null,
  recorded_at timestamptz not null default now(),
  unique (assessment_id, student_id)
);
create index assessment_results_student_idx on assessment_results(institution_id, student_id);

create table portfolio_items (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  student_id uuid not null references students(id) on delete cascade,
  subject_id uuid not null references subjects(id) on delete cascade,
  period_id uuid references academic_periods(id) on delete set null,
  title text not null check (char_length(title) between 2 and 160),
  note text check (note is null or char_length(note) <= 1000),
  link_url text check (link_url is null or link_url ~ '^https?://'),
  evidence_date date not null default current_date,
  added_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index portfolio_items_student_idx on portfolio_items(institution_id, student_id, subject_id);

-- Report card remarks per learner per term (absent row = auto-drafted on read).
create table report_remarks (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  student_id uuid not null references students(id) on delete cascade,
  period_id uuid not null references academic_periods(id) on delete cascade,
  class_teacher_remark text check (class_teacher_remark is null or char_length(class_teacher_remark) <= 1200),
  principal_remark text check (principal_remark is null or char_length(principal_remark) <= 1200),
  area_comments jsonb not null default '{}', -- { subjectId: comment }
  class_teacher_by uuid references users(id) on delete set null,
  principal_by uuid references users(id) on delete set null,
  updated_at timestamptz not null default now(),
  unique (student_id, period_id)
);

select eduos_protect_tenant_tables();
