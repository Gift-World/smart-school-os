/**
 * Starter academic structures per institution type. These are *suggestions*
 * applied once during onboarding and fully editable afterwards. CBE learning areas
 * reflect the rationalised KICD structure as understood at build time; schools must
 * verify against current KICD curriculum designs.
 */
export type Stage = 'pre_primary' | 'lower_primary' | 'upper_primary' | 'junior' | 'senior' | 'secondary' | 'tertiary';
export type InstitutionType = 'primary' | 'comprehensive' | 'junior' | 'senior' | 'secondary' | 'tvet' | 'college' | 'university';

export interface Preset {
  periodKind: 'term' | 'semester';
  levels: { name: string; stage: Stage }[];
  subjects: { name: string; kind: 'learning_area' | 'subject' | 'unit' | 'course'; stages: Stage[] }[];
  departments: string[];
}

const PRE_PRIMARY = [
  { name: 'PP1', stage: 'pre_primary' as const },
  { name: 'PP2', stage: 'pre_primary' as const },
];
const LOWER = [1, 2, 3].map((g) => ({ name: `Grade ${g}`, stage: 'lower_primary' as const }));
const UPPER = [4, 5, 6].map((g) => ({ name: `Grade ${g}`, stage: 'upper_primary' as const }));
const JUNIOR = [7, 8, 9].map((g) => ({ name: `Grade ${g}`, stage: 'junior' as const }));
const SENIOR = [10, 11, 12].map((g) => ({ name: `Grade ${g}`, stage: 'senior' as const }));

const LA = (name: string, ...stages: Stage[]) => ({ name, kind: 'learning_area' as const, stages });
const SUB = (name: string, ...stages: Stage[]) => ({ name, kind: 'subject' as const, stages });

const CBE_AREAS = [
  LA('Language Activities', 'pre_primary'),
  LA('Mathematical Activities', 'pre_primary'),
  LA('Environmental Activities', 'pre_primary', 'lower_primary'),
  LA('Creative Activities', 'pre_primary', 'lower_primary'),
  LA('Religious Activities', 'pre_primary'),
  LA('Indigenous Language', 'lower_primary'),
  LA('English', 'lower_primary', 'upper_primary', 'junior', 'senior'),
  LA('Kiswahili', 'lower_primary', 'upper_primary', 'junior', 'senior'),
  LA('Mathematics', 'lower_primary', 'upper_primary', 'junior', 'senior'),
  LA('Religious Education', 'lower_primary', 'upper_primary', 'junior'),
  LA('Science & Technology', 'upper_primary'),
  LA('Agriculture & Nutrition', 'upper_primary', 'junior'),
  LA('Social Studies', 'upper_primary', 'junior'),
  LA('Creative Arts', 'upper_primary'),
  LA('Integrated Science', 'junior'),
  LA('Pre-Technical Studies', 'junior'),
  LA('Creative Arts & Sports', 'junior'),
  LA('Community Service Learning', 'senior'),
  LA('Physical Education', 'senior'),
  SUB('Biology', 'senior'),
  SUB('Chemistry', 'senior'),
  SUB('Physics', 'senior'),
  SUB('Computer Science', 'senior'),
  SUB('History & Citizenship', 'senior'),
  SUB('Geography', 'senior'),
  SUB('Business Studies', 'senior'),
  SUB('Literature in English', 'senior'),
  SUB('Fine Arts', 'senior'),
  SUB('Music & Dance', 'senior'),
  SUB('Sports & Recreation', 'senior'),
];

const pick = (stages: Stage[]) => CBE_AREAS.filter((s) => s.stages.some((st) => stages.includes(st)));

const K12_DEPARTMENTS = ['Languages', 'Mathematics', 'Sciences', 'Humanities', 'Creative Arts & Sports', 'Administration'];

export function presetFor(type: InstitutionType): Preset {
  switch (type) {
    case 'primary':
      return { periodKind: 'term', levels: [...PRE_PRIMARY, ...LOWER, ...UPPER], subjects: pick(['pre_primary', 'lower_primary', 'upper_primary']), departments: K12_DEPARTMENTS };
    case 'comprehensive':
      return { periodKind: 'term', levels: [...PRE_PRIMARY, ...LOWER, ...UPPER, ...JUNIOR], subjects: pick(['pre_primary', 'lower_primary', 'upper_primary', 'junior']), departments: K12_DEPARTMENTS };
    case 'junior':
      return { periodKind: 'term', levels: JUNIOR, subjects: pick(['junior']), departments: K12_DEPARTMENTS };
    case 'senior':
      return { periodKind: 'term', levels: SENIOR, subjects: pick(['senior']), departments: K12_DEPARTMENTS };
    case 'secondary': {
      const forms = [1, 2, 3, 4].map((f) => ({ name: `Form ${f}`, stage: 'secondary' as const }));
      const subs = ['English', 'Kiswahili', 'Mathematics', 'Biology', 'Chemistry', 'Physics', 'History & Government', 'Geography', 'CRE', 'Business Studies', 'Agriculture', 'Computer Studies'].map((n) =>
        SUB(n, 'secondary', 'senior'),
      );
      return { periodKind: 'term', levels: [...SENIOR, ...forms], subjects: subs, departments: K12_DEPARTMENTS };
    }
    case 'tvet':
    case 'college':
      return {
        periodKind: 'term',
        levels: ['Level 4 (Artisan)', 'Level 5 (Certificate)', 'Level 6 (Diploma)'].map((name) => ({ name, stage: 'tertiary' as const })),
        subjects: ['Communication Skills', 'Entrepreneurship', 'Digital Literacy', 'Occupational Safety & Health'].map((n) => ({ name: n, kind: 'unit' as const, stages: ['tertiary' as Stage] })),
        departments: ['ICT', 'Business', 'Engineering', 'Hospitality', 'Administration'],
      };
    case 'university':
      return {
        periodKind: 'semester',
        levels: [1, 2, 3, 4].map((y) => ({ name: `Year ${y}`, stage: 'tertiary' as const })),
        subjects: ['Communication Skills', 'Introduction to Computing', 'HIV/AIDS & Society', 'Entrepreneurship'].map((n) => ({ name: n, kind: 'course' as const, stages: ['tertiary' as Stage] })),
        departments: ['School of Business', 'School of Computing', 'School of Education', 'Registry'],
      };
  }
}

/** Suggested calendar for a year. Editable: schools must align with the MoE/senate calendar. */
export function suggestedPeriods(kind: 'term' | 'semester', year: number) {
  if (kind === 'semester')
    return [
      { name: 'Semester 1', startsOn: `${year}-01-12`, endsOn: `${year}-04-30` },
      { name: 'Semester 2', startsOn: `${year}-05-11`, endsOn: `${year}-08-28` },
      { name: 'Semester 3', startsOn: `${year}-09-07`, endsOn: `${year}-12-18` },
    ];
  return [
    { name: 'Term 1', startsOn: `${year}-01-05`, endsOn: `${year}-04-02` },
    { name: 'Term 2', startsOn: `${year}-04-27`, endsOn: `${year}-07-31` },
    { name: 'Term 3', startsOn: `${year}-08-24`, endsOn: `${year}-10-30` },
  ];
}
