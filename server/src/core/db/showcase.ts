import type { DemoContext, DemoSeed } from './seed-context.js';
import type { Tx } from './client.js';
import { addDays } from '../lib/time.js';
import { SAMPLE_RECEIPTS } from '../../operations/finance/sample-receipts.js';
import { addPaper } from '../../operations/papers/seed.js';
import { question, section, type Item } from '../../operations/papers/content.js';
import { directKey } from '../../experience/chat/service.js';

/**
 * Extra demo data so every sample school has something to see in every part of the app: support,
 * scholarships, jobs, recognition, receipts, exam papers and chat. All people and sponsors are made
 * up and nothing is random. Skipped in tests, which count the smaller, fixed demo data.
 */
type Need = { title: string; story: string; kind: string; unit?: string; needed: number; days: number; deadline: number; got?: number };
type Job = { title: string; teaching: boolean; subjects?: string[]; type: string; about: string; req: string[]; tsc?: boolean; pay: string; deadline: number; people: string[] };
type Offer = { title: string; sponsor: string; kind: string; who: string; value: string; places: number; req: string[] };
interface Pack {
  needs: Need[];
  learner?: Need;
  offers: Offer[];
  jobs: Job[];
  paper: { subject: RegExp; title: string; items: Item[]; target: number };
}

const tsc = ['TSC number', 'Certificate of good conduct'];
const maths: Item[] = [
  section('SECTION A', 'Answer all the questions. Show your working.'),
  question('short', { text: 'Simplify 3x + 5 − x + 7.', marks: 2, lines: 2, answer: '2x + 12 (2).' }),
  question('mcq', { text: 'What is 25% of 480?', options: ['100', '120', '125', '140'], correct: 1, columns: 4 }),
  question('short', { text: 'A trader buys a bag for KSh 800 and sells it for KSh 1,000. Find the percentage profit.', marks: 3, lines: 3, answer: 'Profit 200 (1). 200 ÷ 800 × 100 (1) = 25% (1).' }),
  question('short', { text: 'A rectangular garden is 12 m long and 9 m wide. Find its area.', marks: 2, lines: 2, answer: '12 × 9 (1) = 108 square metres (1).' }),
];
const english: Item[] = [
  section('SECTION A', 'Answer all the questions in the spaces given.'),
  question('mcq', { text: 'Which word is spelt correctly?', options: ['Recieve', 'Receive', 'Receeve', 'Receve'], correct: 1, columns: 4 }),
  question('short', { text: 'Write the plural of each word: [b]child[/b], [b]leaf[/b], [b]box[/b], [b]man[/b].', marks: 4, lines: 2, answer: 'Children, leaves, boxes, men.' }),
  question('blanks', { text: 'The cat sat ____ the table, in the shade.', marks: 1, answer: 'under' }),
  question('long', { text: 'Write about your favourite day at school. Write five sentences.', marks: 5, lines: 10, answer: 'One mark for each clear sentence.' }),
];
const networks: Item[] = [
  section('SECTION A', 'Answer all the questions.'),
  question('mcq', { text: 'Which device joins computers in one local network?', options: ['Switch', 'Monitor', 'Scanner', 'Printer'], correct: 0, columns: 4 }),
  question('short', { text: 'State two differences between a LAN and a WAN.', marks: 4, lines: 4, answer: 'Area covered (2). Who owns it, or speed (2).' }),
  question('short', { text: 'List the tools needed to fit an RJ45 connector.', marks: 3, lines: 3, answer: 'Crimping tool, cable stripper, cable tester.' }),
];
const structures: Item[] = [
  section('SECTION A', 'Answer all the questions.'),
  question('mcq', { text: 'Which structure works on a last in, first out basis?', options: ['Queue', 'Stack', 'Tree', 'Graph'], correct: 1, columns: 4 }),
  question('short', { text: 'Explain the difference between an array and a linked list.', marks: 4, lines: 5, answer: 'Memory layout (2). Cost of access and of insertion (2).' }),
  question('long', { text: 'Describe how binary search works and state its time complexity.', marks: 6, lines: 10, answer: 'Sorted input (1), compare with the middle (2), halve the range (2), O(log n) (1).' }),
];

