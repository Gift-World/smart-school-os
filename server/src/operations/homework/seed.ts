import type { DemoContext, DemoSeed } from '../../core/db/seed-context.js';
import type { Tx } from '../../core/db/client.js';
import { addDays, isWeekend } from '../../core/lib/time.js';
import { suggestTimetable } from './exams.js';

/**
 * Demo homework and exam timetables for every sample school.
 *
 * Homework: per class, work set over the last two weeks and for next week in a few learning areas
 * (most handed in, many marked with feedback, a few missing, some still waiting to be marked so
 * the teacher's "To mark" queue is real). Universities get assignments and CATs per unit, TVET
 * practical tasks. The demo parent's children get a complete picture: due tomorrow, overdue,
 * awaiting marking and returned with feedback.
 *
 * Exams: an upcoming, published exam session over the calendar's exam window, drafted by the
 * same suggestion engine the app uses (one sitting per level, invigilators spread fairly).
 *
 * Randomness comes from a PRNG seeded by the school's name, so this module never shifts the
 * shared ctx.rand sequence that later module seeds rely on.
 */

type Kind = 'homework' | 'assignment' | 'project' | 'reading' | 'practical' | 'cat';
type Idea = [title: string, kind: Kind, instructions: string];

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hash = (s: string) => [...s].reduce((h, ch) => Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0, 2166136261);

const IDEAS: [RegExp, Idea[]][] = [
  [/math|calculus|discrete|statistic|probability/i, [
    ['Fractions practice: page 42, questions 1 to 10', 'homework', 'Work in your exercise book. Show your working for every question.'],
    ['Word problems with money', 'homework', 'Solve the six word problems on the worksheet. Draw a picture if it helps you.'],
    ['Perimeter and area around the home', 'project', 'Measure three rooms or spaces at home and work out their perimeter and area. Present your results in a neat table.'],
    ['Simplifying algebraic expressions', 'homework', 'Exercise 5B, questions 1 to 15. Show each step.'],
    ['Revision: number patterns', 'homework', 'Complete the revision sheet. Check your answers with a family member.'],
  ]],
  [/english|literature|language/i, [
    ['Composition: "The day it rained all day"', 'assignment', 'Write a composition of about one page. Plan it first: beginning, middle and end. Use at least three new words from this week.'],
    ['Read chapter 3 and answer the questions', 'reading', 'Read chapter 3 of the class reader, then answer questions 1 to 5 in full sentences.'],
    ['Spelling list for this week', 'homework', 'Learn the 15 words. Write each one in a sentence.'],
    ['Comprehension: The Lion and the Hare', 'homework', 'Read the passage and answer all questions. Underline the answer in the passage first.'],
    ['Friendly letter to a pen pal', 'assignment', 'Write a friendly letter using the correct layout: address, date, greeting, body and ending.'],
  ]],
  [/kiswahili/i, [
    ['Insha: Siku ya michezo shuleni', 'assignment', 'Andika insha ya ukurasa mmoja. Tumia methali mbili.'],
    ['Methali na maana zake', 'homework', 'Andika methali kumi na maana zake. Tumia tano katika sentensi.'],
    ['Ufahamu: Sungura mjanja', 'reading', 'Soma hadithi kisha ujibu maswali yote kwa sentensi kamili.'],
    ['Sarufi: ngeli za nomino', 'homework', 'Kamilisha zoezi la ukurasa wa 58.'],
  ]],
  [/biology|chemistry|physics|science/i, [
    ['Label the parts of a flower', 'homework', 'Draw a large, neat diagram and label all the parts. Write the job of each part.'],
    ['Experiment: which materials float?', 'project', 'Test ten objects at home in a basin of water. Record what floats and what sinks, then explain why.'],
    ['The water cycle', 'homework', 'Draw and explain the water cycle using the words evaporation, condensation and precipitation.'],
    ['Practical write-up: osmosis in potato strips', 'assignment', 'Write up the practical: aim, apparatus, method, results table, discussion and conclusion.'],
    ['Balancing chemical equations', 'homework', 'Balance the 12 equations on the worksheet. State the type of reaction for each.'],
  ]],
  [/social|history|geography|citizen|government/i, [
    ['Map work: counties of the former Nyanza province', 'homework', 'Draw the map and mark the county headquarters.'],
    ['Interview an elder about our history', 'project', 'Ask an elder five questions about how life was when they were young. Write a one page report.'],
    ['Our national symbols', 'homework', 'Draw the national flag and coat of arms. Explain what each colour and symbol means.'],
  ]],
  [/agri|nutrition|home science/i, [
    ['Start a seedling tray at home', 'project', 'Plant ten bean seeds and record their growth every two days with drawings.'],
    ['A balanced meal for the family', 'homework', 'Plan a balanced lunch for your family and name the food group of each item.'],
  ]],
  [/creative|art|music|craft/i, [
    ['Draw and colour a market scene', 'homework', 'Use crayons or coloured pencils. Include at least five things you can buy at the market.'],
    ['Learn the second verse of the national anthem', 'homework', 'Practise singing it at home. We will sing it together on Monday.'],
  ]],
  [/religio|cre|ire|hre/i, [
    ['The Good Samaritan: lessons for us', 'homework', 'Read the story and write three things it teaches us about helping others.'],
    ['Memorise a verse and explain it', 'homework', 'Choose a verse you like, learn it by heart and explain its meaning in your own words.'],
  ]],
  [/computer|ict|digital|informatics|programming|software|database/i, [
    ['Type a one page story', 'assignment', 'Type your story, give it a title and save it with your name. Share the link to your document.'],
    ['Spreadsheet basics: a class budget', 'assignment', 'Make a simple budget for a class party with at least eight items and a total formula.'],
  ]],
  [/business|commerce|account|economics/i, [
    ['Prepare a simple cash budget', 'homework', 'Use the figures on page 74 to prepare a cash budget for three months.'],
  ]],
  [/pre-technical|technical|technology/i, [
    ['Make a simple toolbox drawing', 'homework', 'Draw a toolbox in orthographic projection with dimensions.'],
  ]],
  [/movement|physical|sport/i, [
    ['Practise skipping for ten minutes daily', 'homework', 'Count your skips each day and record them in a table. Try to beat yesterday’s number!'],
  ]],
];
const DEFAULT_IDEAS = (subject: string): Idea[] => [
  [`${subject}: revision exercise`, 'homework', 'Answer all questions in your exercise book.'],
  [`${subject}: worksheet`, 'homework', 'Complete the worksheet and bring it to the next lesson.'],
  [`Read and summarise the notes on ${subject}`, 'reading', 'Write a half page summary in your own words.'],
];

