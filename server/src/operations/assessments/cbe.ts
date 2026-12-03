/**
 * CBE assessment building blocks: rubric presets, level maths, suggested strands and
 * the plain-language remark drafter. Pure functions, no database access.
 * Strand lists follow KICD curriculum designs as understood at build time; schools
 * can edit them (strands are data).
 */

export type Band = 'EE' | 'ME' | 'AE' | 'BE';
export interface RubricLevel {
  code: string;
  label: string;
  points: number;
  band: Band;
  descriptor: string;
  minPercent: number;
}
export interface Rubric {
  id: string;
  name: string;
  scale: 'cbe4' | 'jss8' | 'custom';
  levels: RubricLevel[]; // highest first
  maxPoints: number;
}

export const RUBRIC_PRESETS: Record<'cbe4' | 'jss8', { name: string; levels: RubricLevel[] }> = {
  cbe4: {
    name: 'CBE 4-level rubric',
    levels: [
      { code: 'EE', label: 'Exceeding Expectations', points: 4, band: 'EE', minPercent: 75, descriptor: 'Consistently goes beyond what is expected for the sub-strand and applies the competency in new situations.' },
      { code: 'ME', label: 'Meeting Expectations', points: 3, band: 'ME', minPercent: 50, descriptor: 'Demonstrates the expected competency for the sub-strand with confidence.' },
      { code: 'AE', label: 'Approaching Expectations', points: 2, band: 'AE', minPercent: 25, descriptor: 'Demonstrates some of the expected competency and is developing with support.' },
      { code: 'BE', label: 'Below Expectations', points: 1, band: 'BE', minPercent: 0, descriptor: 'Needs considerable support to demonstrate the expected competency.' },
    ],
  },
  jss8: {
    name: 'Junior School 8-point scale',
    levels: [
      { code: 'EE1', label: 'Exceeding Expectations 1', points: 8, band: 'EE', minPercent: 90, descriptor: 'Exceptional mastery; applies the competency creatively and independently.' },
      { code: 'EE2', label: 'Exceeding Expectations 2', points: 7, band: 'EE', minPercent: 75, descriptor: 'Very good mastery beyond the expected level.' },
      { code: 'ME1', label: 'Meeting Expectations 1', points: 6, band: 'ME', minPercent: 58, descriptor: 'Good, confident mastery of the expected competency.' },
      { code: 'ME2', label: 'Meeting Expectations 2', points: 5, band: 'ME', minPercent: 41, descriptor: 'Fair mastery of the expected competency.' },
      { code: 'AE1', label: 'Approaching Expectations 1', points: 4, band: 'AE', minPercent: 31, descriptor: 'Developing the competency; needs some support.' },
      { code: 'AE2', label: 'Approaching Expectations 2', points: 3, band: 'AE', minPercent: 21, descriptor: 'Beginning to show the competency; needs regular support.' },
      { code: 'BE1', label: 'Below Expectations 1', points: 2, band: 'BE', minPercent: 11, descriptor: 'Shows limited competency; needs close support.' },
      { code: 'BE2', label: 'Below Expectations 2', points: 1, band: 'BE', minPercent: 0, descriptor: 'Has not yet shown the competency; needs intensive support.' },
    ],
  },
};

/** Level for a score on a written test (percent thresholds from the rubric). */
export function levelForScore(r: Rubric, score: number, maxScore: number): RubricLevel {
  const pct = (100 * score) / maxScore;
  return r.levels.find((l) => pct >= l.minPercent) ?? r.levels[r.levels.length - 1];
}

/** Rescale points awarded under one rubric (max `fromMax`) onto another (`toMax`). Both start at 1. */
export function rescale(points: number, fromMax: number, toMax: number) {
  if (fromMax === toMax) return points;
  return 1 + ((points - 1) * (toMax - 1)) / (fromMax - 1);
}

/** Average points → rubric level (nearest level, halves round up). */
export function levelForAverage(r: Rubric, avg: number): RubricLevel {
  const p = Math.min(r.maxPoints, Math.max(1, Math.round(avg)));
  return r.levels.find((l) => l.points === p) ?? r.levels[r.levels.length - 1];
}

export const round2 = (n: number) => Math.round(n * 100) / 100;

