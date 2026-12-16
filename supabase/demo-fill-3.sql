-- File 3. Fills what files 1 and 2 left empty at the SAMPLE schools: department heads and subjects, class teachers,
-- recent marks, payments today, bank slips, parent notes, register corrections, leave, connections,
-- school web pages, bus trips, visitors, meals and calendar events.
-- Only demo schools are touched. Parts that already have data are left alone. Safe to run again.
begin;
set local search_path = "eduos", public;
set local statement_timeout = '10min';

-- The six full sample schools, with the people who do things in them.
create temp table f3 on commit drop as
select i.id, i.name, i.institution_type as type, i.region, split_part(i.name, ' ', 1) as short,
  i.institution_type in ('tvet', 'college', 'university') as tertiary,
  (now() at time zone 'Africa/Nairobi')::date as today,
  (select u.id from users u where u.email = 'principal@' || lower(split_part(i.name, ' ', 1)) || '.test') as principal,
  (select u.id from users u where u.email = 'deputy@' || lower(split_part(i.name, ' ', 1)) || '.test') as deputy,
  (select u.id from users u where u.email = 'bursar@' || lower(split_part(i.name, ' ', 1)) || '.test') as bursar,
  (select u.id from users u where u.email = 'teacher@' || lower(split_part(i.name, ' ', 1)) || '.test') as teacher,
  (select u.id from users u where u.email = 'parent@' || lower(split_part(i.name, ' ', 1)) || '.test') as parent,
  (select p.id from academic_periods p where p.institution_id = i.id and p.is_current limit 1) as period
from institutions i where i.is_demo and i.name in ('Mwangaza Comprehensive School', 'Hekima Primary School', 'Imara Senior School', 'Kisima Secondary School', 'Mlima Technical and Vocational College', 'Kilele University');

-- A few learners of each school, in a fixed order, with their main guardian.
create temp table f3_learner on commit drop as
select s.institution_id as school, s.id, s.class_id, g.id as guardian, g.user_id as guardian_user, g.full_name as guardian_name,
  row_number() over (partition by s.institution_id order by (g.user_id is null), md5(s.admission_no)) as n
from f3 join students s on s.institution_id = f3.id and s.status = 'active'
join lateral (select g.* from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = s.id order by sg.is_primary desc, g.id limit 1) g on true;

-- ───── Departments: their subjects and a head
select eduos_default_department_subjects(id) from f3;
update department_members m set role = 'head'
from (
  select distinct on (d.id) d.id as department, dm.staff_id
  from f3 join departments d on d.institution_id = f3.id join department_members dm on dm.department_id = d.id join staff s on s.id = dm.staff_id and s.status = 'active'
  where not exists (select 1 from department_members h where h.department_id = d.id and h.role = 'head')
  order by d.id, (s.user_id is not distinct from f3.teacher), s.is_teaching desc, s.user_id is null, s.staff_no
) x where m.department_id = x.department and m.staff_id = x.staff_id;
-- A department with nobody in it gets a teacher to lead it.
insert into department_members (institution_id, department_id, staff_id, role)
select f3.id, d.id, s.id, 'head' from f3 join departments d on d.institution_id = f3.id
join lateral (select s.id from staff s where s.institution_id = f3.id and s.is_teaching and s.status = 'active' and s.user_id is distinct from f3.teacher
  order by exists (select 1 from department_members h where h.staff_id = s.id and h.role = 'head'), s.staff_no desc limit 1) s on true
where not exists (select 1 from department_members m where m.department_id = d.id)
on conflict do nothing;
insert into staff_titles (institution_id, staff_id, title, status, asked_by, decided_by, decided_at)
select f3.id, s.id, case when f3.tertiary then 'Examinations Coordinator' else 'Director of Studies' end, 'confirmed', s.user_id, f3.principal, now() - interval '5 days'
from f3 join lateral (select s.* from staff s where s.institution_id = f3.id and s.is_teaching and s.status = 'active' and s.user_id is distinct from f3.teacher order by s.user_id is null, s.staff_no limit 1) s on true
where not exists (select 1 from staff_titles t where t.institution_id = f3.id)
on conflict do nothing;

