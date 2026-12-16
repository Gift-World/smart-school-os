import type { DemoContext, DemoSeed } from '../../core/db/seed-context.js';
import type { Tx } from '../../core/db/client.js';
import { addDays } from '../../core/lib/time.js';
import { question, questionsOf, section, totalMarks, type Content, type Item } from './content.js';

/**
 * Demo exam papers for the comprehensive school: an approved English paper and a half-written CAT
 * by the demo teacher, and a science paper waiting for approval. Nothing here is random.
 */
const english: Item[] = [
  section('SECTION A', 'Choose the correct answer. Circle one letter.'),
  question('mcq', { text: 'Which word is spelt correctly?', options: ['Recieve', 'Receive', 'Receeve', 'Receve'], correct: 1, columns: 4 }),
  question('mcq', { text: 'Choose the word that means the opposite of [b]generous[/b].', options: ['Kind', 'Selfish', 'Wealthy', 'Careful'], correct: 1, columns: 4 }),
  question('mcq', { text: 'By the time the bus arrived, we ____ for two hours.', options: ['wait', 'are waiting', 'had been waiting', 'have wait'], correct: 2, columns: 2 }),
  question('mcq', { text: 'Which sentence is punctuated correctly?', options: ['“Where are you going?” asked Achieng.', '“Where are you going” asked Achieng?', 'Where are you going? “asked Achieng.”', '“where are you going?” Asked Achieng.'], correct: 0, columns: 1 }),
  question('truefalse', { text: 'An adverb can describe a verb, an adjective or another adverb.', isTrue: true }),
  section('SECTION B', 'Answer all the questions in the spaces given.'),
  question('blanks', { text: 'Fill in each gap with the correct preposition.\nThe learners walked ____ the bridge and sat ____ the shade of a mango tree.', marks: 2, answer: 'across (1), in or under (1)' }),
  question('matching', { text: 'Match each group of animals with its collective noun.', marks: 4, pairs: [{ left: 'Cattle', right: 'Herd' }, { left: 'Lions', right: 'Pride' }, { left: 'Bees', right: 'Swarm' }, { left: 'Fish', right: 'Shoal' }] }),
  question('short', { text: 'Rewrite this sentence in the passive voice: [i]The county government repaired our road.[/i]', marks: 2, lines: 2, answer: 'Our road was repaired by the county government.' }),
  question('short', { text: 'Use the word [b]light[/b] in two sentences: first as a noun, then as an adjective.', marks: 4, lines: 4, answer: '2 marks for each correct sentence that shows the right use.' }),
  section('SECTION C', 'Read the passage, then answer the questions.'),
  question('long', {
    text: 'Every Saturday, Wanjiru helps her grandmother at the Gikomba market. They leave home before sunrise, carrying baskets of fresh spinach and tomatoes. “A good trader,” her grandmother says, “remembers faces, not only money.” At first Wanjiru was too shy to call out to customers. One rainy morning, when her grandmother was ill, she had to run the stall alone. She took a deep breath, smiled at the first person who passed and greeted her by name. By noon every basket was empty.',
    parts: [
      { text: 'When do Wanjiru and her grandmother leave home?', marks: 1, lines: 1, answer: 'Before sunrise.' },
      { text: 'What does the grandmother mean when she says a good trader “remembers faces, not only money”?', marks: 2, lines: 3, answer: 'People matter more than sales (1). If you treat customers well they come back (1).' },
      { text: 'How did Wanjiru change in the story? Give a reason for your answer.', marks: 3, lines: 4, answer: 'From shy to confident (1). She ran the stall alone (1) and sold everything by noon (1).' },
      { text: 'Give another word from your own vocabulary for [b]shy[/b].', marks: 1, lines: 1, answer: 'Timid, or any other fitting word.' },
    ],
  }),
  question('long', { text: 'Write a friendly letter to a cousin, inviting them to your school’s open day. Write about 120 words.', marks: 10, lines: 16, answer: 'Address and date (2), greeting and ending (1), clear invitation with day, time and place (3), good sentences and spelling (4).' }),
];

const cat: Item[] = [
  section('SECTION A', 'Answer all the questions in the spaces given.'),
  question('short', { text: 'Write the plural of each word: [b]child[/b], [b]leaf[/b], [b]sheep[/b], [b]ox[/b].', marks: 4, lines: 2, answer: 'Children, leaves, sheep, oxen.' }),
  question('short', { text: 'Join these sentences using [b]although[/b]: It was raining. We finished the match.', marks: 2, lines: 2, answer: 'Although it was raining, we finished the match.' }),
  question('blanks', { text: 'She is the ____ (tall) girl in the class.', marks: 1, answer: 'tallest' }),
];

