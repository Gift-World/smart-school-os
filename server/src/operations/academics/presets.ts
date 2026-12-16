/**
 * Starter academic structures per institution type. These are *suggestions*
 * applied once during onboarding and fully editable afterwards. CBE learning areas
 * reflect the rationalised KICD structure as understood at build time; schools must
 * verify against current KICD curriculum designs, the KNQF / TVET CDACC occupational
 * standards (TVET) and their senate-approved programmes (universities).
 */
export type Stage = 'pre_primary' | 'lower_primary' | 'upper_primary' | 'junior' | 'senior' | 'secondary' | 'tertiary';
export type InstitutionType = 'primary' | 'comprehensive' | 'junior' | 'senior' | 'secondary' | 'combined' | 'international' | 'tvet' | 'college' | 'university';

/** CBE Senior School pathways (Grade 10–12). */
export type Pathway = 'STEM' | 'Social Sciences' | 'Arts & Sports Science';

export interface PresetSubject {
  name: string;
  kind: 'learning_area' | 'subject' | 'unit' | 'course';
  stages: Stage[];
  /** Unit / course code, e.g. "CSC 211" (TVET and university). */
  code?: string;
  /** Senior School pathway an elective belongs to; core subjects have none. */
  pathway?: Pathway;
  /** Department, trade or school that usually offers it (TVET / university). */
  department?: string;
  /** Not every school offers it: shown in the list, but not ticked to begin with. */
  optional?: boolean;
}

export interface Preset {
  periodKind: 'term' | 'semester';
  levels: { name: string; stage: Stage }[];
  subjects: PresetSubject[];
  departments: string[];
}

export const PRE_PRIMARY = [
  { name: 'PP1', stage: 'pre_primary' as const },
  { name: 'PP2', stage: 'pre_primary' as const },
];
export const LOWER = [1, 2, 3].map((g) => ({ name: `Grade ${g}`, stage: 'lower_primary' as const }));
export const UPPER = [4, 5, 6].map((g) => ({ name: `Grade ${g}`, stage: 'upper_primary' as const }));
export const JUNIOR = [7, 8, 9].map((g) => ({ name: `Grade ${g}`, stage: 'junior' as const }));
export const SENIOR = [10, 11, 12].map((g) => ({ name: `Grade ${g}`, stage: 'senior' as const }));
export const FORMS = [1, 2, 3, 4].map((f) => ({ name: `Form ${f}`, stage: 'secondary' as const }));

const LA = (name: string, ...stages: Stage[]): PresetSubject => ({ name, kind: 'learning_area', stages });
const SUB = (name: string, ...stages: Stage[]): PresetSubject => ({ name, kind: 'subject', stages });
const ELECTIVE = (name: string, pathway: Pathway): PresetSubject => ({ name, kind: 'subject', stages: ['senior'], pathway });
const RARE = (name: string, pathway: Pathway): PresetSubject => ({ ...ELECTIVE(name, pathway), optional: true });

