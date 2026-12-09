-- Owlbrain demo: add a house parent (Imara Senior School matron) and a storekeeper (Mwangaza)
-- so "View as" can show these roles. Demo schools only. Safe to re-run. Uses the same demo
-- password as the other demo accounts.
set search_path = "eduos", public;

do $demo$
declare
  pw text := (select password_hash from users where email = 'driver@mwangaza.test');
  imara uuid := (select id from institutions where is_demo and name = 'Imara Senior School' limit 1);
  mwangaza uuid := (select id from institutions where is_demo and name = 'Mwangaza Comprehensive School' limit 1);
  uid uuid;
begin
  -- House parent: the Imara matron gets a login.
  if imara is not null and not exists (select 1 from users where email = 'matron@imara.test') then
    insert into users (email, full_name, password_hash) values ('matron@imara.test', 'Mary Jelagat Rono', pw) returning id into uid;
    insert into memberships (institution_id, user_id, role_id)
      select imara, uid, r.id from roles r where r.institution_id = imara and r.key = 'house_parent';
    update staff set user_id = uid, email = 'matron@imara.test' where institution_id = imara and full_name = 'Mary Jelagat Rono';
  end if;

  -- Storekeeper at Mwangaza.
  if mwangaza is not null and not exists (select 1 from users where email = 'storekeeper@mwangaza.test') then
    insert into users (email, full_name, phone, password_hash) values ('storekeeper@mwangaza.test', 'Peter Otieno Ochieng', '+254722318845', pw) returning id into uid;
    insert into memberships (institution_id, user_id, role_id)
      select mwangaza, uid, r.id from roles r where r.institution_id = mwangaza and r.key = 'storekeeper';
    insert into staff (institution_id, user_id, staff_no, full_name, email, phone, job_title, is_teaching, department_id, employment_type)
      values (mwangaza, uid, 'STF-STORE',
              'Peter Otieno Ochieng', 'storekeeper@mwangaza.test', '+254722318845', 'Storekeeper', false,
              (select id from departments where institution_id = mwangaza and name = 'Administration' limit 1), 'permanent');
  end if;
end
$demo$;

-- Check: should list both people with their roles.
select u.email, r.name as role, i.name as school
from users u join memberships m on m.user_id = u.id join roles r on r.id = m.role_id join institutions i on i.id = m.institution_id
where u.email in ('matron@imara.test', 'storekeeper@mwangaza.test');