const UNI_IDEAS = (unit: string): Idea[] => [
  [`CAT 1: ${unit}`, 'cat', 'Sit-in CAT, 45 minutes. Closed book. Bring your student ID.'],
  [`Assignment 1: problem set`, 'assignment', 'Answer all five questions. Typed submissions only; cite your sources. Upload a link to your PDF.'],
  [`Group project proposal`, 'project', 'Groups of four. Submit a two page proposal: problem, objectives, method and timeline.'],
  [`Assignment 2: critical review`, 'assignment', 'Review one recent journal article related to this unit in about 1,500 words.'],
  [`Tutorial sheet 6`, 'homework', 'Attempt all questions before Thursday’s tutorial.'],
];
const TVET_IDEAS = (unit: string): Idea[] => [
  [`Practical: ${unit} workshop task`, 'practical', 'Complete the task sheet in the workshop. Observe all safety rules and have your trainer sign your logbook.'],
  [`Safety checklist and risk assessment`, 'assignment', 'Fill in the risk assessment form for the workshop task. List hazards and controls.'],
  [`Logbook entries for this week`, 'homework', 'Record each practical you did this week with a short reflection.'],
  [`CAT 1: ${unit}`, 'cat', 'Written CAT, one hour. Covers learning outcomes 1 to 3.'],
];

const FEEDBACK = [
  'Excellent work, neat and well presented!',
  'Good effort. Check your spelling of the new words.',
  'Well done. Show all your working next time.',
  'Very good. Your conclusion is clear and well argued.',
  'A good start. Please correct questions 4 and 5.',
  'Great creativity! Keep it up.',
  'Careful with units in your final answers.',
  'You understood the main idea. Add more detail next time.',
  'Lovely handwriting and a clear explanation.',
];
const KID_FEEDBACK = ['Super work! ⭐', 'Well done, keep shining! 🌟', 'Good try! Let’s practise the hard ones together.', 'Beautiful drawing and neat work 👏'];
const ANSWERS = [
  'I have answered all the questions in my book. Here are my answers typed out: 1) 3/4 2) 5/8 3) 1 1/2 …',
  'My composition is about the day our village held a harambee for the new classroom.',
  'Attached is my work. I found question 3 hard but I tried my best.',
  'I measured the kitchen (3 m by 4 m): perimeter 14 m, area 12 m².',
  'Please find my report at the link.',
];