-- ───── A class teacher for classes without one
update classes c set class_teacher_id = (
  select s.id from staff s where s.institution_id = c.institution_id and s.is_teaching and s.status = 'active'
    and not exists (select 1 from classes c2 where c2.class_teacher_id = s.id) order by s.staff_no limit 1)
from f3 where c.institution_id = f3.id and c.class_teacher_id is null and exists (select 1 from students s where s.class_id = c.id);

-- ───── Marks from the last ten days: one short check for each class and subject
create temp table f3_mark on commit drop as
select distinct on (a.class_id, a.subject_id) a.id as old, gen_random_uuid() as id, f3.today - (2 + abs(hashtext(a.class_id::text || a.subject_id::text)) % 9) as day, f3.period, f3.id as school
from f3 join assessments a on a.institution_id = f3.id
where not exists (select 1 from assessments x where x.institution_id = f3.id and x.assessed_on > f3.today - 14)
  and exists (select 1 from assessment_results r where r.assessment_id = a.id)
order by a.class_id, a.subject_id, a.assessed_on desc, a.id;
insert into assessments (id, institution_id, class_id, subject_id, period_id, rubric_id, strand_id, sub_strand_id, kind, title, assessed_on, max_score, created_by, created_at)
select m.id, a.institution_id, a.class_id, a.subject_id, coalesce(m.period, a.period_id), a.rubric_id, a.strand_id, a.sub_strand_id, 'formative', 'Short check this month', m.day, a.max_score, a.created_by, m.day + time '09:00'
from f3_mark m join assessments a on a.id = m.old;
insert into assessment_results (institution_id, assessment_id, student_id, level_code, points, score, recorded_by, recorded_at)
select r.institution_id, m.id, r.student_id, r.level_code, r.points, r.score, r.recorded_by, m.day + time '12:00'
from f3_mark m join assessment_results r on r.assessment_id = m.old join students s on s.id = r.student_id and s.status = 'active';

-- ───── Payments that came in today, from learners who still owe
create temp table f3_pay on commit drop as
select * from (
  select f3.id as school, f3.bursar, f3.today, s.id as student, b.owed, row_number() over (partition by f3.id order by md5(s.id::text)) as n,
    (select coalesce(max(c.last), 0) from finance_counters c where c.institution_id = f3.id and c.kind = 'receipt' and c.year = extract(year from f3.today)) as last
  from f3 join students s on s.institution_id = f3.id and s.status = 'active'
  cross join lateral (select coalesce((select sum(i.amount) from invoices i where i.student_id = s.id and i.status = 'open'), 0) - coalesce((select sum(p.amount) from payments p where p.student_id = s.id and p.status = 'confirmed'), 0) as owed) b
  where b.owed >= 4000 and not exists (select 1 from payments p where p.institution_id = f3.id and p.reference like 'SAMPLE%')
) x where n <= 4;
insert into payments (institution_id, student_id, method, channel, status, amount, reference, receipt_no, payer_name, paid_at, recorded_by, created_at)
select p.school, p.student, case p.n when 3 then 'bank' when 4 then 'cash' else 'mpesa' end, case when p.n < 3 then 'paybill' else 'manual' end, 'confirmed', 1000 * least(p.n + 1, 4),
  case when p.n < 4 then 'SAMPLE' || p.n || upper(substr(md5(p.school::text), 1, 4)) end, 'RCT-' || extract(year from p.today) || '-' || lpad((p.last + p.n)::text, 5, '0'),
  (select l.guardian_name from f3_learner l where l.id = p.student), least(now(), (p.today + time '07:00' + p.n * interval '5 minutes') at time zone 'Africa/Nairobi'), case when p.n > 2 then p.bursar end, now()
from f3_pay p;
insert into finance_counters (institution_id, kind, year, last)
select school, 'receipt', extract(year from max(today))::int, max(last) + max(n) from f3_pay group by school
on conflict (institution_id, kind, year) do update set last = greatest(finance_counters.last, excluded.last);

