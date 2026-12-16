import {
  FORMS, JUNIOR, K12_DEPARTMENTS, KCSE_SUBJECTS, LOWER, pick, PRE_PRIMARY, presetFor, SENIOR, SENIOR_DEPARTMENTS, suggestedPeriods, UPPER,
  type InstitutionType, type PresetSubject, type Stage,
} from './presets.js';

/**
 * What a school really runs. A Kenyan school is often more than one thing: primary with junior
 * school, junior with senior, Grade 10 beside the last Form 4s, CBE beside Cambridge. A school picks
 * its sections; its type, words, classes, subjects and departments follow from that.
 */
export type Curriculum = 'cbe' | '844' | 'cambridge' | 'tvet' | 'university';
export const SECTIONS = [
  'pre_primary', 'primary', 'junior', 'senior', 'forms',
  'cambridge_early', 'cambridge_primary', 'cambridge_lower', 'cambridge_igcse', 'cambridge_alevel',
  'tvet', 'college', 'university',
] as const;
export type Section = (typeof SECTIONS)[number];
export const isSection = (s: string): s is Section => (SECTIONS as readonly string[]).includes(s);

export interface LevelDef { name: string; stage: Stage; curriculum: Curriculum; section: Section; on: boolean }
export interface SubjectDef { name: string; code?: string; kind: PresetSubject['kind']; stages: Stage[]; offeredIn: string[]; pathway?: string; department: string | null; on: boolean }
export interface DepartmentDef { name: string; kind: string }

const years = (from: number, to: number, stage: Stage) => Array.from({ length: to - from + 1 }, (_, i) => ({ name: `Year ${from + i}`, stage }));

const INFO: Record<Section, { label: string; hint: string; curriculum: Curriculum; levels: { name: string; stage: Stage }[] }> = {
  pre_primary: { label: 'Pre-primary', hint: 'PP1 and PP2', curriculum: 'cbe', levels: PRE_PRIMARY },
  primary: { label: 'Primary', hint: 'Grade 1 to 6', curriculum: 'cbe', levels: [...LOWER, ...UPPER] },
  junior: { label: 'Junior school', hint: 'Grade 7 to 9', curriculum: 'cbe', levels: JUNIOR },
  senior: { label: 'Senior school', hint: 'Grade 10 to 12', curriculum: 'cbe', levels: SENIOR },
  forms: { label: '8-4-4 classes', hint: 'Form 1 to 4', curriculum: '844', levels: FORMS },
  cambridge_early: { label: 'Early years', hint: 'Nursery and Reception', curriculum: 'cambridge', levels: [{ name: 'Nursery', stage: 'pre_primary' }, { name: 'Reception', stage: 'pre_primary' }] },
  cambridge_primary: { label: 'Cambridge primary', hint: 'Year 1 to 6', curriculum: 'cambridge', levels: [...years(1, 3, 'lower_primary'), ...years(4, 6, 'upper_primary')] },
  cambridge_lower: { label: 'Lower secondary', hint: 'Year 7 to 9', curriculum: 'cambridge', levels: years(7, 9, 'junior') },
  cambridge_igcse: { label: 'IGCSE', hint: 'Year 10 and 11', curriculum: 'cambridge', levels: years(10, 11, 'secondary') },
  cambridge_alevel: { label: 'A Level', hint: 'Year 12 and 13', curriculum: 'cambridge', levels: years(12, 13, 'senior') },
  tvet: { label: 'TVET institute', hint: 'Levels 3 to 6', curriculum: 'tvet', levels: [{ name: 'Level 3', stage: 'tertiary' }, ...presetFor('tvet').levels] },
  college: { label: 'College', hint: 'Certificate and Diploma', curriculum: 'tvet', levels: presetFor('college').levels },
  university: { label: 'University', hint: 'Years 1 to 4 and above', curriculum: 'university', levels: [...presetFor('university').levels, { name: 'Year 5', stage: 'tertiary' }, { name: 'Year 6', stage: 'tertiary' }, { name: 'Masters', stage: 'tertiary' }, { name: 'PhD', stage: 'tertiary' }] },
};