// ───── Suggested strands (strand → sub-strands) per learning area
type StrandDef = [string, string[]];
export const SUGGESTED_STRANDS: Record<string, StrandDef[]> = {
  Mathematics: [
    ['Numbers', ['Whole numbers', 'Fractions', 'Decimals', 'Integers & squares']],
    ['Measurement', ['Length', 'Area', 'Mass & capacity', 'Time', 'Money']],
    ['Geometry', ['Lines & angles', '2D & 3D shapes', 'Position & direction']],
    ['Data Handling', ['Collecting & organising data', 'Graphs & charts', 'Probability']],
    ['Algebra', ['Patterns', 'Algebraic expressions', 'Linear equations']],
  ],
  English: [
    ['Listening & Speaking', ['Pronunciation & vocabulary', 'Oral narratives', 'Conversation & etiquette']],
    ['Reading', ['Reading fluency', 'Reading comprehension', 'Extensive reading']],
    ['Writing', ['Handwriting & spelling', 'Guided composition', 'Functional writing']],
    ['Grammar in Use', ['Nouns & pronouns', 'Verbs & tenses', 'Sentence structure']],
  ],
  Kiswahili: [
    ['Kusikiliza na Kuzungumza', ['Matamshi bora', 'Maamkizi na adabu', 'Hadithi']],
    ['Kusoma', ['Kusoma kwa ufasaha', 'Ufahamu', 'Kusoma kwa mapana']],
    ['Kuandika', ['Hati nadhifu', 'Insha', 'Barua']],
    ['Sarufi', ['Ngeli za nomino', 'Viambishi', 'Nyakati']],
  ],
  'Integrated Science': [
    ['Scientific Investigation', ['Laboratory safety', 'Apparatus & measurement', 'Scientific method']],
    ['Mixtures, Elements & Compounds', ['Mixtures & separation', 'Acids, bases & indicators']],
    ['Living Things & Their Environment', ['Cells & organisation', 'Human body systems', 'Reproduction']],
    ['Force & Energy', ['Electrical energy', 'Magnetism', 'Heat transfer']],
  ],
  'Science & Technology': [
    ['Living Things', ['Plants', 'Animals', 'Human health']],
    ['The Environment', ['Soil', 'Water', 'Weather']],
    ['Matter', ['States of matter', 'Mixtures']],
    ['Force & Energy', ['Light', 'Sound', 'Simple machines']],
    ['Computing Devices', ['Parts of a computer', 'Digital safety']],
  ],
  'Social Studies': [
    ['Natural & Built Environments', ['Maps & compass directions', 'Physical features', 'Weather & climate']],
    ['People & Population', ['Communities in Kenya', 'Culture & heritage']],
    ['Resources & Economic Activities', ['Farming', 'Trade', 'Transport & communication']],
    ['Political Systems & Governance', ['Citizenship', 'Children’s rights & responsibilities']],
  ],
  'Agriculture & Nutrition': [
    ['Conservation of Resources', ['Soil conservation', 'Water harvesting']],
    ['Food Production Processes', ['Crop production', 'Small livestock']],
    ['Nutrition & Hygiene', ['Balanced diet', 'Food preparation', 'Kitchen hygiene']],
  ],
  'Religious Education': [
    ['Creation', ['God the Creator', 'Caring for creation']],
    ['The Holy Scriptures', ['Bible / Qur’an stories', 'Moral lessons']],
    ['Christian / Muslim Living', ['Prayer & worship', 'Values: honesty, love, respect']],
  ],
  'Creative Arts': [
    ['Foundations of Creative Arts', ['Elements of art', 'Rhythm & melody']],
    ['Creating & Performing', ['Drawing & painting', 'Singing & dance', 'Games & movement']],
    ['Appreciation', ['Talking about art', 'Kenyan cultural expressions']],
  ],
  'Creative Arts & Sports': [
    ['Foundations of Creative Arts & Sports', ['Visual arts elements', 'Music theory basics', 'Fitness & wellness']],
    ['Creating & Performing', ['Drawing & design', 'Instrumental & vocal performance', 'Athletics & ball games']],
    ['Appreciation', ['Critique & reflection', 'Sports ethics & fair play']],
  ],
  'Pre-Technical Studies': [
    ['Foundations of Pre-Technical Studies', ['Safety in the workshop', 'Tools & equipment']],
    ['Communication in Pre-Technical Studies', ['Drawing instruments', 'Freehand sketching']],
    ['Materials for Production', ['Wood & metal', 'Plastics & fabrics']],
    ['Tools & Production', ['Measuring & marking out', 'Joining materials']],
    ['Entrepreneurship', ['Financial literacy', 'Business ideas']],
  ],
  'Environmental Activities': [
    ['Social Environment', ['My family', 'My school']],
    ['Natural Environment', ['Weather', 'Plants & animals', 'Water & soil']],
    ['Health Practices', ['Personal hygiene', 'Safety at home & school']],
  ],
  'Indigenous Language': [
    ['Listening & Speaking', ['Greetings', 'Songs & riddles']],
    ['Reading', ['Letter sounds', 'Simple stories']],
    ['Writing', ['Letter formation', 'Words & sentences']],
  ],
};

