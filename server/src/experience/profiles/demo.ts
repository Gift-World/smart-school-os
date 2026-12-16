import type { Tx } from '../../core/db/client.js';

/**
 * Filled-in profiles for the sample schools, so Connect and profile pages show what a good one looks
 * like. Only sample people (….test emails at demo schools), and only where nothing is written yet.
 */
interface Demo { email: string; line: string; about: string; jobs: [string, string, number, number | null][]; quals: [string, string, number][]; wins: [string, number][]; skills: string[] }
export const DEMO_PROFILES: Demo[] = [
  { email: 'head@elimubora.test', line: 'Small school, big ideas', about: 'Opening Grade 9 next year. Always keen to learn from other heads.\n\nI enjoy helping new teachers settle in, and I am happy to share how we plan a new grade.', jobs: [['Headteacher', 'Elimu Bora Academy', 2019, null], ['Deputy headteacher', 'Elimu Bora Academy', 2014, 2019]], quals: [['Master of Education, Leadership', 'Kenyatta University', 2017], ['Bachelor of Education', 'Moi University', 2008]], wins: [['Opened our Junior School wing', 2023]], skills: ['School planning', 'Mentoring', 'Junior School'] },
  { email: 'principal@hekima.test', line: 'Every child reads by Grade 3', about: 'I lead a primary school where reading comes first. Ask me about our morning reading hour and our parent reading club.', jobs: [['Headteacher', 'Hekima Primary School', 2018, null], ['Senior teacher', 'Hekima Primary School', 2011, 2018]], quals: [['Bachelor of Education, Primary', 'Maasai Mara University', 2012]], wins: [['Reading club grew to 60 families', 2025]], skills: ['Early reading', 'Parent groups', 'CBE'] },
  { email: 'principal@imara.test', line: 'Helping learners choose the right pathway', about: 'We moved to the three senior school pathways early. I can share our subject choice forms and how we talk to parents about them.', jobs: [['Principal', 'Imara Senior School', 2017, null], ['Head of Sciences', 'Imara Senior School', 2009, 2017]], quals: [['Master of Education', 'University of Nairobi', 2014], ['Bachelor of Education, Science', 'Egerton University', 2005]], wins: [['Hosted the county science fair', 2025]], skills: ['Pathways', 'Science fairs', 'Career days'] },
  { email: 'principal@kisima.test', line: 'Steady work, every day', about: 'I have led our last KCSE classes and our move to CBE side by side. Happy to compare notes on staffing both.', jobs: [['Principal', 'Kisima Secondary School', 2016, null]], quals: [['Bachelor of Education, Arts', 'Kenyatta University', 2003]], wins: [['Inter-house athletics trophy', 2024]], skills: ['8-4-4', 'Moving to CBE', 'Athletics'] },
  { email: 'principal@mlima.test', line: 'Skills that earn a living', about: 'Our trainees spend a term in real workshops. Ask me how we find employers and keep them.', jobs: [['Principal', 'Mlima Technical and Vocational College', 2018, null]], quals: [['Master of Technology Education', 'University of Eldoret', 2015]], wins: [['40 local workshops now take our trainees', 2025]], skills: ['Industry placement', 'CBET', 'Apprenticeships'] },
  { email: 'principal@kilele.test', line: 'Open doors to research', about: 'We run open days for Grade 12 learners. I am glad to send lecturers to speak at schools.', jobs: [['Vice-Chancellor', 'Kilele University', 2020, null]], quals: [['PhD, Education', 'University of Nairobi', 2009]], wins: [['First open day for Senior School', 2025]], skills: ['Research', 'Open days', 'Scholarships'] },
  { email: 'teacher@hekima.test', line: 'Learning through play and song', about: 'I teach younger grades and make most of my own charts and counting games. I share them freely.', jobs: [['Class teacher', 'Hekima Primary School', 2016, null]], quals: [['Primary Teacher Certificate', 'Thogoto Teachers College', 2013]], wins: [['Best classroom display', 2025]], skills: ['Counting games', 'Music', 'Phonics'] },
  { email: 'agnes.simiyu@hekima.test', line: 'Science you can touch', about: 'We grow vegetables and measure them in class. Ask me for the kitchen garden lesson plans.', jobs: [['Teacher', 'Hekima Primary School', 2015, null]], quals: [['Diploma in Primary Education', 'Kibabii Diploma College', 2012]], wins: [['School garden feeds 80 learners', 2025]], skills: ['Kitchen garden', 'Young scientists', 'Agriculture'] },
  { email: 'teacher@imara.test', line: 'Maths for everyone, not just the few', about: 'I run a Saturday maths clinic for learners who are behind. Happy to swap past papers and marking guides.', jobs: [['Teacher', 'Imara Senior School', 2015, null], ['Teacher', 'Machakos Boys', 2011, 2015]], quals: [['Bachelor of Education, Mathematics', 'Moi University', 2010]], wins: [['Maths clinic: 35 learners moved up', 2025]], skills: ['Maths clinic', 'Setting papers', 'Chess club'] },
  { email: 'sarah.kosgei@imara.test', line: 'Curious minds ask better questions', about: 'I coach our science fair team. I can share low-cost practicals that work without a full lab.', jobs: [['Teacher', 'Imara Senior School', 2014, null]], quals: [['Bachelor of Science, Education', 'Egerton University', 2011]], wins: [['County science fair, second place', 2025]], skills: ['Low-cost practicals', 'Science fair', 'First aid'] },
  { email: 'teacher@kisima.test', line: 'Good writing starts with good reading', about: 'I run the debate club and the school magazine. Looking for schools to debate with next term.', jobs: [['Teacher', 'Kisima Secondary School', 2013, null]], quals: [['Bachelor of Education, Arts', 'Maseno University', 2011]], wins: [['Regional debate finalists', 2025]], skills: ['Debate', 'School magazine', 'Set books'] },
  { email: 'gerald.kirimi@kisima.test', line: 'Break it down, then build it up', about: 'I make short practice sheets for hard topics. Tell me the topic and I will send what I have.', jobs: [['Teacher', 'Kisima Secondary School', 2012, null]], quals: [['Bachelor of Education, Science', 'Chuka University', 2010]], wins: [['Robotics club started', 2024]], skills: ['Practice sheets', 'Robotics club', 'Football'] },
  { email: 'teacher@mlima.test', line: 'From the classroom to the workshop', about: 'I train young people for their first job. I welcome school visits to our workshops.', jobs: [['Trainer', 'Mlima Technical and Vocational College', 2017, null]], quals: [['Higher Diploma', 'Technical University of Kenya', 2014]], wins: [['All 2024 trainees placed', 2024]], skills: ['Workshop safety', 'Career talks', 'Networking labs'] },
  { email: 'samuel.njenga@mlima.test', line: 'Safe hands, steady work', about: 'I teach electrical work and help nearby schools check their solar systems.', jobs: [['Trainer', 'Mlima Technical and Vocational College', 2014, null]], quals: [['Diploma in Electrical Engineering', 'Kenya Polytechnic', 2008]], wins: [['Solar lights for three schools', 2025]], skills: ['Solar', 'Electrical safety'] },
  { email: 'teacher@kilele.test', line: 'Code is a way of thinking', about: 'I teach programming and run a free holiday coding camp for high school learners.', jobs: [['Lecturer', 'Kilele University', 2018, null]], quals: [['Master of Science, Computing', 'JKUAT', 2016]], wins: [['Holiday coding camp: 120 learners', 2025]], skills: ['Coding camp', 'Python', 'Robotics'] },
  { email: 'agnes.wambua@kilele.test', line: 'Numbers tell stories', about: 'I research how learners meet statistics for the first time, and I like working with high school teachers.', jobs: [['Lecturer', 'Kilele University', 2015, null]], quals: [['PhD, Mathematics', 'University of Nairobi', 2014]], wins: [['Maths talk series for schools', 2025]], skills: ['Statistics', 'Maths talks', 'Research'] },
];

