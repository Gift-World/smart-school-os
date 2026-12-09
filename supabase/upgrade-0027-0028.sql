-- Owlbrain update: migrations 0027 (profile photos) and 0028 (notification bell).
-- Safe to re-run: runs only once. Keeps all data.
set search_path = "eduos", public;
create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now());

do $eduos_0027$
begin
  if not exists (select 1 from schema_migrations where name = '0027_profile_photo.sql') then
    alter table users add column if not exists photo text;
    alter table users add column if not exists photo_updated_at timestamptz;
    grant select (photo_updated_at) on users to app_user;
    insert into schema_migrations (name) values ('0027_profile_photo.sql');
  end if;
end
$eduos_0027$;

do $eduos_0028$
begin
  if not exists (select 1 from schema_migrations where name = '0028_notification_bell.sql') then
    alter table users add column if not exists notifications_seen_at timestamptz;
    insert into schema_migrations (name) values ('0028_notification_bell.sql');
  end if;
end
$eduos_0028$;
