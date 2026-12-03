-- Calendar, reports centre, AI assistant and campus-operations permissions, plus system
-- roles for support staff (bus driver, cook, security, nurse, librarian) in existing schools.
-- New institutions get all of this from ROLE_TEMPLATES (server/src/core/authz/permissions.ts).

create or replace function pg_temp.grant_perms(role_key text, perms text[]) returns void language sql as $$
  update roles set permissions = array(select distinct unnest(permissions || perms))
  where is_system and key = role_key;
$$;

select pg_temp.grant_perms('owner', array['calendar.view','calendar.manage','reports.analytics','ai.use','transport.view','transport.manage','meals.view','meals.manage','gate.operate','health.manage','library.manage']);
select pg_temp.grant_perms('principal', array['calendar.view','calendar.manage','reports.analytics','ai.use','transport.view','transport.manage','meals.view','meals.manage','gate.operate','health.manage','library.manage']);
select pg_temp.grant_perms('deputy', array['calendar.view','calendar.manage','reports.analytics','ai.use','transport.view','transport.manage','meals.view','meals.manage','gate.operate','health.manage','library.manage']);
select pg_temp.grant_perms('teacher', array['calendar.view','ai.use','transport.view','meals.view']);
select pg_temp.grant_perms('finance', array['calendar.view','ai.use','reports.analytics','transport.view','meals.view']);
select pg_temp.grant_perms('hr', array['calendar.view','ai.use','reports.analytics']);
select pg_temp.grant_perms('registrar', array['calendar.view','ai.use','reports.analytics','transport.view']);
select pg_temp.grant_perms('parent', array['calendar.view','ai.use']);
select pg_temp.grant_perms('student', array['calendar.view','ai.use']);

insert into roles (institution_id, key, name, dashboard, permissions, is_system)
select i.id, r.key, r.name, 'staff', r.perms, true
from institutions i
cross join (values
  ('driver', 'Bus Driver', array['attendance.clock','announcements.view','calendar.view','leave.request','ai.use','transport.view','transport.operate']),
  ('cook', 'Cook / Catering', array['attendance.clock','announcements.view','calendar.view','leave.request','ai.use','meals.view','meals.manage']),
  ('security', 'Security / Gate', array['attendance.clock','announcements.view','calendar.view','leave.request','ai.use','gate.operate','transport.view']),
  ('nurse', 'School Nurse', array['attendance.clock','announcements.view','calendar.view','leave.request','ai.use','health.manage','students.view','meals.view']),
  ('librarian', 'Librarian', array['attendance.clock','announcements.view','calendar.view','leave.request','ai.use','library.manage','students.view'])
) as r(key, name, perms)
on conflict (institution_id, key) do nothing;
