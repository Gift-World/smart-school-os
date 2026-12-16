import { termsFor } from './terms';

/**
 * Screens are written in everyday school words. say() turns them into the words this institution
 * uses: learners → students at a high school, teachers → lecturers and departments → schools at a
 * university. Only the fixed words of a sentence change, never names or anything people typed.
 *   say('Learners who need help')      say`${n} learners in ${className}`
 */
type Pair = [RegExp, string];
let pairs: Pair[] = [];

export function setWords(type: string | null | undefined, divisionWord?: string | null) {
  const t = termsFor(type, 'en', divisionWord);
  const add = (from: string, to: string) => {
    if (from === to) return;
    const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
    // {learners} in a translated sentence is a slot to fill, not a word to change.
    pairs.push([new RegExp(`(?<![{\\w])${from}\\b`, 'g'), to], [new RegExp(`(?<![{\\w])${cap(from)}\\b`, 'g'), cap(to)]);
  };
  pairs = [];
  if (!type) return;
  const top = type === 'university' || type === 'college' || type === 'tvet';
  add('class teachers', type === 'university' ? 'cohort coordinators' : top ? `class ${t.teachers}` : 'class teachers');
  add('class teacher', type === 'university' ? 'cohort coordinator' : top ? `class ${t.teacher}` : 'class teacher');
  add('learning areas', t.subjects);
  add('learning area', t.subject);
  add('learners', t.learners);
  add('learner', t.learner);
  add('teachers', t.teachers);
  add('teacher', t.teacher);
  add('heads of department', `${t.divisionHead.toLowerCase()}s`);
  add('head of department', t.divisionHead.toLowerCase());
  add('departments', t.divisions);
  add('department', t.division);
  if (!top) return;
  add('classes', t.classes);
  add('class', t.klass);
  add('parents', 'parents and sponsors');
  add('guardians', t.guardians);
  add('guardian', t.guardian);
  add('homework', t.homework);
  for (const w of ['this', 'last', 'next', 'per', 'each', 'the', 'current', 'a']) add(`${w} term`, `${w} ${t.period}`);
  // "Heads of department" was already turned into deans above; anything else keeps its meaning.
}

const swap = (s: string) => pairs.reduce((out, [re, to]) => out.replace(re, to), s);
export function say(text: string | TemplateStringsArray, ...values: unknown[]): string {
  if (typeof text === 'string') return swap(text);
  return text.reduce((out, part, i) => out + swap(part) + (i < values.length ? String(values[i]) : ''), '');
}