-- ───── A school bank account, and two deposit slips to confirm
insert into school_bank_accounts (institution_id, bank_name, branch, account_number, account_name, created_by)
select id, 'Sample Bank', region, '01000000001', name || ' Fees', bursar from f3 where not exists (select 1 from school_bank_accounts b where b.institution_id = f3.id)
on conflict do nothing;
insert into deposit_slips (institution_id, student_id, uploaded_by, source, status, image, bank_name, branch, deposit_date, amount, currency, slip_no, account_no, depositor_name, parent_note, submitted_at, created_at)
select f3.id, l.id, case when l.n = 1 then coalesce(l.guardian_user, f3.bursar) else f3.bursar end, case when l.n = 1 and l.guardian_user is not null then 'parent' else 'office' end, 'pending',
  'data:image/jpeg;base64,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', 'Sample Bank', f3.region, f3.today - l.n::int, 5000, 'KES', 'SAMPLE-' || l.n, '01000000001', l.guardian_name, case when l.n = 1 then 'Fees for this term. Thank you.' end, now() - l.n * interval '3 hours', now() - l.n * interval '3 hours'
from f3 join f3_learner l on l.school = f3.id and l.n <= 2
where not exists (select 1 from deposit_slips d where d.institution_id = f3.id)
on conflict do nothing;

-- ───── Notes from families
insert into parent_notes (institution_id, student_id, guardian_id, author_user_id, kind, for_date, body, status, reply, replied_by, created_at, seen_at, replied_at)
select f3.id, l.id, l.guardian, l.guardian_user, v.kind, f3.today - v.ago, v.body, v.status, v.reply, case when v.reply is not null then f3.teacher end,
  now() - v.ago * interval '1 day' - interval '2 hours', case when v.status <> 'new' then now() - v.ago * interval '1 day' end, case when v.reply is not null then now() - v.ago * interval '1 day' end
from f3 cross join (values
  (1, 'message', 0, 'Thank you for the extra help this week. It made a big difference at home.', 'new', null),
  (2, 'absence', 0, 'We have a clinic visit this morning. We will be back tomorrow.', 'new', null),
  (3, 'early_pickup', 1, 'Please may we leave at 2 pm today for a family event?', 'replied', 'Yes, that is fine. Please sign out at the gate.'),
  (4, 'late', 2, 'The road was flooded this morning. Sorry for being late.', 'seen', null),
  (5, 'message', 3, 'When is the next meeting with the class teacher?', 'replied', 'It is on Saturday at 9 am. You are very welcome.')
) v(n, kind, ago, body, status, reply) join f3_learner l on l.school = f3.id and l.n = v.n
where not exists (select 1 from parent_notes p where p.institution_id = f3.id);
-- The class of the demo teacher gets two of its own, so that teacher sees them too.
insert into parent_notes (institution_id, student_id, guardian_id, author_user_id, kind, for_date, body, status, created_at)
select f3.id, x.id, x.guardian, x.guardian_user, 'message', f3.today, case x.k when 1 then 'Could you share what to revise over the holiday?' else 'My child loved the lesson on Monday. Thank you!' end, 'new', now() - x.k * interval '40 minutes'
from f3 join lateral (select l.*, row_number() over (order by l.n) as k from f3_learner l join classes c on c.id = l.class_id join staff s on s.id = c.class_teacher_id where s.user_id = f3.teacher and l.n > 5) x on x.k <= 2
where not exists (select 1 from parent_notes p join students s on s.id = p.student_id join classes c on c.id = s.class_id join staff t on t.id = c.class_teacher_id where t.user_id = f3.teacher and p.institution_id = f3.id);

-- ───── Register corrections: two to decide, one already decided
insert into attendance_corrections (institution_id, student_id, class_id, date, session, from_status, to_status, reason, status, requested_by, decided_by, decided_at, created_at)
select a.institution_id, a.student_id, a.class_id, a.date, a.session, a.status, 'present', case a.k when 1 then 'Came in after the register was closed.' when 2 then 'Was at the sports practice with the team.' else 'Marked by mistake.' end,
  case when a.k < 3 then 'pending' else 'approved' end, a.teacher, case when a.k = 3 then a.deputy end, case when a.k = 3 then now() - interval '1 day' end, now() - a.k * interval '5 hours'
