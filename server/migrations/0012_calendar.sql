-- School calendar: events added by leaders (term dates, holidays, exams, meetings, sports,
-- parents' day, trips). Personal calendars merge these with timetable lessons, cover duties,
-- approved leave, assessments and fee due dates at read time (nothing else is copied here).

create table calendar_events (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  title text not null check (char_length(title) between 2 and 160),
  description text check (description is null or char_length(description) <= 2000),
  kind text not null default 'other' check (kind in ('term','holiday','exam','meeting','sports','parents_day','trip','other')),
  -- School-local dates and times (the institution's timezone).
  starts_on date not null,
  ends_on date not null,
  all_day boolean not null default true,
  starts_at time,
  ends_at time,
  location text check (location is null or char_length(location) <= 160),
  -- Who the event is meant for. 'classes' targets only class_ids (their learners, parents and staff).
  audience text not null default 'everyone' check (audience in ('everyone','staff','parents','learners','classes')),
  class_ids uuid[] not null default '{}',
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_on >= starts_on),
  check (all_day or starts_at is not null),
  check (audience <> 'classes' or cardinality(class_ids) > 0)
);
create index calendar_events_inst_dates_idx on calendar_events(institution_id, starts_on, ends_on);

select eduos_protect_tenant_tables();
