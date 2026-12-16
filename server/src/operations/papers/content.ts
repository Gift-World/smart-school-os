import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { HttpError } from '../../core/lib/http.js';

/**
 * What an exam paper is made of. A paper is one flat list: section headings and questions, in the
 * order they print. Text uses our own small markup ([b] [i] [u] [sup] [sub], and ____ for a blank),
 * never HTML: the page turns it into text nodes, so nothing typed here can run.
 */
export const MAX_CONTENT_BYTES = 400 * 1024;
export const MAX_QUESTIONS = 150;
export const MAX_IMAGES = 30;

const zId = z.string().regex(/^[A-Za-z0-9-]{4,40}$/);
const text = (max: number) => z.string().max(max, `That text is too long (up to ${max} letters)`).default('');
const marks = z.coerce.number().min(0, 'Marks cannot be below zero').max(200, 'That is a lot of marks').transform((n) => Math.round(n * 2) / 2);

export const QUESTION_TYPES = ['mcq', 'short', 'long', 'truefalse', 'blanks', 'matching'] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

const zPart = z.object({ id: zId, text: text(2000), marks: marks.default(1), lines: z.number().int().min(0).max(40).default(2), answer: text(2000) });
const zImage = z.object({
  id: z.string().uuid(),
  size: z.enum(['small', 'medium', 'full']).default('medium'),
  // Width over height: lets the page keep the right space before the picture has loaded.
  ratio: z.number().min(0.05).max(20).default(1.5),
});
const zQuestion = z.object({
  id: zId,
  kind: z.literal('q'),
  type: z.enum(QUESTION_TYPES),
  text: text(4000),
  marks: marks.default(1),
  image: zImage.nullable().default(null),
  answer: text(3000),
  options: z.array(text(400)).max(6).default([]),
  correct: z.number().int().min(0).max(5).nullable().default(null),
  columns: z.union([z.literal(1), z.literal(2), z.literal(4)]).default(1),
  isTrue: z.boolean().nullable().default(null),
  lines: z.number().int().min(0).max(60).default(2),
  space: z.enum(['lines', 'blank']).default('lines'),
  pairs: z.array(z.object({ left: text(300), right: text(300) })).max(12).default([]),
  parts: z.array(zPart).max(12).default([]),
});
const zSection = z.object({ id: zId, kind: z.literal('section'), title: text(160), note: text(600) });

export const zContent = z.object({
  v: z.literal(1).default(1),
  lang: z.enum(['en', 'sw']).default('en'),
  header: z
    .object({ classLabel: text(80), term: text(80), time: text(60), instructions: text(2000), boxes: z.boolean().default(true) })
    .default({}),
  look: z
    .object({ style: z.enum(['classic', 'modern', 'compact']).default('classic'), lines: z.boolean().default(true), logo: z.boolean().default(true), setBy: z.boolean().default(true) })
    .default({}),
  target: z.coerce.number().min(1).max(1000).nullable().default(null),
  items: z.array(z.discriminatedUnion('kind', [zQuestion, zSection])).max(MAX_QUESTIONS + 30, 'This paper is too long. Split it into two papers.').default([]),
});
export type Content = z.infer<typeof zContent>;
export type Item = Content['items'][number];
export type Question = Extract<Item, { kind: 'q' }>;

export const questionsOf = (c: Content) => c.items.filter((i): i is Question => i.kind === 'q');
/** A question with parts is worth the sum of its parts. */
export const marksOf = (q: Question) => (q.parts.length && (q.type === 'short' || q.type === 'long') ? q.parts.reduce((a, p) => a + p.marks, 0) : q.marks);
export const totalMarks = (c: Content) => questionsOf(c).reduce((a, q) => a + marksOf(q), 0);
export const imageIds = (c: Content) => [...new Set(questionsOf(c).flatMap((q) => (q.image ? [q.image.id] : [])))];

/** A question nobody could answer: no words, no picture and no parts with words. */
export const isEmpty = (q: Question) => !q.text.trim() && !q.image && !q.parts.some((p) => p.text.trim());

export function checkSize(c: Content) {
  if (questionsOf(c).length > MAX_QUESTIONS) throw new HttpError(422, `A paper can have up to ${MAX_QUESTIONS} questions. Split this into two papers.`);
  if (Buffer.byteLength(JSON.stringify(c)) > MAX_CONTENT_BYTES) throw new HttpError(422, 'This paper has too much text. Split it into two papers.');
}

// ───── Small builders (templates, seeds and AI suggestions)
const id = () => randomUUID().slice(0, 13);
export const question = (type: QuestionType, o: Partial<Omit<Question, 'id' | 'kind' | 'type' | 'parts'>> & { parts?: Partial<Question['parts'][number]>[] } = {}): Question => ({
  id: id(), kind: 'q', type, text: '', marks: 1, image: null, answer: '', correct: null, columns: 1, isTrue: null, lines: type === 'long' ? 8 : 2, space: 'lines',
  options: type === 'mcq' ? ['', '', '', ''] : [],
  pairs: type === 'matching' ? [{ left: '', right: '' }, { left: '', right: '' }, { left: '', right: '' }, { left: '', right: '' }] : [],
  ...o,
  parts: (o.parts ?? []).map((p) => ({ id: id(), text: '', marks: 1, lines: 2, answer: '', ...p })),
});
export const section = (title: string, note = ''): Item => ({ id: id(), kind: 'section', title, note });