// ───── Remark drafting
export interface AreaSummary {
  name: string;
  avg: number; // on the active rubric
  band: Band;
}

const join = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

/**
 * Warm, plain-language drafts for the class teacher and principal. Built only from
 * the learner's own data (levels and attendance), never comparisons with classmates.
 */
export function draftRemarks(input: { firstName: string; gender: string | null; grade: number | null; areas: AreaSummary[]; attendanceRate: number | null }) {
  const { firstName: n, areas } = input;
  const he = input.gender === 'male' ? 'He' : input.gender === 'female' ? 'She' : n;
  const his = input.gender === 'male' ? 'his' : input.gender === 'female' ? 'her' : 'their';
  const young = input.grade != null && input.grade <= 4;
  if (!areas.length) {
    return {
      classTeacher: `${n} has settled into the term. Assessment records will be added to this report as learning areas are assessed.`,
      principal: `We look forward to seeing ${n}'s progress this term.`,
    };
  }
  const sorted = [...areas].sort((a, b) => b.avg - a.avg);
  const strengths = sorted.filter((a) => a.band === 'EE' || a.band === 'ME').slice(0, 2);
  const growth = sorted.filter((a) => a.band === 'AE' || a.band === 'BE').reverse().slice(0, 2);
  const mean = areas.reduce((s, a) => s + a.avg, 0) / areas.length;
  const top = sorted[0];
  const allStrong = !growth.length && areas.every((a) => a.band === 'EE');

  const parts: string[] = [];
  const opener = allStrong
    ? young ? `${n} has had a wonderful term and shines in every learning area.` : `${n} has had an excellent term, exceeding expectations across the learning areas.`
    : growth.length === 0
      ? young ? `${n} has had a happy and productive term.` : `${n} has had a good, steady term.`
      : growth.length >= 3 || mean < 2.2
        ? `${n} has worked through a challenging term and is making progress with support.`
        : `${n} has had a positive term with clear areas of progress.`;
  parts.push(opener);
  if (strengths.length && !allStrong) parts.push(`${he} shows real strength in ${join(strengths.map((s) => s.name))}${strengths[0].band === 'EE' ? ', going beyond what is expected' : ''}.`);
  else if (!strengths.length && top) parts.push(`${he} is doing best in ${top.name}.`);
  if (growth.length)
    parts.push(
      young
        ? `With a little more practice at home and school, ${n} will grow in ${join(growth.map((g) => g.name))}.`
        : `${his[0].toUpperCase() + his.slice(1)} next step is to build confidence in ${join(growth.map((g) => g.name))}; regular practice and asking questions in class will help.`,
    );
  else if (!allStrong) parts.push(`${he} should keep challenging ${input.gender === 'male' ? 'himself' : input.gender === 'female' ? 'herself' : 'themselves'} to reach Exceeding Expectations.`);
  const rate = input.attendanceRate;
  if (rate != null) {
    if (rate >= 95) parts.push(`Attendance has been excellent (${rate}%). Thank you for ${young ? 'bringing' : 'supporting'} ${n} to school every day.`);
    else if (rate >= 90) parts.push(`Attendance has been good at ${rate}%.`);
    else parts.push(`Attendance was ${rate}% this term; coming to school every day will help ${n} keep up.`);
  }

  const principal = allStrong
    ? `An outstanding term, ${n}. Keep shining!`
    : growth.length === 0
      ? `A commendable term, ${n}. Well done in ${top.name}; keep aiming higher.`
      : growth.length >= 3
        ? `${n}, we are proud of your effort. With steady support at home and school, next term will be better.`
        : `A pleasing term, ${n}. Keep up the good work in ${strengths[0]?.name ?? top.name} and put extra effort into ${growth[0].name}.`;
  return { classTeacher: parts.join(' '), principal };
}

export const KIND_LABEL: Record<string, string> = {
  formative: 'Formative',
  summative: 'Summative',
  project: 'Project',
  observation: 'Observation',
  written_test: 'Written test',
};