const PACKS: Partial<Record<DemoContext['type'], Pack>> = {
  primary: {
    needs: [{ kind: 'meals', title: 'Lunch for 60 learners next term', story: 'Many of our youngest learners come to school without breakfast. One plate of lunch keeps a child in class all day.', unit: 'lunches', needed: 3600, days: 9, deadline: 50, got: 900 }],
    learner: { kind: 'shoes', title: 'School shoes and a warm sweater', story: 'This learner walks a long way to school and is never late. Shoes and a sweater would help a lot in the cold months.', needed: 3500, days: 4, deadline: 25 },
    offers: [{ title: 'Books for Bright Minds (sample)', sponsor: 'Rift Readers Club (sample)', kind: 'ngo', who: 'Learners in Grades 4 to 6 who love reading and cannot buy books.', value: 'All storybooks and revision books for one year', places: 10, req: ['A letter from the class teacher', 'The family agrees'] }],
    jobs: [
      { title: 'Pre-primary teacher (PP1 and PP2)', teaching: true, subjects: ['Language Activities', 'Creative Activities'], type: 'bom', about: 'You will teach our youngest learners through play, song and stories. Small classes and a kind team.', req: ['Diploma in Early Childhood Education', ...tsc], tsc: true, pay: 'KSh 22,000 a month', deadline: 20, people: ['Sample Applicant Eunice', 'Sample Applicant Farida'] },
      { title: 'School cleaner', teaching: false, type: 'casual', about: 'Keep classrooms and wash rooms clean, Monday to Friday, 7 am to 3 pm.', req: ['Certificate of good conduct'], pay: 'KSh 700 a day', deadline: 10, people: ['Sample Applicant Gitonga'] },
    ],
    paper: { subject: /^English$/, title: 'End of term English paper', items: english, target: 11 },
  },
  senior: {
    needs: [{ kind: 'equipment', title: 'Twelve microscopes for the STEM lab', story: 'Our Grade 10 to 12 learners share three microscopes. Twelve more would let every group do its own practical.', unit: 'microscopes', needed: 12, days: 11, deadline: 70, got: 4 }],
    learner: { kind: 'fees', title: 'Boarding fees for one term', story: 'This learner works hard and hopes to study medicine one day. Help with boarding fees would keep them in school.', needed: 22000, days: 5, deadline: 40 },
    offers: [
      { title: 'Girls in STEM scholarship (sample)', sponsor: 'Highland Engineers (sample)', kind: 'company', who: 'Girls in Grade 10 or 11 taking the STEM pathway who need help with fees.', value: 'Full fees until Grade 12, and a mentor', places: 5, req: ['Last two report cards', 'A letter from the school', 'The family agrees'] },
      { title: 'Athletics bursary (sample)', sponsor: 'Highland Runners Trust (sample)', kind: 'ngo', who: 'Learners who run for their school and need help with fees.', value: 'KSh 30,000 a year', places: 8, req: ['A letter from the games teacher', 'Good class attendance'] },
    ],
    jobs: [
      { title: 'Physics and Computer Science teacher', teaching: true, subjects: ['Physics', 'Computer Science'], type: 'bom', about: 'You will teach Grades 10 to 12 in the STEM pathway and guide the robotics club.', req: ['Bachelor of Education (Science)', ...tsc], tsc: true, pay: 'KSh 42,000 a month', deadline: 24, people: ['Sample Applicant Hassan', 'Sample Applicant Irene'] },
      { title: 'Boarding matron', teaching: false, type: 'contract', about: 'Look after the girls’ house in the evenings and at weekends. A room is provided.', req: ['Certificate of good conduct', 'First aid training', '2 years in a boarding school'], pay: 'KSh 26,000 a month and a room', deadline: 15, people: ['Sample Applicant Jane'] },
    ],
    paper: { subject: /English/, title: 'Grade 10 opening test', items: english, target: 11 },
  },
  secondary: {
    needs: [{ kind: 'books', title: 'KCSE revision books for Form 4', story: 'One revision book is shared by four students. New sets would help the whole class prepare for KCSE.', unit: 'books', needed: 120, days: 8, deadline: 35, got: 45 }],
    learner: { kind: 'sanitary_towels', title: 'Sanitary towels for one year', story: 'No girl should miss class for this reason. A small monthly pack keeps this learner in school every day.', needed: 2400, days: 2, deadline: 20 },
    offers: [{ title: 'Form 4 finishers bursary (sample)', sponsor: 'Kisima Old Students (sample)', kind: 'alumni', who: 'Form 3 and Form 4 students at risk of leaving school because of fees.', value: 'KSh 25,000 towards fees', places: 6, req: ['A fee statement', 'A letter from the principal', 'The family agrees'] }],
    jobs: [
      { title: 'Mathematics and Chemistry teacher', teaching: true, subjects: ['Mathematics', 'Chemistry'], type: 'bom', about: 'You will teach Form 3 and Form 4 and help run Saturday revision.', req: ['Bachelor of Education (Science)', ...tsc], tsc: true, pay: 'KSh 38,000 a month', deadline: 16, people: ['Sample Applicant Kevin', 'Sample Applicant Lucy'] },
      { title: 'Laboratory technician', teaching: false, type: 'permanent', about: 'Prepare practicals for Biology, Chemistry and Physics and keep the store in order.', req: ['Diploma in Laboratory Technology', 'Certificate of good conduct'], pay: 'KSh 30,000 a month', deadline: 21, people: ['Sample Applicant Mutuma'] },
    ],
    paper: { subject: /^Mathematics$/, title: 'Mathematics CAT 2', items: maths, target: 8 },
  },
  tvet: {
    needs: [{ kind: 'equipment', title: 'Tool kits for the electrical workshop', story: 'Each kit lets two trainees practise house wiring at the same time. Good tools lead straight to jobs.', unit: 'tool kits', needed: 20, days: 10, deadline: 60, got: 7 }],
    offers: [{ title: 'Skills for Work sponsorship (sample)', sponsor: 'Mlima Road Builders (sample)', kind: 'company', who: 'Trainees in plumbing or electrical courses who come from families with low income.', value: 'Full course fees and a paid attachment', places: 12, req: ['KCSE result slip', 'A short letter about yourself', 'ID or birth certificate'] }],
    jobs: [
      { title: 'Plumbing trainer', teaching: true, subjects: ['Plumbing Technology', 'Pipe Fitting & Installation'], type: 'contract', about: 'Train Level 5 classes in the workshop and visit trainees on attachment.', req: ['Diploma in Plumbing or higher', 'TVETA registration', '3 years of site work'], pay: 'KSh 45,000 a month', deadline: 22, people: ['Sample Applicant Nderitu', 'Sample Applicant Otieno'] },
      { title: 'Industrial liaison assistant', teaching: false, type: 'intern', about: 'Help trainees find attachment places and keep the records up to date.', req: ['Diploma in Business or ICT', 'Good phone manners'], pay: 'KSh 18,000 a month', deadline: 14, people: ['Sample Applicant Purity'] },
    ],
    paper: { subject: /Networking/, title: 'Computer Networking CAT 1', items: networks, target: 8 },
  },
  university: {
    needs: [{ kind: 'equipment', title: 'Laptops for the lending library', story: 'Students who do not own a laptop borrow one for a week. Every extra laptop helps about thirty students a year.', unit: 'laptops', needed: 30, days: 13, deadline: 90, got: 11 }],
    offers: [
      { title: 'Women in Computing scholarship (sample)', sponsor: 'Savannah Software (sample)', kind: 'company', who: 'Women in any year of a computing degree who need help with fees.', value: 'Full tuition for one year and a holiday internship', places: 4, req: ['Transcript', 'A one-page letter', 'One referee'] },
      { title: 'Student hardship fund (sample)', sponsor: 'Kilele University (sample)', kind: 'school', who: 'Registered students facing a sudden family problem.', value: 'Up to KSh 40,000 in a year', places: 25, req: ['A letter from the Dean of Students'] },
    ],
    jobs: [
      { title: 'Assistant Lecturer, Computer Science', teaching: true, subjects: ['Operating Systems', 'Computer Networks'], type: 'contract', about: 'Teach two units each semester and supervise final year projects.', req: ['Master’s degree in Computer Science', 'One published paper', '2 years of teaching'], pay: 'University scale', deadline: 30, people: ['Sample Applicant Rehema', 'Sample Applicant Simiyu'] },
      { title: 'Library assistant, evening shift', teaching: false, type: 'part_time', about: 'Help students find books and close the library at 10 pm, four evenings a week.', req: ['Certificate in Library Studies'], pay: 'KSh 800 an evening', deadline: 12, people: ['Sample Applicant Tabitha'] },
    ],
    paper: { subject: /Data Structures/, title: 'Continuous assessment test 1', items: structures, target: 11 },
  },
};

