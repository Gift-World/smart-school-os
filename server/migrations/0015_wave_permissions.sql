-- Permissions for homework, exam timetables, admissions and network chat (wave 1).
create or replace function pg_temp.grant_perms(role_key text, perms text[]) returns void language sql as $$
  update roles set permissions = array(select distinct unnest(permissions || perms))
  where is_system and key = role_key;
$$;

select pg_temp.grant_perms('owner', array['homework.manage','exams.manage','admissions.manage','network.chat']);
select pg_temp.grant_perms('principal', array['homework.manage','exams.manage','admissions.manage','network.chat']);
select pg_temp.grant_perms('deputy', array['homework.manage','exams.manage','admissions.manage','network.chat']);
select pg_temp.grant_perms('teacher', array['homework.manage']);
select pg_temp.grant_perms('registrar', array['admissions.manage']);