const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;
/** One statement with no parameters, so the same text also works pasted into a SQL editor. */
export const demoProfilesSql = () => `insert into staff_profiles (user_id, headline, about, experience, qualifications, achievements, skills, visible_to_schools)
select u.id, d.line, d.about, d.jobs::jsonb, d.quals::jsonb, d.wins::jsonb, d.skills, true
from (values
${DEMO_PROFILES.map(
  (d) =>
    `  (${[
      lit(d.email), lit(d.line), lit(d.about),
      lit(JSON.stringify(d.jobs.map(([role, place, from, to]) => ({ role, place, from, to })))),
      lit(JSON.stringify(d.quals.map(([title, place, year]) => ({ title, place, year })))),
      lit(JSON.stringify(d.wins.map(([title, year]) => ({ title, year })))),
      `array[${d.skills.map(lit).join(', ')}]::text[]`,
    ].join(', ')})`,
).join(',\n')}
) as d(email, line, about, jobs, quals, wins, skills)
join users u on lower(u.email) = d.email
where exists (select 1 from school_people s join institutions i on i.id = s.institution_id where s.user_id = u.id and i.is_demo)
on conflict (user_id) do update set headline = excluded.headline, about = excluded.about, experience = excluded.experience, qualifications = excluded.qualifications,
  achievements = excluded.achievements, skills = excluded.skills, visible_to_schools = true, updated_at = now()
where staff_profiles.qualifications = '[]'::jsonb and staff_profiles.experience = '[]'::jsonb`;

export const seedDemoProfiles = (tx: Tx) => tx.query(demoProfilesSql());