const CAM = (name: string, ...stages: Stage[]): PresetSubject => ({ name, kind: 'subject', stages });
const CAM_OPT = (name: string, ...stages: Stage[]): PresetSubject => ({ ...CAM(name, ...stages), optional: true });
const CAMBRIDGE: PresetSubject[] = [
  CAM('Communication & Language', 'pre_primary'), CAM('Early Mathematics', 'pre_primary'), CAM('Understanding the World', 'pre_primary'), CAM('Creative Expression', 'pre_primary'),
  CAM('English', 'lower_primary', 'upper_primary', 'junior', 'secondary'),
  CAM('Mathematics', 'lower_primary', 'upper_primary', 'junior', 'secondary', 'senior'),
  CAM('Science', 'lower_primary', 'upper_primary', 'junior'),
  CAM('Kiswahili', 'lower_primary', 'upper_primary', 'junior', 'secondary'),
  CAM('Global Perspectives', 'upper_primary', 'junior'),
  CAM('Computing', 'lower_primary', 'upper_primary', 'junior'),
  CAM('Art & Design', 'lower_primary', 'upper_primary', 'junior', 'secondary'),
  CAM('Music', 'lower_primary', 'upper_primary', 'junior'),
  CAM('Physical Education', 'lower_primary', 'upper_primary', 'junior', 'secondary'),
  CAM('French', 'upper_primary', 'junior', 'secondary'),
  CAM('Geography', 'junior', 'secondary', 'senior'), CAM('History', 'junior', 'secondary', 'senior'),
  CAM('English Literature', 'secondary', 'senior'),
  CAM('Biology', 'secondary', 'senior'), CAM('Chemistry', 'secondary', 'senior'), CAM('Physics', 'secondary', 'senior'),
  CAM('Business Studies', 'secondary', 'senior'), CAM('Economics', 'secondary', 'senior'), CAM('Accounting', 'secondary', 'senior'),
  CAM('Computer Science', 'secondary', 'senior'),
  CAM_OPT('Religious Studies', 'junior', 'secondary'), CAM_OPT('German', 'junior', 'secondary'), CAM_OPT('Spanish', 'junior', 'secondary'), CAM_OPT('Drama', 'junior', 'secondary'),
  CAM_OPT('Sociology', 'secondary', 'senior'), CAM_OPT('Psychology', 'senior'), CAM_OPT('Further Mathematics', 'senior'), CAM_OPT('Environmental Management', 'secondary'),
];

const has = (s: Section[], ...x: Section[]) => x.some((k) => s.includes(k));
const cambridge = (s: Section[]) => s.some((k) => k.startsWith('cambridge'));
export const higher = (s: Section[]) => has(s, 'tvet', 'college', 'university');

/** Sections in their natural order, without repeats. Higher education stands alone. */
export function tidySections(list: string[]): Section[] {
  const clean = SECTIONS.filter((s) => list.includes(s));
  const top = clean.find((s) => s === 'university' || s === 'college' || s === 'tvet');
  return top ? [top] : clean;
}

/** The type of institution those sections add up to. It decides the words and the role names. */
export function typeFor(sections: Section[]): InstitutionType {
  if (has(sections, 'university')) return 'university';
  if (has(sections, 'college')) return 'college';
  if (has(sections, 'tvet')) return 'tvet';
  const low = has(sections, 'pre_primary', 'primary'), junior = has(sections, 'junior'), up = has(sections, 'senior', 'forms');
  if (cambridge(sections)) return low || junior || up ? 'combined' : 'international';
  if (up) return low || junior ? 'combined' : has(sections, 'senior') ? 'senior' : 'secondary';
  if (junior) return low ? 'comprehensive' : 'junior';
  return 'primary';
}

/** The sections a school of this type has when it has not said (older sign-ups, TVET, universities). */
export function sectionsFor(type: InstitutionType): Section[] {
  const map: Record<InstitutionType, Section[]> = {
    primary: ['pre_primary', 'primary'], comprehensive: ['pre_primary', 'primary', 'junior'], junior: ['junior'], senior: ['senior'], secondary: ['forms'],
    combined: ['pre_primary', 'primary', 'junior', 'senior'], international: ['cambridge_early', 'cambridge_primary', 'cambridge_lower', 'cambridge_igcse'],
    tvet: ['tvet'], college: ['college'], university: ['university'],
  };
  return map[type] ?? map.comprehensive;
}

export function curriculumLabel(sections: Section[]): string {
  if (has(sections, 'university')) return 'University (semester system)';
  if (higher(sections)) return 'CBET (KNQF Levels 3–6)';
  const out: string[] = [];
  if (has(sections, 'pre_primary', 'primary', 'junior', 'senior')) out.push('CBE');
  if (has(sections, 'forms')) out.push('8-4-4');
  if (cambridge(sections)) out.push('Cambridge');
  return out.join(' and ') || 'CBE';
}

/** Which section a level belongs to, from what is stored about it. */
export function sectionOf(stage: string, curriculum: string | null | undefined, type?: string | null): Section {
  if (stage === 'tertiary') return type === 'university' || type === 'college' ? type : 'tvet';
  if (curriculum === 'cambridge')
    return stage === 'pre_primary' ? 'cambridge_early' : stage === 'junior' ? 'cambridge_lower' : stage === 'secondary' ? 'cambridge_igcse' : stage === 'senior' ? 'cambridge_alevel' : 'cambridge_primary';
  return stage === 'lower_primary' || stage === 'upper_primary' ? 'primary' : stage === 'secondary' ? 'forms' : (stage as Section);
}

/**
 * Is this class running in this year? The last Form 1s joined in 2024, so the last KCSE is 2027;
 * the first Grade 10s joined in 2026. Classes that are not running are offered but not ticked.
 */