const CBE_AREAS: PresetSubject[] = [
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
  // Senior School core (every pathway)
  LA('Community Service Learning', 'senior'),
  // Learners outside STEM take Essential Mathematics instead of (core) Mathematics.
  LA('Essential Mathematics', 'senior'),
  LA('ICT Skills', 'senior'),
  LA('Physical Education', 'senior'),
  // Senior School electives by pathway (learners take three)
  ELECTIVE('Biology', 'STEM'),
  ELECTIVE('Chemistry', 'STEM'),
  ELECTIVE('Physics', 'STEM'),
  ELECTIVE('Computer Science', 'STEM'),
  ELECTIVE('Agriculture', 'STEM'),
  ELECTIVE('History & Citizenship', 'Social Sciences'),
  ELECTIVE('Geography', 'Social Sciences'),
  ELECTIVE('Business Studies', 'Social Sciences'),
  ELECTIVE('Christian Religious Education', 'Social Sciences'),
  ELECTIVE('Literature in English', 'Social Sciences'),
  ELECTIVE('Fine Arts', 'Arts & Sports Science'),
  ELECTIVE('Music & Dance', 'Arts & Sports Science'),
  ELECTIVE('Theatre & Film', 'Arts & Sports Science'),
  ELECTIVE('Sports & Recreation', 'Arts & Sports Science'),
  // Offered where the school has the teachers and the workshops.
  RARE('General Science', 'STEM'),
  RARE('Home Science', 'STEM'),
  RARE('Building Construction', 'STEM'),
  RARE('Electricity', 'STEM'),
  RARE('Metalwork', 'STEM'),
  RARE('Woodwork', 'STEM'),
  RARE('Power Mechanics', 'STEM'),
  RARE('Aviation', 'STEM'),
  RARE('Marine & Fisheries Technology', 'STEM'),
  RARE('Media Technology', 'STEM'),
  RARE('Fasihi ya Kiswahili', 'Social Sciences'),
  RARE('Indigenous Languages', 'Social Sciences'),
  RARE('Kenyan Sign Language', 'Social Sciences'),
  RARE('Islamic Religious Education', 'Social Sciences'),
  RARE('Hindu Religious Education', 'Social Sciences'),
  RARE('French', 'Social Sciences'),
  RARE('German', 'Social Sciences'),
  RARE('Arabic', 'Social Sciences'),
  RARE('Mandarin Chinese', 'Social Sciences'),
];

export const pick = (stages: Stage[]) => CBE_AREAS.filter((s) => s.stages.some((st) => stages.includes(st)));

export const K12_DEPARTMENTS = ['Languages', 'Mathematics', 'Sciences', 'Humanities', 'Creative Arts & Sports', 'Administration'];
export const SENIOR_DEPARTMENTS = ['Languages', 'Mathematics', 'Sciences', 'Technical & Applied Sciences', 'Humanities & Social Sciences', 'Creative Arts & Sports', 'Guidance & Counselling', 'Administration'];

/** 8-4-4 (KCSE) subjects. Kenya is phasing 8-4-4 out as CBE reaches Senior School. */
export const KCSE_SUBJECTS = ['English', 'Kiswahili', 'Mathematics', 'Biology', 'Chemistry', 'Physics', 'History & Government', 'Geography', 'CRE', 'IRE', 'Business Studies', 'Agriculture', 'Home Science', 'Computer Studies'].map((n) =>
  SUB(n, 'secondary'),
);

const U = (code: string, name: string, department: string, kind: 'unit' | 'course' = 'unit'): PresetSubject => ({ name, code, kind, stages: ['tertiary'], department });

/** KNQF Level 4–6 programmes: common units plus a starter set of trade units per department. */
export const TVET_UNITS: PresetSubject[] = [
  U('CMS 101', 'Communication Skills', 'Liberal Studies'),
  U('ENT 102', 'Entrepreneurship', 'Liberal Studies'),
  U('DLT 103', 'Digital Literacy', 'Liberal Studies'),
  U('OSH 104', 'Occupational Safety & Health', 'Liberal Studies'),
  U('ICT 601', 'Computer Networking', 'ICT'),
  U('ICT 602', 'Database Management', 'ICT'),
  U('ICT 603', 'Web Design & Development', 'ICT'),
  U('ICT 604', 'Systems Analysis & Design', 'ICT'),
  U('EEE 501', 'Electrical Installation Technology', 'Electrical & Electronic Engineering'),
  U('EEE 502', 'Electrical Principles', 'Electrical & Electronic Engineering'),
  U('EEE 503', 'Technical Drawing', 'Electrical & Electronic Engineering'),
  U('EEE 504', 'Workshop Technology', 'Electrical & Electronic Engineering'),
  U('BCE 501', 'Plumbing Technology', 'Building & Civil Engineering'),
  U('BCE 502', 'Pipe Fitting & Installation', 'Building & Civil Engineering'),
  U('BCE 503', 'Building Materials', 'Building & Civil Engineering'),
  U('HOS 401', 'Food Production', 'Hospitality & Institutional Management'),
  U('HOS 402', 'Food & Beverage Service', 'Hospitality & Institutional Management'),
  U('HOS 403', 'Kitchen Hygiene & Safety', 'Hospitality & Institutional Management'),
  U('BUS 601', 'Principles of Management', 'Business Studies'),
  U('BUS 602', 'Financial Accounting', 'Business Studies'),
  U('BUS 603', 'Business Law', 'Business Studies'),
  U('BUS 604', 'Principles of Marketing', 'Business Studies'),
];

