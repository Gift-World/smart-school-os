import type { DemoSeed } from '../../core/db/seed-context.js';

/**
 * Demo departments: each has its learning areas and a head, some teachers belong to two, and a few
 * people have filled in their profile. Uses no random numbers, so other demo data stays the same.
 */
export const seedDepartments: DemoSeed = async (tx, ctx) => {
  await tx.query('select eduos_default_department_subjects($1)', [ctx.institutionId]);
  const departments = (
    await tx.query<{ id: string; name: string; staff: string[] | null }>(
      `select d.id, d.name, (select array_agg(s.id order by s.user_id is not distinct from $2, s.user_id is null, s.staff_no) from department_members m join staff s on s.id = m.staff_id where m.department_id = d.id and s.is_teaching) as staff
       from departments d where d.institution_id = $1 and d.name !~* 'admin|registry|finance' order by d.name`,
      [ctx.institutionId, ctx.users.teacher], // the demo teacher stays an ordinary teacher
    )
  ).rows;
  for (const d of departments) if (d.staff?.length) await tx.query(`update department_members set role = 'head' where department_id = $1 and staff_id = $2`, [d.id, d.staff[0]]);

  if (ctx.type !== 'comprehensive') return;
  const staff = async (like: string) => (await tx.query<{ id: string; userId: string | null }>(`select id, user_id as "userId" from staff where institution_id = $1 and full_name like $2 limit 1`, [ctx.institutionId, like])).rows[0];
  const dep = (re: RegExp) => departments.find((d) => re.test(d.name))?.id;
  const [caroline, rose, samuel] = [await staff('Caroline%'), await staff('Rose%'), await staff('Samuel Mutua%')];
  for (const [who, where] of [[caroline, dep(/^Math/)], [rose, dep(/^Human/)], [samuel, dep(/^Creative/)]] as const)
    if (who && where) await tx.query(`insert into department_members (institution_id, department_id, staff_id) values ($1,$2,$3) on conflict do nothing`, [ctx.institutionId, where, who.id]);
  if (caroline)
    await tx.query(`insert into staff_titles (institution_id, staff_id, title, status, asked_by, decided_by, decided_at) values ($1,$2,'Director of Studies','confirmed',$3,$4,now()), ($1,$5,'Games Captain','asked',$6,null,null)`, [
      ctx.institutionId, caroline.id, caroline.userId, ctx.users.principal, rose?.id ?? caroline.id, rose?.userId ?? null,
    ]);

  const profile = (userId: string | null | undefined, headline: string, about: string, q: unknown[], e: unknown[], a: unknown[], skills: string[], visible = true) =>
    userId &&
    tx.query(
      `insert into staff_profiles (user_id, headline, about, qualifications, experience, achievements, skills, visible_to_schools) values ($1,$2,$3,$4::jsonb,$5::jsonb,$6::jsonb,$7,$8)
       on conflict (user_id) do update set headline = excluded.headline, about = excluded.about, qualifications = excluded.qualifications, experience = excluded.experience, achievements = excluded.achievements, skills = excluded.skills, visible_to_schools = excluded.visible_to_schools`,
      [userId, headline, about, JSON.stringify(q), JSON.stringify(e), JSON.stringify(a), skills, visible],
    );
  await profile(
    ctx.users.teacher, 'I help children fall in love with reading',
    'I have taught English for eleven years. I run the Wednesday reading hour and love swapping storybooks and lesson ideas with other schools.',
    [{ title: 'Bachelor of Education (English and Literature)', place: 'Kenyatta University', year: 2014 }, { title: 'CBE facilitator training', place: 'KICD', year: 2023 }],
    [{ role: 'English teacher', place: 'Mwangaza Comprehensive School', from: 2019, to: null }, { role: 'English teacher', place: 'Ngong Township Primary', from: 2015, to: 2018 }],
    [{ title: 'County storytelling festival, first place with Grade 6', year: 2025 }],
    ['Early reading', 'Storytelling', 'Drama club'],
  );
  await profile(
    caroline?.userId, 'Science is best learnt with your hands',
    'I look after the timetable, lesson planning and our science lab. Ask me about running practicals with little equipment.',
    [{ title: 'Bachelor of Education (Science)', place: 'Moi University', year: 2012 }],
    [{ role: 'Science teacher', place: 'Mwangaza Comprehensive School', from: 2017, to: null }],
    [{ title: 'Kenya Science and Engineering Fair, national finalist coach', year: 2024 }],
    ['Practicals', 'Timetabling', 'Science fair'],
  );
  await profile(
    ctx.users.principal, 'Every learner known by name',
    'Happy to share how we run Junior School science and our weekly reading hour.',
    [{ title: 'Master of Education (Leadership)', place: 'University of Nairobi', year: 2016 }], [], [], ['School leadership', 'Junior School'],
  );
};
