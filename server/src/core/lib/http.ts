import { z, ZodError, type ZodTypeAny } from 'zod';
import type { Context } from 'hono';
import { currentLocale } from '../locale/context.js';
import { normalizePhone, getCountry } from '../locale/countries.js';

export class HttpError extends Error {
  constructor(public status: number, message: string, public details?: unknown) {
    super(message);
  }
}

export const notFound = (what = 'Record') => new HttpError(404, `${what} not found`);
export const forbidden = (msg = 'You do not have permission to do this') => new HttpError(403, msg);

export async function body<S extends ZodTypeAny>(c: Context, schema: S): Promise<z.infer<S>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new HttpError(400, 'Request body must be valid JSON');
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw validationError(parsed.error);
  return parsed.data;
}

export function query<S extends ZodTypeAny>(c: Context, schema: S): z.infer<S> {
  const parsed = schema.safeParse(c.req.query());
  if (!parsed.success) throw validationError(parsed.error);
  return parsed.data;
}

export function validationError(err: ZodError) {
  const fields: Record<string, string[]> = {};
  for (const issue of err.issues) {
    const key = issue.path.join('.') || '_';
    (fields[key] ??= []).push(issue.message);
    // Also expose the top-level key so forms can highlight a whole section.
    const top = String(issue.path[0] ?? '_');
    if (top !== key) (fields[top] ??= []).push(issue.message);
  }
  return new HttpError(422, 'Please check the highlighted fields', fields);
}

export const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
export const zUuid = z.string().uuid();
/**
 * Mobile number validated against the active institution's country (see
 * core/locale/countries.ts) and normalised to E.164.
 */
export const zPhone = z
  .string()
  .trim()
  .transform((raw, ctx) => {
    const country = currentLocale().country;
    const e164 = normalizePhone(raw, country);
    if (!e164) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Enter a valid mobile number, e.g. ${getCountry(country).phone.example}` });
      return z.NEVER;
    }
    return e164;
  });
export const zEmail = z.string().trim().toLowerCase().email('Enter a valid email address');
export const zOptEmail = z
  .union([zEmail, z.literal('')])
  .optional()
  .transform((v) => (v ? v : undefined));

/** Postgres unique violation → 409 */
export function isUniqueViolation(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { code?: string }).code === '23505';
}