function running(name: string, section: Section, year: number) {
  const n = Number(name.match(/\d+/)?.[0] ?? 0);
  if (section === 'forms') return n >= year - 2023 && n <= 4;
  if (section === 'senior') return year >= 2026 ? n <= 10 + (year - 2026) : n === 10;
  if (section === 'university') return n >= 1 && n <= 4;
  if (section === 'tvet') return n >= 4;
  return true;
}

/** The department a subject usually sits in, among those this school has. */
export function departmentFor(name: string, departments: string[]): string | null {
  const n = name.toLowerCase();
  const find = (...re: RegExp[]) => re.map((r) => departments.find((d) => r.test(d))).find(Boolean) ?? null;
  if (/music|dance|theatre|film|drama|fine art|creative|art &|\bart\b|sport|physical education/.test(n)) return find(/^creative/i);
  if (/literature|english|kiswahili|fasihi|language|french|german|arabic|chinese|spanish|sign language|communication/.test(n)) return find(/^language/i);
  if (/math|calculus|statistic/.test(n)) return find(/^math/i);
  if (/pre-technical|agricultur|home science|comput|ict|technical|technolog(y|ies)$|aviation|electric|woodwork|metalwork|mechanic|construction/.test(n) && !/^science/.test(n)) return find(/^technical/i, /^science/i);
  if (/biology|chemistry|physics|science|environment|nutrition|health/.test(n)) return find(/^science/i);
  return find(/^humanities/i);
}

/** Everything suggested for a school with these sections, joined where two systems share a subject. */
export function structureFor(sectionsIn: string[], year: number) {
  const sections = tidySections(sectionsIn);
  const type = typeFor(sections);
  const base = presetFor(type);
  const top = higher(sections);
  const levels: LevelDef[] = sections.flatMap((section) => INFO[section].levels.map((l) => ({ ...l, section, curriculum: INFO[section].curriculum, on: running(l.name, section, year) })));
  const departments: DepartmentDef[] = (top ? base.departments : has(sections, 'senior', 'forms', 'cambridge_igcse', 'cambridge_alevel') ? SENIOR_DEPARTMENTS : K12_DEPARTMENTS).map((name) => ({
    name,
    kind: /^School of /.test(name) ? 'school' : ['Administration', 'Registry', 'Finance Office', 'Guidance & Counselling'].includes(name) ? 'administrative' : 'academic',
  }));
  const names = departments.map((d) => d.name);
  const merged = new Map<string, SubjectDef>();
  const add = (list: PresetSubject[], curriculum: Curriculum, stages: Stage[]) =>
    list.forEach((s) => {
      const at = s.stages.filter((x) => stages.includes(x));
      if (!at.length) return;
      const now = merged.get(s.name);
      const pairs = at.map((x) => `${curriculum}:${x}`);
      if (now) {
        now.stages = [...new Set([...now.stages, ...at])];
        now.offeredIn = [...new Set([...now.offeredIn, ...pairs])];
        now.on ||= !s.optional;
      } else
        merged.set(s.name, {
          name: s.name, code: s.code, kind: s.kind, stages: at, offeredIn: pairs, pathway: s.pathway, on: !s.optional,
          department: s.department ?? (top ? null : departmentFor(s.name, names)),
        });
    });
  const stagesOf = (c: Curriculum) => [...new Set(levels.filter((l) => l.curriculum === c).map((l) => l.stage))];
  if (top) add(base.subjects, INFO[sections[0]].curriculum, ['tertiary']);
  else {
    add(pick(stagesOf('cbe')), 'cbe', stagesOf('cbe'));
    if (sections.includes('forms')) add(KCSE_SUBJECTS, '844', ['secondary']);
    add(CAMBRIDGE, 'cambridge', stagesOf('cambridge'));
    // In a mixed school "learning area" and "subject" side by side would only confuse.
    if (type === 'combined' || type === 'international') merged.forEach((s) => (s.kind = 'subject'));
  }
  const upperOnly = !has(sections, 'pre_primary', 'primary', 'junior') && has(sections, 'senior', 'forms');
  return { sections, type, curriculum: curriculumLabel(sections), periodKind: base.periodKind, levels, subjects: [...merged.values()], departments, periods: suggestedPeriods(base.periodKind, year, upperOnly) };
}

/** The choices on the sign-up page. After 2027 no 8-4-4 class is left, so it stops being offered. */
export function sectionChoices(year: number) {
  return SECTIONS.filter((s) => s !== 'forms' || year <= 2027).map((key) => {
    const i = INFO[key];
    const now = i.levels.filter((l) => running(l.name, key, year)).map((l) => l.name);
    const hint = key === 'forms' ? now.join(' and ') + (year === 2027 ? ', the last KCSE class' : '') : i.hint;
    return { key, label: i.label, hint, system: i.curriculum };
  });
}
export const sectionLabel = (s: string) => (isSection(s) ? INFO[s].label : s);

/** The school year being planned: from November schools are setting up the next one. */
export const planningYear = (now: Date) => (now.getUTCMonth() >= 10 ? now.getUTCFullYear() + 1 : now.getUTCFullYear());
