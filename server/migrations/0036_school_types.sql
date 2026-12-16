-- What a school really is: the sections it runs (one or many), day or boarding, who owns it.
-- Safe to run more than once. Existing schools keep working; their sections are read from their classes.

alter table institutions drop constraint if exists institutions_institution_type_check;
alter table institutions add constraint institutions_institution_type_check check (institution_type in
  ('primary','comprehensive','junior','senior','secondary','combined','international','tvet','college','university'));

alter table institutions add column if not exists sections text[] not null default '{}';
alter table institutions add column if not exists day_boarding text check (day_boarding in ('day','boarding','both'));
alter table institutions add column if not exists ownership text check (ownership in ('public','private','faith','community'));
alter table institutions add column if not exists learner_mix text check (learner_mix in ('mixed','boys','girls'));
alter table institutions add column if not exists website text check (website is null or (website ~ '^https?://' and char_length(website) <= 300));
-- What the school calls its academic groups: a high school has departments, a university has schools or faculties.
alter table institutions add column if not exists division_word text check (division_word in ('department','school','faculty'));

-- Leaders may change these from the app (the table only allows named columns).
grant update (sections, day_boarding, ownership, learner_mix, website, division_word) on institutions to app_user;

-- A school can run two systems side by side (CBE and 8-4-4, CBE and Cambridge). Null or empty means "any".
-- subjects.offered_in holds pairs such as 'cbe:junior', so Geography for Year 8 does not appear in Grade 8.
alter table levels add column if not exists curriculum text check (curriculum in ('cbe','844','cambridge','tvet','university'));
alter table subjects add column if not exists offered_in text[] not null default '{}';

update institutions i set sections = x.s from (
  select institution_id, array_agg(distinct case stage when 'lower_primary' then 'primary' when 'upper_primary' then 'primary' when 'secondary' then 'forms' else stage end) as s
  from levels where stage <> 'tertiary' group by institution_id) x
where x.institution_id = i.id and i.sections = '{}';
update institutions set sections = array[institution_type] where sections = '{}' and institution_type in ('tvet','college','university');
update institutions set division_word = 'school' where division_word is null and institution_type = 'university';

-- Existing classes follow the system their level belongs to, so a section added later does not mix with them.
update levels l set curriculum = case l.stage when 'secondary' then '844' when 'tertiary' then case i.institution_type when 'university' then 'university' else 'tvet' end else 'cbe' end
from institutions i where i.id = l.institution_id and l.curriculum is null;
update subjects s set offered_in = (
  select array_agg(distinct case st when 'secondary' then '844' when 'tertiary' then case i.institution_type when 'university' then 'university' else 'tvet' end else 'cbe' end || ':' || st) from unnest(s.stages) st)
from institutions i where i.id = s.institution_id and s.offered_in = '{}' and cardinality(s.stages) > 0;
