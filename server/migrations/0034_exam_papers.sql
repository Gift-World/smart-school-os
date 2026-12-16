-- Exam paper maker. Teachers set papers here; only the teacher a paper is given to can open it until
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
  status text not null default 'draft' check (status in ('draft', 'submitted', 'changes_requested', 'approved')),
  content jsonb not null default '{}' check (octet_length(content::text) <= 600000),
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
  action text not null check (action in ('create', 'open', 'edit', 'print', 'print_answers', 'submit', 'withdraw', 'approve', 'changes', 'reassign')),
  detail text check (detail is null or char_length(detail) <= 500),
  at timestamptz not null default clock_timestamp()
);
create index if not exists exam_paper_opens_paper_idx on exam_paper_opens(paper_id, at desc);

select eduos_protect_tenant_tables();

-- The record of who opened a paper can be added to and read, never changed.
revoke update, delete on exam_paper_opens from app_user;