/** Starter course units for a university (common university units, computing and business). */
export const UNIVERSITY_UNITS: PresetSubject[] = [
  U('UCU 101', 'Communication Skills', 'Common University Units', 'course'),
  U('UCU 102', 'HIV/AIDS & Society', 'Common University Units', 'course'),
  U('UCU 103', 'Entrepreneurship & Innovation', 'Common University Units', 'course'),
  U('MAT 111', 'Calculus I', 'School of Computing & Informatics', 'course'),
  U('CSC 111', 'Introduction to Programming', 'School of Computing & Informatics', 'course'),
  U('CSC 112', 'Discrete Mathematics', 'School of Computing & Informatics', 'course'),
  U('CSC 113', 'Computer Organisation', 'School of Computing & Informatics', 'course'),
  U('CSC 211', 'Data Structures & Algorithms', 'School of Computing & Informatics', 'course'),
  U('CSC 212', 'Object-Oriented Programming', 'School of Computing & Informatics', 'course'),
  U('CSC 213', 'Database Systems', 'School of Computing & Informatics', 'course'),
  U('STA 211', 'Probability & Statistics', 'School of Computing & Informatics', 'course'),
  U('CSC 311', 'Operating Systems', 'School of Computing & Informatics', 'course'),
  U('CSC 312', 'Computer Networks', 'School of Computing & Informatics', 'course'),
  U('CSC 313', 'Software Engineering', 'School of Computing & Informatics', 'course'),
  U('CSC 314', 'Mobile Application Development', 'School of Computing & Informatics', 'course'),
  U('CSC 411', 'Artificial Intelligence', 'School of Computing & Informatics', 'course'),
  U('CSC 412', 'Distributed Systems', 'School of Computing & Informatics', 'course'),
  U('CSC 413', 'Information Security', 'School of Computing & Informatics', 'course'),
  U('CSC 499', 'Final Year Project', 'School of Computing & Informatics', 'course'),
  U('BCM 111', 'Principles of Accounting', 'School of Business & Economics', 'course'),
  U('BCM 112', 'Microeconomics', 'School of Business & Economics', 'course'),
  U('BCM 113', 'Business Mathematics', 'School of Business & Economics', 'course'),
  U('BCM 114', 'Introduction to Management', 'School of Business & Economics', 'course'),
  U('BCM 211', 'Financial Accounting', 'School of Business & Economics', 'course'),
  U('BCM 212', 'Business Law', 'School of Business & Economics', 'course'),
  U('BCM 213', 'Principles of Marketing', 'School of Business & Economics', 'course'),
  U('BCM 214', 'Macroeconomics', 'School of Business & Economics', 'course'),
];