async function support(tx: Tx, ctx: DemoContext, pack: Pack) {
  const at = ctx.institutionId;
  const by = ctx.users.principal;
  const day = (n: number) => addDays(ctx.today, n);
  const id = async (sql: string, p: unknown[]) => (await tx.query<{ id: string }>(sql, p)).rows[0].id;
  let no = 0;
  const tag = (p: string) => `${p}-SAMPLE${++no}`;

  for (const n of pack.needs) {
    const need = await id(
      `insert into support_needs (institution_id, scope, kind, title, story, unit, needed, deadline, status, created_by, published_at, created_at)
       values ($1,'school',$2,$3,$4,$5,$6,$7,'open',$8, now() - make_interval(days => $9::int), now() - make_interval(days => $9::int)) returning id`,
      [at, n.kind, n.title, n.story, n.unit ?? 'KES', n.needed, day(n.deadline), by, n.days],
    );
    const pledge = (name: string, phone: string, amount: number, status: string, message: string, ago: number) =>
      id(
        `insert into support_pledges (institution_id, need_id, reference, name, phone, amount, message, status, created_at) values ($1,$2,$3,$4,$5,$6,$7,$8, now() - make_interval(days => $9::int)) returning id`,
        [at, need, tag('SP'), name, phone, amount, message, status, ago],
      );
    if (n.got) {
      const p = await pledge('Demo Alumni Group', '+254700000111', n.got, 'contacted', 'With love from the old students.', n.days - 1);
      await tx.query(`insert into support_receipts (institution_id, need_id, pledge_id, amount, received_on, recorded_by) values ($1,$2,$3,$4,$5,$6)`, [at, need, p, n.got, day(-n.days + 2), ctx.users.bursar]);
    }
    await pledge('Demo Wellwisher', '+254700000112', Math.ceil(n.needed / 10), 'new', 'Please call me after 5 pm.', 1);
  }

  const l = pack.learner;
  const who = l
    ? (
        await tx.query<{ id: string; stage: string; guardian: string; relationship: string }>(
          `select s.id, lv.stage, g.full_name as guardian, g.relationship from students s join classes c on c.id = s.class_id join levels lv on lv.id = c.level_id
             join student_guardians sg on sg.student_id = s.id and sg.is_primary join guardians g on g.id = sg.guardian_id
           where s.institution_id = $1 and s.status = 'active' and not (s.id = any($2::uuid[])) and ($3 = false or s.gender = 'female') order by s.admission_no offset 3 limit 1`,
          [at, ctx.parentChildren, l.kind === 'sanitary_towels'],
        )
      ).rows[0]
    : undefined;
  if (l && who) {
    const band = (await tx.query<{ name: string }>(`select name from levels where institution_id = $1 and stage = $2 order by sort_order`, [at, who.stage])).rows.map((x) => x.name);
    await tx.query(
      `insert into support_needs (institution_id, scope, kind, student_id, who_band, title, story, unit, needed, deadline, status, consent_by, consent_relationship, consent_method, consent_on, consent_recorded_by, consent_recorded_at, created_by, published_at, created_at)
       values ($1,'learner',$2,$3,$4,$5,$6,'KES',$7,$8,'open',$9,$10,'signed_form',$11,$12, now(), $12, now() - make_interval(days => $13::int), now() - make_interval(days => $13::int))`,
      [at, l.kind, who.id, `${band[0]} – ${band[band.length - 1]}`, l.title, l.story, l.needed, day(l.deadline), who.guardian, who.relationship, day(-l.days - 1), ctx.users.deputy, l.days],
    );
  }

  for (const [i, o] of pack.offers.entries())
    await tx.query(
      `insert into support_offers (institution_id, title, sponsor_name, sponsor_kind, who_can_get, value, places, requirements, deadline, status, published_at, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'open', now() - make_interval(days => $10::int), $11)`,
      [at, o.title, o.sponsor, o.kind, o.who, o.value, o.places, o.req, day(30 + i * 15), 3 + i * 4, by],
    );

  for (const [i, j] of pack.jobs.entries()) {
    const job = await id(
      `insert into job_openings (institution_id, title, is_teaching, subjects, employment_type, about, requirements, ask_tsc, pay, starts_on, deadline, places, status, published_at, created_by, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,1,'open', now() - make_interval(days => $12::int), $13, now() - make_interval(days => $12::int)) returning id`,
      [at, j.title, j.teaching, j.subjects ?? [], j.type, j.about, j.req, !!j.tsc, j.pay, day(j.deadline + 14), day(j.deadline), 2 + i * 3, by],
    );
    for (const [k, name] of j.people.entries())
      await tx.query(
        `insert into job_applications (institution_id, job_id, reference, name, phone, email, tsc_no, meets, note, stage, created_at, stage_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, now() - interval '1 day', now() - interval '1 day')`,
        [at, job, tag('JB'), name, `+2547000003${i}${k}`, `sample${i}${k}@example.test`, j.tsc ? `00000${k + 3}` : null, k === 0 ? j.req : j.req.slice(0, 1), 'I would be glad to join your team.', k === 0 ? 'shortlist' : 'new'],
      );
  }
}

