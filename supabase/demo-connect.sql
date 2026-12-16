-- Turns the sample schools on in the Network, so their teachers appear under Connect > Other schools.
-- Touches demo schools only. Real schools are left alone. Safe to run again.
set search_path = "eduos", public;

insert into network_profiles (institution_id, listed, headline, about, highlights, open_to)
select i.id, true, d.headline, d.about, d.highlights, d.open_to
from (values
  ('Hekima Primary School', 'A CBE primary school in Nakuru where every learner reads by Grade 3', 'Public day school of 600 learners. We run a strong early literacy programme, a school feeding rota parents help organise, and a science club that keeps winning county fairs.', array['County science fair winners', 'Early literacy programme', 'Parent-run feeding rota']::text[], array['peer_visits', 'resource_sharing', 'joint_events']::text[]),
  ('Imara Senior School', 'Senior School in Eldoret offering all three CBE pathways', 'We opened Grade 10 with STEM, Social Sciences and Arts & Sports Science pathways. Athletics is in our blood, and we love hosting inter-school events.', array['All three CBE pathways', 'Athletics and sports science', 'Grade 10 elective timetabling']::text[], array['joint_events', 'peer_visits', 'teacher_exchange']::text[]),
  ('Kisima Secondary School', 'An 8-4-4 secondary school in Meru seeing its last KCSE classes through', 'Our Form 3 and Form 4 students sit KCSE as planned while we prepare for Senior School. We share revision packs freely and run a moderation workshop for mocks every term.', array['KCSE revision packs', 'Mock moderation workshops', 'Agriculture project']::text[], array['resource_sharing', 'peer_visits']::text[]),
  ('Mlima Technical and Vocational College', 'TVET college in Kiambu: ICT, electrical and hospitality programmes', 'CBET programmes at KNQF Levels 4 to 6. We run free digital literacy short courses for teachers in nearby schools.', array['Digital literacy for teachers', 'Industrial attachment partners', 'Solar installation lab']::text[], array['resource_sharing', 'joint_events']::text[]),
  ('Kilele University', 'A public university in Machakos with a growing School of Computing', 'Our STEM ambassadors visit Senior Schools to talk about university pathways, and our education faculty partners with schools for teaching practice.', array['STEM ambassadors programme', 'Teaching practice partnerships', 'Career fairs']::text[], array['joint_events', 'resource_sharing']::text[])
) as d(school, headline, about, highlights, open_to)
join institutions i on i.name = d.school and i.is_demo
on conflict (institution_id) do update set listed = true, updated_at = now();

-- Mary, the sample teacher at Mwangaza, can be found too.
insert into staff_profiles (user_id, headline, about, visible_to_schools)
select u.id, 'I help children fall in love with reading', 'I teach English and run the reading club. Happy to share storybooks and lesson ideas with other schools.', true
from users u where lower(u.email) = 'teacher@mwangaza.test'
  and exists (select 1 from memberships m join institutions i on i.id = m.institution_id where m.user_id = u.id and i.is_demo)
on conflict (user_id) do update set visible_to_schools = true,
  headline = coalesce(staff_profiles.headline, excluded.headline), about = coalesce(staff_profiles.about, excluded.about);

select count(*) as "people who can be found"
from staff_profiles p
where p.visible_to_schools and exists (
  select 1 from school_people s join network_profiles n on n.institution_id = s.institution_id and n.listed where s.user_id = p.user_id);