const science: Item[] = [
  section('SECTION A', 'Choose the correct answer. Circle one letter.'),
  question('mcq', { text: 'Which of these is a source of renewable energy?', options: ['Charcoal', 'Petrol', 'Wind', 'Kerosene'], correct: 2, columns: 4 }),
  question('mcq', { text: 'What is the chemical formula for water?', options: ['CO[sub]2[/sub]', 'H[sub]2[/sub]O', 'O[sub]2[/sub]', 'NaCl'], correct: 1, columns: 4 }),
  question('mcq', { text: 'At what temperature does pure water boil at sea level?', options: ['50°C', '90°C', '100°C', '120°C'], correct: 2, columns: 4 }),
  section('SECTION B', 'Answer all the questions. Show your working where needed.'),
  question('short', { text: 'State two ways of saving water at school.', marks: 2, lines: 2, answer: 'Closing taps, harvesting rain water, reusing washing water. Any two (2).' }),
  question('long', { text: 'A class planted beans in two tins. Tin A was placed near the window and Tin B inside a dark cupboard.', parts: [
    { text: 'Which plant do you expect to be healthier after two weeks?', marks: 1, lines: 1, answer: 'The plant in Tin A.' },
    { text: 'Explain your answer.', marks: 3, lines: 4, answer: 'Plants need light (1) to make food (1) by photosynthesis (1).' },
    { text: 'Draw the plant in Tin A and label three parts.', marks: 4, lines: 8, answer: 'Clear drawing (1), three correct labels (3).' },
  ] }),
];

export async function addPaper(tx: Tx, ctx: DemoContext, o: { title: string; subject: string; staffId: string; by: string; items: Item[]; target: number; time: string; status: 'draft' | 'submitted' | 'approved'; dueOn?: string }) {
  const subjectId = ctx.subjects[o.subject];
  const at = (await tx.query<{ id: string; name: string; level: string }>(`select c.id, c.name, lv.name as level from class_subjects cs join classes c on c.id = cs.class_id join levels lv on lv.id = c.level_id where cs.subject_id = $1 and cs.teacher_id = $2 order by lv.sort_order desc, c.name limit 1`, [subjectId, o.staffId])).rows[0];
  if (!at) return;
  const term = (await tx.query<{ t: string }>(`select p.name || ' ' || y.name as t from academic_periods p join academic_years y on y.id = p.academic_year_id where p.id = $1`, [ctx.periodId])).rows[0]?.t ?? '';
  const content: Content = {
    v: 1, lang: 'en',
    header: { classLabel: at.level, term, time: o.time, instructions: 'Write your name and class in the spaces above.\nAnswer all the questions in the spaces given.', boxes: true },
    look: { style: 'classic', lines: true, logo: true, setBy: true },
    target: o.target, items: o.items,
  };
  const ago = (days: number) => `now() - interval '${days} days'`;
  const id = (
    await tx.query<{ id: string }>(
      `insert into exam_paper_docs (institution_id, title, subject_id, class_id, setter_staff_id, status, content, total_marks, question_count, due_on, created_by, submitted_at, reviewed_by, reviewed_at, created_at, updated_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, ${o.status === 'draft' ? 'null' : ago(3)}, $12, ${o.status === 'approved' ? ago(2) : 'null'}, ${ago(6)}, ${ago(o.status === 'draft' ? 1 : 2)}) returning id`,
      [ctx.institutionId, o.title, subjectId, at.id, o.staffId, o.status, JSON.stringify(content), totalMarks(content), questionsOf(content).length, o.dueOn ?? null, o.by, o.status === 'approved' ? ctx.users.deputy : null],
    )
  ).rows[0].id;
  const log = (userId: string, action: string, days: number) => tx.query(`insert into exam_paper_opens (institution_id, paper_id, user_id, who, action, at) select $1, $2, id, full_name, $4, ${ago(days)} from users where id = $3`, [ctx.institutionId, id, userId, action]);
  await log(o.by, 'create', 6);
  await log(o.by, 'edit', 5);
  if (o.status !== 'draft') await log(o.by, 'submit', 3);
  if (o.status === 'approved') {
    await log(ctx.users.deputy, 'open', 2.1);
    await log(ctx.users.deputy, 'approve', 2);
    await log(o.by, 'print', 1);
  }
}

export const seedPapers: DemoSeed = async (tx, ctx) => {
  if (ctx.type !== 'comprehensive') return;
  if (!(await tx.query<{ t: string | null }>(`select to_regclass('exam_paper_opens')::text as t`)).rows[0]?.t) return;
  const mary = { staffId: ctx.teachers[0].id, by: ctx.users.teacher, subject: 'English' };
  await addPaper(tx, ctx, { ...mary, title: 'End of term assessment', items: english, target: 34, time: '1 hour 30 minutes', status: 'approved' });
  await addPaper(tx, ctx, { ...mary, title: 'CAT 1', items: cat, target: 20, time: '40 minutes', status: 'draft', dueOn: addDays(ctx.today, 7) });
  const sci = (await tx.query<{ id: string; userId: string }>(`select st.id, st.user_id as "userId" from staff st join class_subjects cs on cs.teacher_id = st.id where st.institution_id = $1 and cs.subject_id = $2 and st.user_id is not null order by st.staff_no limit 1`, [ctx.institutionId, ctx.subjects['Science & Technology'] ?? null])).rows[0];
  if (sci) await addPaper(tx, ctx, { staffId: sci.id, by: sci.userId, subject: 'Science & Technology', title: 'Energy and plants test', items: science, target: 13, time: '40 minutes', status: 'submitted' });
};
