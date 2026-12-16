/** Mirrors server/src/operations/papers/content.ts. */
export type QType = 'mcq' | 'short' | 'long' | 'truefalse' | 'blanks' | 'matching';
export interface Part { id: string; text: string; marks: number; lines: number; answer: string }
export interface Picture { id: string; size: 'small' | 'medium' | 'full'; ratio: number }
export interface Question {
  id: string; kind: 'q'; type: QType; text: string; marks: number; image: Picture | null; answer: string;
  options: string[]; correct: number | null; columns: 1 | 2 | 4; isTrue: boolean | null; lines: number; space: 'lines' | 'blank';
  pairs: { left: string; right: string }[]; parts: Part[];
}
export interface Section { id: string; kind: 'section'; title: string; note: string }
export type Item = Question | Section;
export interface Content {
  v: 1; lang: 'en' | 'sw';
  header: { classLabel: string; term: string; time: string; instructions: string; boxes: boolean };
  look: { style: 'classic' | 'modern' | 'compact'; lines: boolean; logo: boolean; setBy: boolean };
  target: number | null;
  items: Item[];
}
export type PaperStatus = 'draft' | 'submitted' | 'changes_requested' | 'approved';
export interface PaperCard {
  id: string; title: string; subjectId: string; subjectName: string; classId: string | null; className: string | null; setterName: string | null; setterGone: boolean;
  status: PaperStatus; dueOn: string | null; createdAt: string; mine: boolean; locked: boolean;
  can: { edit: boolean; submit: boolean; withdraw: boolean; print: boolean; approve: boolean; askChanges: boolean; reassign: boolean; remove: boolean };
  totalMarks?: number; questionCount?: number; reviewNote?: string | null; askedBy?: string | null; submittedAt?: string | null; reviewedByName?: string | null; reviewedAt?: string | null; updatedAt?: string;
}
export interface School { name: string; type: string; motto: string | null; phone: string | null; email: string | null; logoUrl: string | null; primaryColor: string }
export interface PaperFull extends PaperCard { version: number; content: Content; school: School; ai: boolean; reviewers: string[] }
export interface Pair { classId: string; className: string; levelName: string; subjectId: string; subjectName: string; teacherId: string | null; mine: boolean; lead: boolean }
export interface Meta { available: boolean; staffId: string | null; leads: boolean; pairs: Pair[]; teachers: { id: string; name: string }[]; templates: { key: string; name: string; about: string; marks: number | null }[] }

export const TYPE_NAME: Record<QType, string> = { mcq: 'Multiple choice', short: 'Short answer', long: 'Long answer', truefalse: 'True or false', blanks: 'Fill in the blanks', matching: 'Matching' };

export const newId = () => (crypto.randomUUID ? crypto.randomUUID().slice(0, 13) : Math.random().toString(16).slice(2, 10) + Date.now().toString(16));
export const hasParts = (q: Question) => q.parts.length > 0 && (q.type === 'short' || q.type === 'long');
export const marksOf = (q: Question) => (hasParts(q) ? q.parts.reduce((a, p) => a + p.marks, 0) : q.marks);
export const questionsOf = (c: Content) => c.items.filter((i): i is Question => i.kind === 'q');
export const totalMarks = (c: Content) => questionsOf(c).reduce((a, q) => a + marksOf(q), 0);
export const isEmpty = (q: Question) => !q.text.trim() && !q.image && !q.parts.some((p) => p.text.trim());
/** Has everything the marking scheme needs. */
export const hasAnswer = (q: Question) => {
  if (hasParts(q)) return q.parts.every((p) => p.answer.trim());
  if (q.type === 'mcq') return q.correct != null;
  if (q.type === 'truefalse') return q.isTrue != null;
  if (q.type === 'matching') return true;
  return !!q.answer.trim();
};

export const newPart = (): Part => ({ id: newId(), text: '', marks: 2, lines: 2, answer: '' });
export function newQuestion(type: QType): Question {
  return {
    id: newId(), kind: 'q', type, text: '', marks: type === 'long' ? 10 : type === 'short' ? 2 : type === 'matching' ? 4 : 1, image: null, answer: '',
    options: type === 'mcq' ? ['', '', '', ''] : [], correct: null, columns: 1, isTrue: null, lines: type === 'long' ? 10 : 2, space: 'lines',
    pairs: type === 'matching' ? Array.from({ length: 4 }, () => ({ left: '', right: '' })) : [], parts: [],
  };
}
/** Change the kind of question and keep every word already typed. */
export function changeType(q: Question, type: QType): Question {
  const blank = newQuestion(type);
  return { ...q, type, options: q.options.length ? q.options : blank.options, pairs: q.pairs.length ? q.pairs : blank.pairs, lines: type === 'long' && q.type !== 'long' ? Math.max(q.lines, 8) : q.lines };
}
export const newSection = (n: number, lang: 'en' | 'sw'): Section => {
  const letter = String.fromCharCode(65 + (n % 26));
  return lang === 'sw' ? { id: newId(), kind: 'section', title: `SEHEMU YA ${letter}`, note: 'Jibu maswali yote.' } : { id: newId(), kind: 'section', title: `SECTION ${letter}`, note: 'Answer all the questions.' };
};
export const copyItem = (i: Item): Item => (i.kind === 'q' ? { ...i, id: newId(), parts: i.parts.map((p) => ({ ...p, id: newId() })), options: [...i.options], pairs: i.pairs.map((p) => ({ ...p })) } : { ...i, id: newId() });

/** Question numbers and each section's marks, by item id. */
export function numbering(c: Content) {
  const number = new Map<string, number>();
  const sectionMarks = new Map<string, number>();
  let n = 0;
  let section: string | null = null;
  for (const i of c.items) {
    if (i.kind === 'section') {
      section = i.id;
      sectionMarks.set(i.id, 0);
    } else {
      number.set(i.id, ++n);
      if (section) sectionMarks.set(section, sectionMarks.get(section)! + marksOf(i));
    }
  }
  return { number, sectionMarks, count: n };
}

export const pictureUrl = (paperId: string, imageId: string) => `/api/papers/${paperId}/images/${imageId}`;
