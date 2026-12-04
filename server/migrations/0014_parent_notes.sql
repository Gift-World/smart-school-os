-- "Tell the school": notes from a parent/guardian about one child (absent today, coming late,
-- early pick-up, or a message for the class teacher), with the teacher's reply.
create table parent_notes (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  student_id uuid not null references students(id) on delete cascade,
  guardian_id uuid references guardians(id) on delete set null,
  author_user_id uuid references users(id) on delete set null,
  kind text not null check (kind in ('absence','late','early_pickup','message')),
  for_date date,
  body text not null check (char_length(body) between 2 and 1000),
  status text not null default 'new' check (status in ('new','seen','replied')),
  reply text check (reply is null or char_length(reply) <= 1000),
  replied_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  seen_at timestamptz,
  replied_at timestamptz
);
create index parent_notes_student_idx on parent_notes(institution_id, student_id, created_at desc);
create index parent_notes_date_idx on parent_notes(institution_id, for_date);

select eduos_protect_tenant_tables();
