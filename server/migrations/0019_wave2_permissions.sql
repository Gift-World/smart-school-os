-- Permissions for boarding, stores/inventory, HR & payroll and higher-education registration (wave 2).
create or replace function pg_temp.grant_perms(role_key text, perms text[]) returns void language sql as $$
  update roles set permissions = array(select distinct unnest(permissions || perms))
  where is_system and key = role_key;
$$;

select pg_temp.grant_perms('owner', array['boarding.manage','inventory.manage','payroll.manage','registration.manage']);
select pg_temp.grant_perms('principal', array['boarding.manage','inventory.manage','payroll.manage','registration.manage']);
select pg_temp.grant_perms('deputy', array['boarding.manage','inventory.manage','registration.manage']);
select pg_temp.grant_perms('finance', array['payroll.manage','inventory.manage']);
select pg_temp.grant_perms('hr', array['payroll.manage']);
select pg_temp.grant_perms('registrar', array['registration.manage']);