from (select r.*, f3.teacher, f3.deputy, row_number() over (partition by f3.id order by r.date desc, r.student_id) as k from f3 join attendance_records r on r.institution_id = f3.id and r.date between f3.today - 10 and f3.today - 1 and r.status in ('absent', 'late')) a
where a.k <= 3 and not exists (select 1 from attendance_corrections c where c.institution_id = a.institution_id and c.status = 'pending')
on conflict do nothing;

-- ───── Leave: each person with an account has one past leave, and three requests are waiting
insert into leave_requests (institution_id, staff_id, kind, starts_on, ends_on, working_days, reason, status, requested_by, decided_by, decided_at, created_at)
select f3.id, s.id, 'annual', date_trunc('week', f3.today)::date - 70, date_trunc('week', f3.today)::date - 68, 3, 'Family visit', 'approved', s.user_id, f3.deputy, now() - interval '75 days', now() - interval '78 days'
from f3 join staff s on s.institution_id = f3.id and s.user_id is not null and s.status = 'active'
where not exists (select 1 from leave_requests l where l.staff_id = s.id);
insert into leave_requests (institution_id, staff_id, kind, starts_on, ends_on, working_days, reason, status, requested_by, created_at)
select f3.id, x.id, (array['annual', 'study', 'compassionate'])[x.k::int], date_trunc('week', f3.today)::date + 7 * (x.k + 1)::int, date_trunc('week', f3.today)::date + 7 * (x.k + 1)::int + 1, 2,
  (array['Rest after the term', 'Sitting an exam for my course', 'Helping my family at home'])[x.k::int], 'pending', x.user_id, now() - x.k * interval '9 hours'
from f3 join lateral (select s.*, row_number() over (order by s.user_id is null, s.staff_no) as k from staff s where s.institution_id = f3.id and s.is_teaching and s.status = 'active') x on x.k <= 3
where not exists (select 1 from leave_requests l where l.institution_id = f3.id and l.status = 'pending');

-- ───── Connections between teachers and between heads of different schools, with one request waiting
insert into people_connections (from_user_id, from_institution_id, to_user_id, to_institution_id, note, status, created_at, answered_at)
select a.teacher, a.id, b.teacher, b.id, 'Hello. I would love to share lesson ideas with you.', case when a.short = 'Imara' and b.short = 'Mwangaza' then 'pending' else 'accepted' end, now() - interval '6 days', case when a.short = 'Imara' and b.short = 'Mwangaza' then null else now() - interval '5 days' end
from (values ('Hekima', 'Mwangaza'), ('Imara', 'Mwangaza'), ('Kisima', 'Imara'), ('Hekima', 'Kisima'), ('Kilele', 'Imara'), ('Mlima', 'Kilele')) v(x, y) join f3 a on a.short = v.x join f3 b on b.short = v.y
union all
select a.principal, a.id, b.principal, b.id, 'It would be good to learn from each other.', 'accepted', now() - interval '12 days', now() - interval '11 days'
from (values ('Mwangaza', 'Hekima'), ('Mwangaza', 'Imara'), ('Kisima', 'Imara'), ('Mlima', 'Kilele'), ('Kilele', 'Imara'), ('Hekima', 'Kisima')) v(x, y) join f3 a on a.short = v.x join f3 b on b.short = v.y
on conflict do nothing;

-- ───── A first message in department chats that have none
insert into chat_messages (thread_id, institution_id, user_id, body, created_at, changed_at)
select t.id, f3.id, m.user_id, 'Good morning everyone. This is our department chat. Please share plans and questions here.', now() - interval '1 day', now() - interval '1 day'
from f3 join chat_threads t on t.institution_id = f3.id
join lateral (select m.user_id from chat_members m where m.thread_id = t.id order by (m.user_id is distinct from f3.principal), m.user_id limit 1) m on true
where not exists (select 1 from chat_messages x where x.thread_id = t.id);

