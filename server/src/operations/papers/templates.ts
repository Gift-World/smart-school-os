import { question, section, type Content, type Item } from './content.js';

/**
 * Ready starts for a paper. Each one brings the sections, the marks and the instructions, so the
 * teacher only types the questions. The words follow the school: learners or students, English or Kiswahili.
 */
export const TEMPLATES = [
  { key: 'topic', name: 'Quick topic test', about: '5 choices and 5 short answers', marks: 20 },
  { key: 'cat', name: 'CAT', about: 'Short answers, then 2 longer questions', marks: 40 },
  { key: 'endterm', name: 'End of term', about: 'Sections A, B and C', marks: 100 },
  { key: 'mcq40', name: 'Multiple choice', about: '40 questions, A to D', marks: 40 },
  { key: 'practical', name: 'Practical or project', about: 'A task, with marks for each step', marks: 30 },
  { key: 'blank', name: 'Blank paper', about: 'Start with an empty page', marks: null },
] as const;
export type TemplateKey = (typeof TEMPLATES)[number]['key'];
export const TEMPLATE_KEYS = TEMPLATES.map((t) => t.key) as [TemplateKey, ...TemplateKey[]];

export interface TemplateContext { lang: 'en' | 'sw'; tertiary: boolean; classLabel: string; term: string; time?: string | null }

const many = (n: number, make: () => Item) => Array.from({ length: n }, make);

export function templateTitle(key: TemplateKey, { lang, tertiary }: Pick<TemplateContext, 'lang' | 'tertiary'>) {
  const en: Record<TemplateKey, string> = { topic: 'Topic test', cat: tertiary ? 'Continuous assessment test' : 'CAT 1', endterm: tertiary ? 'End of semester examination' : 'End of term assessment', mcq40: 'Multiple choice test', practical: tertiary ? 'Practical assessment' : 'Practical task', blank: tertiary ? 'Examination' : 'Assessment' };
  const sw: Record<TemplateKey, string> = { topic: 'Jaribio la mada', cat: 'Jaribio la kwanza', endterm: 'Tathmini ya mwisho wa muhula', mcq40: 'Jaribio la kuchagua jibu', practical: 'Kazi ya vitendo', blank: 'Tathmini' };
  return (lang === 'sw' ? sw : en)[key];
}

export function buildTemplate(key: TemplateKey, ctx: TemplateContext): Content {
  const sw = ctx.lang === 'sw';
  const T = (en: string, s: string) => (sw ? s : en);
  const base = (time: string, instructions: string, items: Item[], target: number | null): Content => ({
    v: 1,
    lang: ctx.lang,
    header: { classLabel: ctx.classLabel, term: ctx.term, time: ctx.time || time, instructions, boxes: true },
    look: { style: 'classic', lines: true, logo: true, setBy: true },
    target,
    items,
  });
  const hours = (n: string, s: string) => T(n, s);
  const clear = T('Write your name and class in the spaces above.', 'Andika jina na darasa lako katika nafasi zilizo juu.');
  const space = T('Answer all the questions in the spaces given.', 'Jibu maswali yote katika nafasi ulizopewa.');
  const A = T('SECTION A', 'SEHEMU YA A');
  const B = T('SECTION B', 'SEHEMU YA B');
  const C = T('SECTION C', 'SEHEMU YA C');
  const choose = T('Choose the correct answer. Circle one letter.', 'Chagua jibu sahihi. Zungushia herufi moja.');
  const shortNote = T('Answer all the questions in the spaces given.', 'Jibu maswali yote katika nafasi ulizopewa.');
  const working = T('Answer all the questions. Show your working where needed.', 'Jibu maswali yote. Onyesha hatua zote panapohitajika.');
  switch (key) {
    case 'topic':
      return base(hours('30 minutes', 'Dakika 30'), [clear, space].join('\n'), [section(A, choose), ...many(5, () => question('mcq', { columns: 2 })), section(B, shortNote), ...many(5, () => question('short', { marks: 3, lines: 3 }))], 20);
    case 'cat':
      return base(hours('1 hour', 'Saa 1'), [clear, space].join('\n'), [
        section(A, shortNote), ...many(10, () => question('short', { marks: 2, lines: 2 })),
        section(B, working), ...many(2, () => question('long', { parts: [{ marks: 4, lines: 4 }, { marks: 6, lines: 6 }] })),
      ], 40);
    case 'endterm':
      return base(ctx.tertiary ? hours('2 hours', 'Saa 2') : hours('2 hours', 'Saa 2'), [clear, T('This paper has three sections: A, B and C.', 'Karatasi hii ina sehemu tatu: A, B na C.'), T('Answer all the questions. Write neatly.', 'Jibu maswali yote. Andika kwa hati safi.')].join('\n'), [
        section(A, choose), ...many(20, () => question('mcq', { columns: 2 })),
        section(B, shortNote), ...many(10, () => question('short', { marks: 4, lines: 4 })),
        section(C, working), ...many(4, () => question('long', { marks: 10, lines: 12 })),
      ], 100);
    case 'mcq40':
      return base(hours('1 hour', 'Saa 1'), [clear, T('This paper has 40 questions. Answer all of them.', 'Karatasi hii ina maswali 40. Jibu yote.'), choose].join('\n'), many(40, () => question('mcq', { columns: 4 })), 40);
    case 'practical':
      return base(hours('2 hours', 'Saa 2'), [clear, T('Read the whole task before you start.', 'Soma kazi yote kabla ya kuanza.'), T('Work safely and keep your place tidy.', 'Fanya kazi kwa usalama na uweke mahali pako pasafi.')].join('\n'), [
        section(T('THE TASK', 'KAZI'), T('Describe the task here in one or two sentences.', 'Eleza kazi hapa kwa sentensi moja au mbili.')),
        question('long', { text: T('Plan your work. List the materials and the steps you will follow.', 'Panga kazi yako. Orodhesha vifaa na hatua utakazofuata.'), marks: 6, lines: 6 }),
        question('long', { text: T('Carry out the task. Your teacher will watch how you work.', 'Fanya kazi hiyo. Mwalimu atatazama unavyofanya.'), marks: 12, lines: 0, answer: T('Follows the plan (4). Uses tools and materials safely (4). Finishes on time with a neat result (4).', 'Anafuata mpango (4). Anatumia vifaa kwa usalama (4). Anamaliza kwa wakati na kwa unadhifu (4).') }),
        question('long', { text: T('Show your results in a drawing or a table.', 'Onyesha matokeo yako kwa mchoro au jedwali.'), marks: 7, lines: 10, space: 'blank' }),
        question('long', { text: T('What did you learn? What would you do better next time?', 'Umejifunza nini? Ungeboresha nini wakati mwingine?'), marks: 5, lines: 5 }),
      ], 30);
    case 'blank':
      return base('', [clear, space].join('\n'), [], null);
  }
}
