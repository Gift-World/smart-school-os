-- EduOS Network: a community of schools, built on consent.
--
-- * network_profiles: each school decides whether it appears in the directory and whether
--   it contributes to anonymised peer benchmarks. Both default to OFF.
-- * network_connections: one school invites another (peer visit, resource sharing, joint
--   event, teacher exchange). Only the two schools involved can see the request.
--
-- Benchmarks never expose another school's row: the API aggregates opted-in schools in
-- system context and refuses to answer for groups smaller than five (k-anonymity).

create table network_profiles (
  institution_id uuid primary key references institutions(id) on delete cascade,
  listed boolean not null default false,
  share_benchmarks boolean not null default false,
  headline text check (char_length(headline) <= 140),
  about text check (char_length(about) <= 1200),
  highlights text[] not null default '{}',
  open_to text[] not null default '{}'
    check (open_to <@ array['peer_visits','resource_sharing','joint_events','teacher_exchange']),
  updated_by uuid references users(id),
  updated_at timestamptz not null default now()
);

create table network_connections (
  id uuid primary key default gen_random_uuid(),
  from_institution_id uuid not null references institutions(id) on delete cascade,
  to_institution_id uuid not null references institutions(id) on delete cascade,
  purpose text not null check (purpose in ('peer_visits','resource_sharing','joint_events','teacher_exchange')),
  message text not null check (char_length(message) between 10 and 600),
  status text not null default 'pending' check (status in ('pending','accepted','declined','withdrawn')),
  created_by uuid not null references users(id),
  responded_by uuid references users(id),
  created_at timestamptz not null default now(),
  responded_at timestamptz,
  check (from_institution_id <> to_institution_id)
);
create unique index network_connections_open_idx
  on network_connections(from_institution_id, to_institution_id, purpose) where status = 'pending';

alter table network_profiles enable row level security;
alter table network_profiles force row level security;
create policy tenant_isolation on network_profiles to app_user
  using (institution_id = app_institution_id()) with check (institution_id = app_institution_id());
grant select, insert, update on network_profiles to app_user;

alter table network_connections enable row level security;
alter table network_connections force row level security;
create policy party_read on network_connections for select to app_user
  using (from_institution_id = app_institution_id() or to_institution_id = app_institution_id());
create policy sender_insert on network_connections for insert to app_user
  with check (from_institution_id = app_institution_id() and created_by = app_user_id());
create policy party_update on network_connections for update to app_user
  using (from_institution_id = app_institution_id() or to_institution_id = app_institution_id())
  with check (from_institution_id = app_institution_id() or to_institution_id = app_institution_id());
grant select, insert, update (status, responded_by, responded_at) on network_connections to app_user;

do $$ begin
  execute format('create policy system_context on network_profiles to %I using (true) with check (true)', current_user);
  execute format('create policy system_context on network_connections to %I using (true) with check (true)', current_user);
end $$;

-- New permissions for existing system roles (role rows are per institution).
update roles set permissions = array(select distinct unnest(permissions || array['network.view','network.manage']))
  where is_system and key in ('owner','principal');
update roles set permissions = array(select distinct unnest(permissions || array['network.view']))
  where is_system and key = 'deputy';