-- ───── The free web page of each sample school
insert into school_sites (institution_id, published, published_at, about, mission, vision, clubs, updated_by)
select f3.id, true, now(), v.about, v.mission, v.vision, v.clubs, f3.principal
from (values
  ('Mwangaza', 'We are a day school for learners from Grade 4 to Grade 9. We have a busy science lab and a reading hour every Wednesday. This is a sample school.', 'To help every learner grow, one step at a time.', 'A school where every child is known by name.', array['Science club', 'Reading club', 'Drama', 'Football']),
  ('Hekima', 'We are a primary school where young learners read, play and explore. Parents help run our lunch programme. This is a sample school.', 'To give every child a strong and happy start.', 'Every learner reads by Grade 3.', array['Story club', 'Music', 'Young farmers', 'Netball']),
  ('Imara', 'We are a Senior School with all three pathways: STEM, Social Sciences, and Arts and Sports. This is a sample school.', 'To help each learner find a path and follow it well.', 'Confident young people, ready for work and study.', array['Robotics', 'Athletics', 'Debate', 'Music']),
  ('Kisima', 'We are a secondary school preparing our Form 1 to Form 4 students for KCSE. This is a sample school.', 'To teach with care and prepare each student well.', 'A well of knowledge for the whole community.', array['Agriculture club', 'Debate', 'Mathematics club', 'Volleyball']),
  ('Mlima', 'We train people in ICT, electrical work, plumbing, business and hospitality, with real practice in our workshops. This is a sample college.', 'To teach skills that earn a living.', 'A job or a business for every trainee.', array['Innovation club', 'Green energy club', 'Football']),
  ('Kilele', 'We are a university with growing schools of computing and business. This is a sample university.', 'To teach, to research and to serve.', 'Ideas that change lives in our region.', array['Coding club', 'Business club', 'Drama society', 'Rugby'])
) v(short, about, mission, vision, clubs) join f3 on f3.short = v.short
on conflict do nothing;

-- ───── Buses: yesterday and today
create temp table f3_trip on commit drop as
select gen_random_uuid() as id, r.institution_id, r.id as route, d.day, w.way, t.vehicle_id, t.driver_staff_id,
  (d.day + case w.way when 'morning' then time '06:15' else time '16:15' end) at time zone 'Africa/Nairobi' as started
from f3 join transport_routes r on r.institution_id = f3.id
join lateral (select vehicle_id, driver_staff_id from transport_trips t where t.route_id = r.id order by t.date desc limit 1) t on true
cross join lateral (values (f3.today), (f3.today - 1)) d(day) cross join (values ('morning'), ('evening')) w(way)
where extract(isodow from d.day) < 6 and (d.day + case w.way when 'morning' then time '06:15' else time '16:15' end) at time zone 'Africa/Nairobi' < now() - interval '70 minutes'
  and not exists (select 1 from transport_trips x where x.route_id = r.id and x.date = d.day and x.direction = w.way);
insert into transport_trips (id, institution_id, route_id, date, direction, vehicle_id, driver_staff_id, status, started_at, finished_at)
select id, institution_id, route, day, way, vehicle_id, driver_staff_id, 'completed', started, started + interval '1 hour' from f3_trip;
insert into transport_trip_marks (institution_id, trip_id, student_id, boarded_at, dropped_at, absent, updated_at)
select t.institution_id, t.id, r.student_id, t.started + interval '15 minutes', t.started + interval '55 minutes', false, t.started + interval '55 minutes'
from f3_trip t join transport_riders r on r.route_id = t.route and case t.way when 'morning' then r.morning else r.evening end
on conflict do nothing;