/** The whole starter list for a type of school. Schools that mix sections use sections.ts instead. */
export function presetFor(type: InstitutionType): Preset {
  switch (type) {
    case 'combined':
      return { ...presetFor('comprehensive'), levels: [...PRE_PRIMARY, ...LOWER, ...UPPER, ...JUNIOR, ...SENIOR], subjects: CBE_AREAS, departments: SENIOR_DEPARTMENTS };
    case 'international':
      return { periodKind: 'term', levels: [], subjects: [], departments: SENIOR_DEPARTMENTS };
    case 'primary':
      return { periodKind: 'term', levels: [...PRE_PRIMARY, ...LOWER, ...UPPER], subjects: pick(['pre_primary', 'lower_primary', 'upper_primary']), departments: K12_DEPARTMENTS };
    case 'comprehensive':
      return { periodKind: 'term', levels: [...PRE_PRIMARY, ...LOWER, ...UPPER, ...JUNIOR], subjects: pick(['pre_primary', 'lower_primary', 'upper_primary', 'junior']), departments: K12_DEPARTMENTS };
    case 'junior':
      return { periodKind: 'term', levels: JUNIOR, subjects: pick(['junior']), departments: K12_DEPARTMENTS };
    case 'senior':
      return { periodKind: 'term', levels: SENIOR, subjects: pick(['senior']), departments: SENIOR_DEPARTMENTS };
    case 'secondary':
      // 8-4-4 (Form 1–4, KCSE). Being phased out as CBE learners reach Senior School.
      return {
        periodKind: 'term',
        levels: FORMS,
        subjects: KCSE_SUBJECTS,
        departments: ['Languages', 'Mathematics', 'Sciences', 'Humanities', 'Technical & Applied Subjects', 'Guidance & Counselling', 'Administration'],
      };
    case 'tvet':
    case 'college':
      return {
        periodKind: 'term',
        levels: ['Level 4 (Artisan)', 'Level 5 (Craft Certificate)', 'Level 6 (Diploma)'].map((name) => ({ name, stage: 'tertiary' as const })),
        subjects: TVET_UNITS,
        departments: ['ICT', 'Electrical & Electronic Engineering', 'Building & Civil Engineering', 'Hospitality & Institutional Management', 'Business Studies', 'Liberal Studies', 'Administration'],
      };
    case 'university':
      return {
        periodKind: 'semester',
        levels: [1, 2, 3, 4].map((y) => ({ name: `Year ${y}`, stage: 'tertiary' as const })),
        subjects: UNIVERSITY_UNITS,
        departments: ['School of Computing & Informatics', 'School of Business & Economics', 'School of Education', 'Common University Units', 'Registry', 'Finance Office', 'Administration'],
      };
  }
}

/** Department kind for the departments table (schools and faculties vs offices). */
export function departmentKind(name: string): 'academic' | 'administrative' | 'faculty' | 'school' {
  if (/^School of /.test(name)) return 'school';
  if (/^Faculty of /.test(name)) return 'faculty';
  if (['Administration', 'Registry', 'Finance Office', 'Guidance & Counselling'].includes(name)) return 'administrative';
  return 'academic';
}

/** Suggested calendar for a year. Editable: schools must align with the MoE/senate calendar. */
/** Ministry of Education dates where they are published (2027: circular of 19 October 2026). */
export function suggestedPeriods(kind: 'term' | 'semester', year: number, upperOnly = false) {
  if (kind === 'semester')
    return [
      { name: 'Semester 1', startsOn: `${year}-01-12`, endsOn: `${year}-04-30` },
      { name: 'Semester 2', startsOn: `${year}-05-11`, endsOn: `${year}-08-28` },
      { name: 'Semester 3', startsOn: `${year}-09-07`, endsOn: `${year}-12-18` },
    ];
  if (year === 2027)
    return [
      { name: 'Term 1', startsOn: '2027-01-04', endsOn: upperOnly ? '2027-04-02' : '2027-04-09' },
      { name: 'Term 2', startsOn: '2027-05-03', endsOn: '2027-07-30' },
      { name: 'Term 3', startsOn: '2027-08-30', endsOn: '2027-11-05' },
    ];
  return [
    { name: 'Term 1', startsOn: `${year}-01-05`, endsOn: `${year}-04-02` },
    { name: 'Term 2', startsOn: `${year}-04-27`, endsOn: `${year}-07-31` },
    { name: 'Term 3', startsOn: `${year}-08-24`, endsOn: `${year}-10-30` },
  ];
}
