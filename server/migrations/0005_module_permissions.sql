-- Permissions for the finance, assessment, timetable, leave, messaging and billing modules.
-- Role rows are per institution, so existing system roles are topped up here; new
-- institutions get them from ROLE_TEMPLATES (server/src/core/authz/permissions.ts).

create or replace function pg_temp.grant_perms(role_key text, perms text[]) returns void language sql as $$
  update roles set permissions = array(select distinct unnest(permissions || perms))
  where is_system and key = role_key;
$$;

select pg_temp.grant_perms('owner', array['billing.manage','finance.view','finance.manage','finance.collect','assessments.record','assessments.manage','reports.view','timetable.view','timetable.manage','leave.request','leave.manage','messages.view','messages.send']);
select pg_temp.grant_perms('principal', array['billing.manage','finance.view','finance.manage','finance.collect','assessments.record','assessments.manage','reports.view','timetable.view','timetable.manage','leave.request','leave.manage','messages.view','messages.send']);
select pg_temp.grant_perms('deputy', array['finance.view','assessments.record','assessments.manage','reports.view','timetable.view','timetable.manage','leave.request','leave.manage','messages.view','messages.send']);
select pg_temp.grant_perms('teacher', array['assessments.record','reports.view','timetable.view','leave.request']);
select pg_temp.grant_perms('finance', array['finance.view','finance.manage','finance.collect','messages.view','messages.send','leave.request','timetable.view']);
select pg_temp.grant_perms('hr', array['leave.request','leave.manage','timetable.view']);
select pg_temp.grant_perms('registrar', array['reports.view','leave.request','timetable.view']);

-- Re-usable helper for later migrations: put every new tenant table behind the
-- standard tenant_isolation policy, grant app_user access, and add system_context.
create or replace function eduos_protect_tenant_tables() returns void language plpgsql as $$
declare t text;
begin
  for t in
    select c.table_name from information_schema.columns c
    join information_schema.tables tb on tb.table_name = c.table_name and tb.table_schema = c.table_schema
    where c.table_schema = current_schema() and c.column_name = 'institution_id' and tb.table_type = 'BASE TABLE'
      and c.table_name not in ('sessions', 'audit_log')
      and not exists (select 1 from pg_policies p where p.schemaname = current_schema() and p.tablename = c.table_name)
  loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy tenant_isolation on %I to app_user using (institution_id = app_institution_id()) with check (institution_id = app_institution_id())', t);
    execute format('create policy system_context on %I to %I using (true) with check (true)', t, current_user);
    execute format('grant select, insert, update, delete on %I to app_user', t);
  end loop;
end $$;

-- ───── Message outbox: every SMS / email / WhatsApp EduOS sends, with delivery status.
create table notifications (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id) on delete cascade,
  channel text not null default 'sms' check (channel in ('sms','email','whatsapp','in_app')),
  to_address text not null,
  to_name text,
  to_user_id uuid references users(id) on delete set null,
  template text not null,
  body text not null check (char_length(body) <= 1600),
  status text not null default 'queued' check (status in ('queued','sent','delivered','failed','simulated','skipped')),
  provider text,
  provider_ref text,
  error text,
  entity text,
  entity_id text,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create index notifications_inst_idx on notifications(institution_id, created_at desc);

select eduos_protect_tenant_tables();
