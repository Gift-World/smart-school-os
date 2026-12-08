-- Onboarding & sign-in for real schools:
--  * institutions.is_demo fences the demo schools off: password-free demo sign-in only ever
--    reaches demo schools, and a demo session can never see a real school.
--  * one-time 6-digit codes (email now, SMS later) verify a new account's email, an invitation,
--    and the first sign-in on a new device; trusted devices skip the code afterwards.

alter table institutions add column if not exists is_demo boolean not null default false;
-- Every institution that exists before real onboarding starts is demo data.
update institutions set is_demo = true;

alter table users add column if not exists email_verified_at timestamptz;
alter table invitations add column if not exists phone text;
alter table sessions add column if not exists is_demo boolean not null default false;

create table auth_codes (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  user_id uuid references users(id) on delete cascade,
  purpose text not null check (purpose in ('signup','invite','device')),
  code_hash text not null,
  attempts int not null default 0,
  context jsonb not null default '{}',
  ip text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  consumed_at timestamptz
);
create index auth_codes_email_idx on auth_codes(lower(email), purpose, created_at desc);

create table trusted_devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  token_hash text not null unique,
  label text,
  created_at timestamptz not null default now(),
  last_used_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index trusted_devices_user_idx on trusted_devices(user_id);

-- Secrets: only the system (migrator) role may touch these; the per-request app_user never can.
do $$
declare t text;
begin
  foreach t in array array['auth_codes', 'trusted_devices'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy system_context on %I to %I using (true) with check (true)', t, current_user);
    execute format('revoke all on %I from app_user', t);
    execute format('revoke all on %I from public', t);
  end loop;
end $$;