-- ───── The gate today, and meals served this week
insert into gate_visitors (institution_id, full_name, purpose, host_name, signed_in_at, signed_out_at)
select f3.id, v.who, v.why, v.host, least(now(), (f3.today + v.at) at time zone 'Africa/Nairobi'), case when v.out then least(now(), (f3.today + v.at + interval '40 minutes') at time zone 'Africa/Nairobi') end
from f3 cross join (values ('Sample Visitor Achieng', 'Meeting the class teacher', 'Class teacher', time '07:40', true), ('Sample Visitor Kamau', 'Delivering exercise books', 'Stores', time '08:05', true), ('Sample Visitor Wekesa', 'Repairing the water pump', 'Office', time '08:20', false)) v(who, why, host, at, out)
where not exists (select 1 from gate_visitors g where g.institution_id = f3.id and g.signed_in_at > f3.today::timestamp at time zone 'Africa/Nairobi');
insert into meals_served (institution_id, date, meal, served, recorded_at)
select f3.id, d::date, 'lunch', (select count(*) from students s where s.institution_id = f3.id and s.status = 'active') - 3 - abs(hashtext(f3.short || d::date)) % 9, d::date + time '13:30'
from f3 cross join generate_series(f3.today - 9, f3.today - 1, interval '1 day') d
where extract(isodow from d) < 6 and exists (select 1 from meal_menu m where m.institution_id = f3.id)
on conflict do nothing;

-- ───── What is coming up
insert into calendar_events (institution_id, title, description, kind, starts_on, ends_on, all_day, starts_at, ends_at, location, audience, created_by)
select f3.id, v.title, v.about, v.kind, d.day, d.day, false, v.a, v.b, v.place, v.who, f3.principal
from f3 cross join (values
  (false, 0, 'Tea with new staff', 'A short welcome for everyone who joined this term.', 'meeting', time '15:30', time '16:15', 'Staff room', 'staff'),
  (false, 1, 'Reading afternoon', 'Every class reads together. Bring a storybook.', 'other', time '14:00', time '15:30', 'School field', 'everyone'),
  (false, 2, 'Parents and teachers meeting', 'Meet the class teacher and see how your child is doing.', 'parents_day', time '09:00', time '12:00', 'School hall', 'parents'),
  (false, 5, 'Friendly football match', 'We host a team from a nearby school.', 'sports', time '14:30', time '16:30', 'School field', 'everyone'),
  (true, 0, 'Tea with new staff', 'A short welcome for everyone who joined this semester.', 'meeting', time '15:30', time '16:15', 'Staff common room', 'staff'),
  (true, 1, 'Study skills talk', 'How to plan for exams. Open to all students.', 'other', time '14:00', time '15:30', 'Main hall', 'everyone'),
  (true, 2, 'Visit by employers', 'Talk with companies about work and attachment.', 'other', time '09:00', time '12:00', 'Main hall', 'learners'),
  (true, 5, 'Inter-class games', 'Come and play or cheer for your class.', 'sports', time '14:30', time '16:30', 'Sports ground', 'everyone')
) v(tertiary, ahead, title, about, kind, a, b, place, who)
cross join lateral (select case extract(isodow from f3.today + v.ahead) when 6 then f3.today + v.ahead + 2 when 7 then f3.today + v.ahead + 1 else f3.today + v.ahead end as day) d
where v.tertiary = f3.tertiary and not exists (select 1 from calendar_events c where c.institution_id = f3.id and c.title = 'Tea with new staff');

commit;

-- What each sample school has now.
set search_path = "eduos", public;
select i.name as school,
  (select count(*) from department_members m where m.institution_id = i.id and m.role = 'head') as department_heads,
  (select count(*) from assessments a where a.institution_id = i.id and a.assessed_on > current_date - 14) as recent_marks,
  (select count(*) from payments p where p.institution_id = i.id and p.reference like 'SAMPLE%') as payments_today,
  (select count(*) from deposit_slips d where d.institution_id = i.id) as bank_slips,
  (select count(*) from parent_notes n where n.institution_id = i.id) as parent_notes,
  (select count(*) from leave_requests l where l.institution_id = i.id and l.status = 'pending') as leave_waiting,
  (select count(*) from school_sites s where s.institution_id = i.id and s.published) as web_page
from institutions i where i.is_demo and exists (select 1 from school_bank_accounts b where b.institution_id = i.id) order by 1;
