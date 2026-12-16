-- A school's own website, and a free public page for schools that have none.
--   school_sites     what the public page says; OFF until a leader turns it on
--   school_files     the school's logo and the photos on its page (small, already resized)
--   website_reads    when the school's website was read, and by whom (also the hourly limit)
-- Safe to run more than once. Needs 0036 (institutions.website and the kind-of-school columns).

-- The tenant role may only change the institution columns it was given. These are the new ones.
grant update (website, sections, day_boarding, ownership, learner_mix, division_word) on institutions to app_user;

create table if not exists school_sites (
  institution_id uuid primary key references institutions(id) on delete cascade,
  published boolean not null default false,
  published_at timestamptz,
  about text check (char_length(about) <= 1500),
  mission text check (char_length(mission) <= 600),
  vision text check (char_length(vision) <= 600),
  postal_address text check (char_length(postal_address) <= 160),
  map_url text check (map_url is null or (map_url ~ '^https://' and char_length(map_url) <= 500)),
  whatsapp text check (char_length(whatsapp) <= 20),
  other_phones text[] not null default '{}' check (cardinality(other_phones) <= 4),
  clubs text[] not null default '{}' check (cardinality(clubs) <= 30),
  socials jsonb not null default '{}',
  fee_links jsonb not null default '[]',
  show_terms boolean not null default true,
  updated_by uuid references users(id) on delete set null,
  updated_at timestamptz not null default now()
);

create table if not exists school_files (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  kind text not null check (kind in ('logo','photo')),
  mime text not null check (mime in ('image/png','image/jpeg','image/webp')),
  data text not null check (char_length(data) <= 1700000),
  caption text check (char_length(caption) <= 120),
  -- Photos go on a public page: somebody confirmed that everyone shown has agreed.
  permission_at timestamptz,
  uploaded_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  check (kind <> 'photo' or permission_at is not null)
);
create index if not exists school_files_inst_idx on school_files(institution_id, kind, created_at);

create table if not exists website_reads (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  url text not null check (char_length(url) <= 300),
  outcome text not null default 'started' check (char_length(outcome) <= 40),
  found int not null default 0,
  read_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists website_reads_inst_idx on website_reads(institution_id, created_at desc);

-- News and events are for the school only, until a leader marks one for the public.
alter table announcements add column if not exists public_at timestamptz;
alter table calendar_events add column if not exists public_at timestamptz;

select eduos_protect_tenant_tables();
