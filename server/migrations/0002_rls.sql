-- Row Level Security: the tenant boundary.
--
-- Everything lives in the schema the migrator runs in (`eduos` by default, see
-- server/src/core/db/client.ts). Nothing here assumes `public`, so on Supabase the
-- tables are never exposed through the auto-generated REST/GraphQL APIs.
--
-- Two roles touch tenant data:
--   app_user        restricted role assumed per request (SET LOCAL ROLE); every policy below
--                   is scoped TO app_user and confines it to app.institution_id.
--   <migrator role> the role that owns the schema (postgres on Supabase). It gets an explicit
--                   system_context policy so authentication and registration work even where
--                   the role is not a superuser and has no BYPASSRLS.
-- The API assumes `app_user` inside each request transaction and sets
-- app.institution_id / app.user_id with set_config(..., true).

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'app_user') then
    create role app_user nologin;
  end if;
end $$;

create or replace function app_institution_id() returns uuid
language sql stable as $$
  select nullif(current_setting('app.institution_id', true), '')::uuid
$$;

create or replace function app_user_id() returns uuid
language sql stable as $$
  select nullif(current_setting('app.user_id', true), '')::uuid
$$;

do $$ begin
  execute format('grant usage on schema %I to app_user', current_schema());
  -- The migrator must be a member of app_user to SET ROLE to it (needed on managed Postgres).
  execute format('grant app_user to %I', current_user);
end $$;
grant execute on function app_institution_id() to app_user;
grant execute on function app_user_id() to app_user;

-- Standard tenant isolation for every table that has institution_id.
do $$
declare t text;
begin
  for t in
    select c.table_name from information_schema.columns c
    join information_schema.tables tb on tb.table_name = c.table_name and tb.table_schema = c.table_schema
    where c.table_schema = current_schema() and c.column_name = 'institution_id'
      and tb.table_type = 'BASE TABLE'
      and c.table_name not in ('sessions', 'audit_log')
  loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy tenant_isolation on %I to app_user using (institution_id = app_institution_id()) with check (institution_id = app_institution_id())', t);
    execute format('grant select, insert, update, delete on %I to app_user', t);
  end loop;
end $$;

-- Subscriptions are read-only to tenants (billing changes go through the platform).
revoke insert, update, delete on subscriptions from app_user;

-- Institutions: a tenant sees and edits only itself; cannot create or delete.
alter table institutions enable row level security;
alter table institutions force row level security;
create policy institution_self on institutions to app_user
  using (id = app_institution_id()) with check (id = app_institution_id());
grant select on institutions to app_user;
grant update (name, institution_type, curriculum, region, motto, phone, email, logo_url, primary_color, timezone, currency, locale)
  on institutions to app_user;

-- Users: visible if it is you, or the user belongs to the current institution.
alter table users enable row level security;
alter table users force row level security;
create policy users_visible on users for select to app_user using (
  id = app_user_id()
  or exists (select 1 from memberships m where m.user_id = users.id and m.institution_id = app_institution_id())
);
grant select (id, email, full_name, phone, created_at, last_login_at) on users to app_user;

-- Plans are a public catalog.
grant select on plans, plan_prices to app_user;

-- Audit log: insert-only for tenants, read own institution.
alter table audit_log enable row level security;
alter table audit_log force row level security;
create policy audit_tenant_read on audit_log for select to app_user using (institution_id = app_institution_id());
create policy audit_tenant_insert on audit_log for insert to app_user with check (institution_id = app_institution_id());
grant select, insert on audit_log to app_user;
grant usage on sequence audit_log_id_seq to app_user;

-- Sessions are never visible to tenant context.
revoke all on sessions from app_user;

-- System context: the migrator/owner role (never app_user) may read and write every row.
-- On PGlite the owner is a superuser and bypasses RLS anyway; on Supabase this is what
-- lets sign-in and registration run without relying on BYPASSRLS.
do $$
declare t text;
begin
  for t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = current_schema() and c.relkind = 'r' and c.relrowsecurity
  loop
    execute format('create policy system_context on %I to %I using (true) with check (true)', t, current_user);
  end loop;
end $$;

-- Supabase: make sure the public API roles can never reach this schema, even if it is
-- later added to the exposed schemas by mistake.
do $$ begin
  execute format('revoke all on schema %I from public', current_schema());
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute format('revoke all on all tables in schema %I from anon, authenticated', current_schema());
    execute format('revoke all on all sequences in schema %I from anon, authenticated', current_schema());
    execute format('revoke all on all functions in schema %I from anon, authenticated', current_schema());
    execute format('revoke all on schema %I from anon, authenticated', current_schema());
  end if;
end $$;