async function recognition(tx: Tx, ctx: DemoContext) {
  const tertiary = ['tvet', 'college', 'university'].includes(ctx.type);
  const dep = (await tx.query<{ id: string }>(`select id from departments where institution_id = $1 and name !~* 'admin|registry|finance' order by name limit 1`, [ctx.institutionId])).rows[0];
  const learner = ctx.parentChildren[0] ?? ctx.students[0]?.id;
  const add = async (kind: string, col: string, ref: string | undefined, title: string, reason: string, families: boolean, days: number) => {
    if (!ref) return;
    await tx.query(
      `insert into recognitions (institution_id, kind, ${col}, period_id, title, reason, show_families, published_by, created_at) values ($1,$2,$3,$4,$5,$6,$7,$8, now() - make_interval(days => $9::int))`,
      [ctx.institutionId, kind, ref, ctx.periodId, title, reason, families, ctx.users.principal, days],
    );
  };
  await add('teacher', 'staff_id', ctx.teachers[0]?.id, 'Moved a whole class forward', 'Gave extra help at lunch time, and the class improved this term. Thank you for your patience.', true, 3);
  await add('class', 'class_id', ctx.classes[0]?.id, 'Best attendance this month', 'Almost everyone came every day. Well done to the whole class.', true, 6);
  await add('department', 'department_id', dep?.id, 'Marks entered on time', 'Every mark was in before the closing date. This helped the whole team.', false, 9);
  await add('learner', 'student_id', learner, tertiary ? 'Biggest step forward this semester' : 'Biggest step forward this term', 'Asked questions, did every task and kept going when it was hard.', true, 2);
}