/** Next school day on or after d. */
function schoolDay(d: string) {
  let x = d;
  while (isWeekend(x)) x = addDays(x, 1);
  return x;
}
/** n school days after d. */
function schoolDaysAfter(d: string, n: number) {
  let x = d;
  for (let k = 0; k < n; ) {
    x = addDays(x, 1);
    if (!isWeekend(x)) k++;
  }
  return x;
}

async function insertRows(tx: Tx, table: string, cols: string[], rows: unknown[][]) {
  for (let i = 0; i < rows.length; i += 300) {
    const chunk = rows.slice(i, i + 300);
    const params: unknown[] = [];
    const values = chunk.map((r) => `(${r.map((v) => `$${params.push(v)}`).join(',')})`);
    await tx.query(`insert into ${table} (${cols.join(',')}) values ${values.join(',')}`, params);
  }
}

export const seedHomework: DemoSeed = async (tx, ctx) => {
  await seedHomeworkFor(tx, ctx);
  await seedExams(tx, ctx);
};

async function seedHomeworkFor(tx: Tx, ctx: DemoContext) {
  const R = rng(hash(ctx.schoolName + ':homework'));
  const pick = <T>(a: T[]) => a[Math.floor(R() * a.length)];
  const inst = ctx.institutionId;
  const tertiary = ctx.type === 'university' || ctx.type === 'tvet' || ctx.type === 'college';
  const today = ctx.today;
  const recent = ctx.pastDays.slice(-10);
  if (!recent.length) return;

  const levelsRow = (await tx.query<{ levels: any }>(`select levels from rubrics where institution_id = $1 and is_active limit 1`, [inst])).rows[0];
  const rubricLevels: { code: string; points: number }[] = levelsRow ? (typeof levelsRow.levels === 'string' ? JSON.parse(levelsRow.levels) : levelsRow.levels) : [];
  const levelCodes = rubricLevels.length ? [...rubricLevels].sort((a, b) => b.points - a.points).map((l) => l.code) : ['EE', 'ME', 'AE', 'BE'];

  const pairs = (
    await tx.query<{ class_id: string; subject_id: string; subject: string; code: string | null; teacher_id: string | null; class_teacher: string | null }>(
      `select cs.class_id, cs.subject_id, s.name as subject, s.code, cs.teacher_id, c.class_teacher_id as class_teacher
       from class_subjects cs join subjects s on s.id = cs.subject_id join classes c on c.id = cs.class_id where cs.institution_id = $1 order by s.name`,
      [inst],
    )
  ).rows;
  const teacherUser = new Map((await tx.query<{ id: string; user_id: string | null }>(`select id, user_id from staff where institution_id = $1`, [inst])).rows.map((r) => [r.id, r.user_id]));
  const demoTeacherStaff = (await tx.query<{ id: string }>(`select id from staff where institution_id = $1 and user_id = $2`, [inst, ctx.users.teacher])).rows[0]?.id ?? null;
  const studentsByClass = new Map<string, string[]>();
  for (const s of ctx.students) studentsByClass.set(s.classId, [...(studentsByClass.get(s.classId) ?? []), s.id]);
  const learnerUsers = new Map((await tx.query<{ id: string; user_id: string }>(`select id, user_id from students where institution_id = $1 and user_id is not null`, [inst])).rows.map((r) => [r.id, r.user_id]));
  const childClasses = new Set(ctx.students.filter((s) => ctx.parentChildren.includes(s.id)).map((s) => s.classId));

  interface Hw { id: string; classId: string; stage: string; subjectId: string; teacherId: string | null; kind: Kind; title: string; instructions: string; setOn: string; dueOn: string; dueTime: string; grading: 'none' | 'score' | 'level'; maxScore: number | null; submissionType: 'online' | 'paper'; resources: { title: string; url: string }[]; past: boolean; mark: 'all' | 'partial' | 'none' }
  const hws: Hw[] = [];

  for (const cls of ctx.classes) {
    const learners = studentsByClass.get(cls.id) ?? [];
    if (!learners.length || cls.stage === 'pre_primary') continue;
    const young = ['lower_primary', 'upper_primary'].includes(cls.stage);
    const mine = pairs.filter((p) => p.class_id === cls.id);
    if (!mine.length) continue;
    // A few learning areas per class; the demo teacher's areas and the demo children's classes get more.
    const want = childClasses.has(cls.id) ? 6 : tertiary ? 3 : 4;
    const ordered = [...mine].sort((a, b) => Number(b.teacher_id === demoTeacherStaff) - Number(a.teacher_id === demoTeacherStaff) || hash(a.subject + cls.name) - hash(b.subject + cls.name));
    const chosen = ordered.slice(0, Math.min(want, mine.length));
    for (const [si, p] of chosen.entries()) {
      const unitName = p.code ? `${p.code} ${p.subject}` : p.subject;
      const ideas = ctx.type === 'university' ? UNI_IDEAS(unitName) : tertiary ? TVET_IDEAS(p.subject) : (IDEAS.find(([re]) => re.test(p.subject))?.[1] ?? DEFAULT_IDEAS(p.subject));
      // Two past pieces (set 4–10 school days ago) and one upcoming (due within the next week).
      const plan: { setIdx: number; dueAfter: number; past: boolean }[] = [
        { setIdx: Math.max(0, recent.length - 9 + (si % 2)), dueAfter: 3, past: true },
        { setIdx: Math.max(0, recent.length - 4 - (si % 2)), dueAfter: 2, past: true },
        { setIdx: -1, dueAfter: 1 + ((si + cls.grade) % 5), past: false },
      ];
      for (const [k, pl] of plan.entries()) {
        const idea = ideas[(si + k + cls.grade) % ideas.length];
        const setOn = pl.setIdx < 0 ? (R() < 0.5 ? today : recent[recent.length - 1]) : recent[pl.setIdx];
        let dueOn = schoolDaysAfter(setOn, pl.dueAfter);
        if (pl.past && dueOn >= today) dueOn = recent[recent.length - 1] >= setOn ? recent[recent.length - 1] : setOn;
        if (!pl.past && dueOn <= today) dueOn = schoolDay(addDays(today, 1));
        const kind = idea[1];
        const grading: Hw['grading'] = kind === 'reading' ? 'none' : tertiary || ['senior', 'secondary'].includes(cls.stage) ? 'score' : 'level';
        const maxScore = grading === 'score' ? (kind === 'cat' ? 30 : kind === 'project' ? 50 : kind === 'practical' ? 40 : 20) : null;
        const submissionType: Hw['submissionType'] = kind === 'cat' || kind === 'practical' || (young && kind !== 'project') || (!tertiary && R() < 0.35) ? 'paper' : 'online';
        hws.push({
          id: '', classId: cls.id, stage: cls.stage, subjectId: p.subject_id, teacherId: p.teacher_id ?? cls.teacherId, kind, title: idea[0],
          instructions: young ? `${idea[2]} Ask a grown-up at home to check your work. 😊` : idea[2],
          setOn, dueOn, dueTime: tertiary ? pick(['17:00', '23:59', '09:00']) : '08:00', grading, maxScore, submissionType,
          resources: k === 1 && (tertiary || cls.grade >= 7) ? [{ title: tertiary ? 'Unit notes (PDF)' : 'KICD learning resource', url: tertiary ? 'https://elearning.example.ac.ke/notes' : 'https://kec.ac.ke' }] : [],
          past: pl.past,
          mark: pl.past ? 'all' : 'none',
        });
      }
    }
  }

  // The demo teacher: the latest past piece in her classes is waiting to be marked, the one before half marked.
  const teacherPast = hws.filter((h) => h.past && h.teacherId === demoTeacherStaff).sort((a, b) => b.dueOn.localeCompare(a.dueOn));
  if (teacherPast[0]) teacherPast[0].mark = 'none';
  if (teacherPast[1]) teacherPast[1].mark = 'partial';
  // Elsewhere, about one in five past pieces is still being marked.
  for (const h of hws) if (h.past && h.mark === 'all' && h.teacherId !== demoTeacherStaff && R() < 0.2) h.mark = R() < 0.5 ? 'none' : 'partial';

  // Every class of a demo child also has something due tomorrow.
  const tomorrow = schoolDay(addDays(today, 1));
  for (const classId of childClasses) {
    const up = hws.find((h) => h.classId === classId && !h.past);
    if (up) {
      up.dueOn = tomorrow;
      up.submissionType = 'online'; // so the family can hand it in from the portal
    }
  }

  for (const h of hws) {
    h.id = (
      await tx.query<{ id: string }>(
        `insert into homework (institution_id, class_id, subject_id, teacher_id, kind, title, instructions, set_on, due_on, due_time, grading, max_score, submission_type, resources, created_by, created_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15, ($8::date + time '07:30') at time zone 'Africa/Nairobi') returning id`,
        [inst, h.classId, h.subjectId, h.teacherId, h.kind, h.title, h.instructions, h.setOn, h.dueOn, h.dueTime, h.grading, h.maxScore, h.submissionType, JSON.stringify(h.resources), (h.teacherId && teacherUser.get(h.teacherId)) ?? ctx.users.deputy],
      )
    ).rows[0].id;
  }

  // Submissions.
  const rows: unknown[][] = [];
  const at = (date: string, time: string) => new Date(`${date}T${time}:00+03:00`).toISOString();
  for (const h of hws) {
    const learners = studentsByClass.get(h.classId) ?? [];
    const young = ['lower_primary', 'upper_primary'].includes(h.stage);
    const markerUser = (h.teacherId && teacherUser.get(h.teacherId)) ?? ctx.users.deputy;
    let markedSoFar = 0;
    for (const sid of learners) {
      const child = ctx.parentChildren.indexOf(sid);
      let fate: 'none' | 'ontime' | 'late';
      if (child >= 0) {
        // Demo children: see below for the overrides that make their picture complete.
        fate = 'ontime';
      } else if (h.past) {
        const r = R();
        fate = r < 0.09 ? 'none' : r < 0.17 ? 'late' : 'ontime';
      } else fate = R() < (h.dueOn === tomorrow ? 0.45 : 0.2) ? 'ontime' : 'none';
      if (fate === 'none') continue;
      const onPaper = h.submissionType === 'paper';
      const submittedAt = fate === 'late' ? at(schoolDaysAfter(h.dueOn, 1), '07:45') : at(h.past ? h.dueOn : today, h.past ? '06:50' : '05:30');
      const submittedBy = onPaper ? markerUser : (learnerUsers.get(sid) ?? markerUser);
      const marked = h.past && (h.mark === 'all' || (h.mark === 'partial' && markedSoFar++ < learners.length / 2));
      const scoreVal = h.grading === 'score' && marked ? Math.round((0.45 + R() * 0.55) * (h.maxScore ?? 20)) : null;
      const levelVal = h.grading === 'level' && marked ? levelCodes[Math.min(levelCodes.length - 1, Math.floor(Math.pow(R(), 1.6) * levelCodes.length))] : null;
      const feedback = marked && R() < 0.7 ? pick(young ? KID_FEEDBACK : FEEDBACK) : null;
      const markedAt = marked ? at(schoolDaysAfter(h.dueOn, 1), '16:10') : null;
      rows.push([
        inst, h.id, sid, onPaper ? null : pick(ANSWERS), onPaper || R() < 0.6 ? null : `https://docs.example.com/d/${hash(h.id + sid).toString(36)}`, onPaper,
        submittedAt, submittedBy, fate === 'late', scoreVal, levelVal, feedback, markedAt, marked ? markerUser : null, markedAt,
      ]);
    }
  }

  // Demo children: newest past piece missing, the next waiting for marking, the rest returned with feedback.
  const subCols = ['institution_id', 'homework_id', 'student_id', 'body', 'link', 'on_paper', 'submitted_at', 'submitted_by', 'is_late', 'score', 'level_code', 'feedback', 'marked_at', 'marked_by', 'returned_at'];
  for (const sid of ctx.parentChildren) {
    const cls = ctx.students.find((s) => s.id === sid)?.classId;
    const mineRows = rows.filter((r) => r[2] === sid);
    const past = hws.filter((h) => h.classId === cls && h.past).sort((a, b) => b.dueOn.localeCompare(a.dueOn) || a.title.localeCompare(b.title));
    const upcoming = hws.filter((h) => h.classId === cls && !h.past);
    const young = past[0] && ['lower_primary', 'upper_primary'].includes(past[0].stage);
    for (const [i, h] of past.entries()) {
      const row = mineRows.find((r) => r[1] === h.id);
      if (!row) continue;
      if (i === 0) rows.splice(rows.indexOf(row), 1); // missing
      else if (i === 1) [row[9], row[10], row[11], row[12], row[13], row[14]] = [null, null, null, null, null, null]; // awaiting marking
      else {
        const marker = (h.teacherId && teacherUser.get(h.teacherId)) ?? ctx.users.deputy;
        row[8] = i === 3;
        row[9] = h.grading === 'score' ? Math.round((h.maxScore ?? 20) * (i % 2 ? 0.85 : 0.7)) : null;
        row[10] = h.grading === 'level' ? levelCodes[i % 2 ? 0 : Math.min(1, levelCodes.length - 1)] : null;
        row[11] = young ? KID_FEEDBACK[i % KID_FEEDBACK.length] : FEEDBACK[i % FEEDBACK.length];
        row[12] = row[14] = at(schoolDaysAfter(h.dueOn, 1), '16:10');
        row[13] = marker;
      }
    }
    // Upcoming: nothing handed in yet, so "due soon" shows.
    for (const h of upcoming) {
      const row = rows.find((r) => r[1] === h.id && r[2] === sid);
      if (row) rows.splice(rows.indexOf(row), 1);
    }
  }
  await insertRows(tx, 'homework_submissions', subCols, rows);
}