async function receipts(tx: Tx, ctx: DemoContext) {
  const who = (role: 'driver' | 'cook') => ctx.support[role]?.userId ?? ctx.users.teacher;
  const reg = (await tx.query<{ r: string }>(`select reg_no as r from transport_vehicles where institution_id = $1 and active order by reg_no limit 1`, [ctx.institutionId])).rows[0]?.r ?? null;
  type R = { by: string; pic: keyof typeof SAMPLE_RECEIPTS; category: string; payee: string; amount: number; no: string; ago: number; from: string; note: string; status: string; ask?: string; reg?: string | null; litres?: number };
  const add = (o: R) =>
    tx.query(
      `insert into expense_claims (institution_id, claimed_by, status, image, image_hash, category, payee, amount, spent_on, receipt_no, paid_from, method, vehicle_reg, litres, note, staff_note, submitted_at, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'mpesa',$12,$13,$14,$15, now() - make_interval(days => $16::int), now() - make_interval(days => $16::int))`,
      [ctx.institutionId, o.by, o.status, SAMPLE_RECEIPTS[o.pic], `sample-${o.pic}`, o.category, o.payee, o.amount, addDays(ctx.today, -o.ago), o.no, o.from, o.reg ?? null, o.litres ?? null, o.note, o.ask ?? null, o.ago],
    );
  await add({ by: who('driver'), pic: 'fuel', category: 'Transport & fuel', payee: 'Sample Fuel Station', amount: 6800, no: 'FS-20418', ago: 1, from: 'school', note: ctx.type === 'university' ? 'Diesel for the generator' : 'Diesel for the bus', status: 'pending', reg, litres: 40 });
  await add({ by: who('cook'), pic: 'food', category: 'Food & catering', payee: 'Sample Grocers', amount: 9400, no: 'GR-1182', ago: 2, from: 'school', note: 'Vegetables for the week', status: 'pending' });
  await add({ by: ctx.users.teacher, pic: 'books', category: 'Stationery & printing', payee: 'Sample Stationers', amount: 4450, no: 'ST-0977', ago: 3, from: 'own', note: 'Paper for the end of term tests', status: 'needs_info', ask: 'Which department is this paper for?' });
}

async function papers(tx: Tx, ctx: DemoContext, p: Pack['paper']) {
  const rows = (
    await tx.query<{ staffId: string; by: string; subject: string }>(
      `select distinct st.id as "staffId", st.user_id as by, s.name as subject, st.staff_no from class_subjects cs join staff st on st.id = cs.teacher_id join subjects s on s.id = cs.subject_id
       where cs.institution_id = $1 and st.user_id is not null order by st.staff_no, s.name`,
      [ctx.institutionId],
    )
  ).rows;
  const r = rows.find((x) => p.subject.test(x.subject));
  if (!r) return;
  await addPaper(tx, ctx, { ...r, title: p.title, items: p.items, target: p.target, time: '1 hour', status: 'submitted' });
  await addPaper(tx, ctx, { ...r, title: 'Short test (still writing)', items: p.items.slice(0, 2), target: 10, time: '30 minutes', status: 'draft', dueOn: addDays(ctx.today, 6) });
}

async function chat(tx: Tx, ctx: DemoContext) {
  const { principal, deputy, teacher } = ctx.users;
  const all = (await tx.query<{ id: string }>(`select distinct user_id as id from staff where institution_id = $1 and user_id is not null and status <> 'exited'`, [ctx.institutionId])).rows.map((r) => r.id);
  const thread = async (kind: string, title: string | null, about: string | null, by: string, members: string[], messages: [string, string, number][]) => {
    const last = Math.min(...messages.map((m) => m[2]));
    const tid = (
      await tx.query<{ id: string }>(
        `insert into chat_threads (kind, title, about, institution_id, created_by, direct_key, open_to_ask, created_at, last_message_at) values ($1,$2,$3,$4,$5,$6,$7, now() - interval '20 days', now() - make_interval(mins => $8::int)) returning id`,
        [kind, title, about, ctx.institutionId, by, kind === 'direct' ? directKey(members[0], members[1]) : null, kind === 'group', last],
      )
    ).rows[0].id;
    for (const u of new Set(members))
      await tx.query(
        `insert into chat_members (thread_id, institution_id, user_id, role, joined_at, last_read_at, last_delivered_at) values ($1,$2,$3,$4, now() - interval '20 days', now() - make_interval(mins => $5::int), now() - make_interval(mins => $5::int))`,
        [tid, ctx.institutionId, u, kind !== 'direct' && u === by ? 'admin' : 'member', u === teacher ? last + 1 : Math.max(0, last - 1)],
      );
    for (const [who, text, ago] of messages)
      await tx.query(`insert into chat_messages (thread_id, institution_id, user_id, body, created_at, changed_at) values ($1,$2,$3,$4, now() - make_interval(mins => $5::int), now() - make_interval(mins => $5::int))`, [tid, ctx.institutionId, who, text, ago]);
  };
  await thread('direct', null, null, principal, [principal, teacher], [
    [principal, 'Good morning. How is your class doing this week?', 300],
    [teacher, 'Good morning. Very well. Everyone handed in their work on time.', 290],
    [principal, 'That is good news. Please tell them well done from me.', 120],
  ]);
  await thread('group', 'Exam committee', 'Planning end of term exams', deputy, [deputy, principal, teacher], [
    [deputy, 'Papers are due on Friday. Please send yours through Exam papers.', 500],
    [teacher, 'Mine is ready. I have sent it for approval.', 480],
    [deputy, 'Thank you. I will look at it today.', 90],
  ]);
  await thread('channel', 'Staff notices', 'Short notices from the office. Only leaders write here.', principal, all, [
    [principal, 'Staff meeting on Thursday at 3:30 pm. It will take 40 minutes.', 2900],
    [principal, 'Please send your receipts before closing day, so they can be paid back in time.', 200],
  ]);
}

export const seedShowcase: DemoSeed = async (tx, ctx) => {
  if (process.env.NODE_ENV === 'test' && !process.env.DEMO_SHOWCASE) return;
  const have = async (t: string) => !!(await tx.query<{ t: string | null }>('select to_regclass($1)::text as t', [t])).rows[0]?.t;
  const pack = PACKS[ctx.type];
  if (pack && (await have('opportunity_reports'))) await support(tx, ctx, pack);
  if (await have('recognitions')) await recognition(tx, ctx);
  if (await have('expense_claims')) await receipts(tx, ctx);
  if (pack && (await have('exam_paper_opens'))) await papers(tx, ctx, pack.paper);
  if (pack && (await have('chat_threads'))) await chat(tx, ctx);
};