async function seedExams(tx: Tx, ctx: DemoContext) {
  const inst = ctx.institutionId;
  const tertiary = ctx.type === 'university' || ctx.type === 'tvet' || ctx.type === 'college';
  const period = (await tx.query<{ name: string }>(`select name from academic_periods where id = $1`, [ctx.periodId])).rows[0]?.name ?? (tertiary ? 'Semester' : 'Term');
  const window = (
    await tx.query<{ starts_on: string; ends_on: string }>(
      `select starts_on, ends_on from calendar_events where institution_id = $1 and kind = 'exam' and audience = 'learners' and starts_on > $2 and starts_on <= $3 order by starts_on limit 1`,
      [inst, ctx.today, addDays(ctx.today, 70)],
    )
  ).rows[0];
  const startsOn = window?.starts_on ?? schoolDaysAfter(ctx.today, 6);
  let endsOn = window?.ends_on ?? schoolDaysAfter(startsOn, 4);
  if (endsOn < schoolDaysAfter(startsOn, 4)) endsOn = schoolDaysAfter(startsOn, 4);
  const name =
    ctx.type === 'university' ? `${period} final examinations`
    : tertiary ? `End of ${period} assessments`
    : ctx.type === 'secondary' ? `End of ${period} exams and KCSE mocks`
    : ['senior'].includes(ctx.type) ? `End of ${period} exams`
    : `End of ${period} assessments`;
  const notes = tertiary
    ? 'Bring your student ID and exam card to every paper. No phones in the examination room.'
    : 'Arrive by 7:45 am with two pens, a pencil, a ruler and a rubber. Mobile phones are not allowed.';
  const sessionId = (
    await tx.query<{ id: string }>(
      `insert into exam_sessions (institution_id, period_id, name, starts_on, ends_on, notes, status, published_at, created_by) values ($1,$2,$3,$4,$5,$6,'published', now(),$7) returning id`,
      [inst, ctx.periodId, name, startsOn, endsOn, notes, ctx.users.deputy],
    )
  ).rows[0].id;
  const classIds = ctx.classes.filter((c) => c.stage !== 'pre_primary').map((c) => c.id);
  const plan = await suggestTimetable(tx, inst, sessionId, classIds);
  for (const p of plan.papers) {
    const id = (
      await tx.query<{ id: string }>(
        `insert into exam_papers (institution_id, session_id, class_id, subject_id, label, date, starts_at, ends_at, room) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
        [inst, sessionId, p.classId, p.subjectId, ctx.type === 'secondary' ? 'Paper 1' : null, p.date, p.startsAt, p.endsAt, p.room],
      )
    ).rows[0].id;
    for (const sid of p.invigilatorIds) await tx.query(`insert into exam_invigilators (institution_id, paper_id, staff_id) values ($1,$2,$3)`, [inst, id, sid]);
  }
  // A draft for later in the year that only exam managers see.
  if (!tertiary)
    await tx.query(`insert into exam_sessions (institution_id, period_id, name, starts_on, ends_on, notes, status, created_by) values ($1,$2,$3,$4,$5,$6,'draft',$7)`, [
      inst, ctx.periodId, 'Opening assessments (next term)', schoolDaysAfter(addDays(endsOn, 42), 1), schoolDaysAfter(addDays(endsOn, 42), 3), 'Draft: diagnostic papers in the first week of next term.', ctx.users.deputy,
    ]);
}
