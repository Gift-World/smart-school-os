import { z } from 'zod';
import { withSystem, withTenant, type Tx } from '../../core/db/client.js';
import { audit, type TenantAuth } from '../../core/identity/context.js';
import { HttpError, zDate, zPhone, zOptEmail, zUuid } from '../../core/lib/http.js';
import { runWithLocale } from '../../core/locale/context.js';
import { DECISIONS, NEXT, STATUS_LABEL, nextReference, type AppRow, type Status } from './service.js';

/** Reading and writing applications: shared by every admissions route file. */

export const zText = (max: number) => z.string().trim().max(max).optional().transform((v) => (v ? v : undefined));
const RELATIONSHIPS = ['mother', 'father', 'guardian', 'grandparent', 'sponsor', 'other'] as const;

export const applicationSchema = z.object({
  levelId: zUuid,
  programme: zText(120),
  firstName: z.string().trim().min(2, 'Enter the first name').max(60),
  lastName: z.string().trim().min(2, 'Enter the last name').max(60),
  otherNames: zText(60),
  gender: z.enum(['female', 'male'], { errorMap: () => ({ message: 'Choose one' }) }),
  dateOfBirth: zDate.optional().or(z.literal('').transform(() => undefined)),
  previousSchool: zText(120),
  previousLevel: zText(60),
  guardian: z.object({
    fullName: z.string().trim().min(3, 'Enter the parent or guardian name').max(120),
    phone: zPhone,
    email: zOptEmail,
    relationship: z.enum(RELATIONSHIPS).default('guardian'),
  }),
  documents: z
    .array(z.object({ name: z.string().trim().min(1).max(80), url: z.string().trim().url('Paste a full link starting with https://').max(500).refine((u) => /^https:\/\//i.test(u), 'Use an https:// link') }))
    .max(10)
    .default([]),
  note: zText(1000),
  consents: z.object({
    core_records: z.literal(true, { errorMap: () => ({ message: 'Consent to keep these records is needed to apply' }) }),
    sms_notifications: z.boolean().default(true),
    parent_portal: z.boolean().default(false),
    photos: z.boolean().default(false),
  }),
  /** Honeypot: invisible to people, irresistible to bots. */
  website: z.string().max(200).optional(),
  /** The secret of the photos already uploaded with this form. */
  draft: z.string().min(20).max(80).optional(),
});
export type ApplicationInput = z.infer<typeof applicationSchema>;

export interface Settings {
  is_open: boolean;
  intake_year: number;
  level_ids: string[];
  programmes: string[];
  required_documents: string[];
  fee_note: string | null;
  closes_on: string | null;
  intro: string | null;
  /** From migration 0035; undefined before it. */
  deposit_amount: number | null;
  deposit_note: string | null;
}

export async function settingsOf(tx: Tx): Promise<Settings | null> {
  return (await tx.query<Settings>(`select is_open, intake_year, level_ids, programmes, required_documents, fee_note, closes_on, intro,
    (to_jsonb(s)->>'deposit_amount')::float8 as deposit_amount, to_jsonb(s)->>'deposit_note' as deposit_note from admission_settings s`)).rows[0] ?? null;
}

export const isClosed = (s: Settings, today: string) => !s.is_open || (!!s.closes_on && s.closes_on < today);

const APP_COLS = `a.id, a.reference, a.intake_year, a.level_id, a.level_name, a.programme, a.first_name, a.last_name, a.other_names, a.gender, a.date_of_birth,
  a.previous_school, a.previous_level, a.guardian_name, a.guardian_phone, a.guardian_email, a.guardian_relationship, a.documents, a.consents, a.applicant_note,
  a.source, a.status, a.status_changed_at, a.decided_at, a.interview_at, a.interview_location, a.interview_panel, a.offer_text, a.offered_at, a.student_id,
  a.enrolled_at, a.created_at, to_jsonb(a)->>'offer_reply_by' as offer_reply_by, to_jsonb(a)->>'transfer_pack_id' as transfer_pack_id`;

export async function loadApp(tx: Tx, id: string, o: { lock?: boolean } = {}): Promise<AppRow & { status: string; [k: string]: any }> {
  const a = (await tx.query<any>(`select ${APP_COLS} from admission_applications a where a.id = $1${o.lock ? ' for update' : ''}`, [id])).rows[0];
  if (!a) throw new HttpError(404, 'Application not found');
  return a;
}

export async function insertApplication(tx: Tx, institutionId: string, input: ApplicationInput, o: { intakeYear: number; levelName: string; source: 'online' | 'walk_in' | 'transfer'; note?: string; userId: string | null }) {
  const dup = (
    await tx.query<{ reference: string }>(
      `select reference from admission_applications where guardian_phone = $1 and lower(first_name) = lower($2) and lower(last_name) = lower($3) and intake_year = $4 and status not in ('withdrawn','rejected') limit 1`,
      [input.guardian.phone, input.firstName, input.lastName, o.intakeYear],
    )
  ).rows[0];
  if (dup) throw new HttpError(409, `We already have an application for ${input.firstName} ${input.lastName} (${dup.reference}). The school will be in touch.`, { reference: [dup.reference] });
  const reference = await nextReference(tx, institutionId, o.intakeYear);
  const app = (
    await tx.query<any>(
      `insert into admission_applications (institution_id, reference, intake_year, level_id, level_name, programme, first_name, last_name, other_names, gender, date_of_birth,
         previous_school, previous_level, guardian_name, guardian_phone, guardian_email, guardian_relationship, documents, consents, applicant_note, source)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) returning id`,
      [
        institutionId, reference, o.intakeYear, input.levelId, o.levelName, input.programme ?? null, input.firstName, input.lastName, input.otherNames ?? null, input.gender,
        input.dateOfBirth ?? null, input.previousSchool ?? null, input.previousLevel ?? null, input.guardian.fullName, input.guardian.phone, input.guardian.email ?? null,
        input.guardian.relationship, JSON.stringify(input.documents), JSON.stringify(input.consents), input.note ?? null, o.source,
      ],
    )
  ).rows[0];
  await tx.query(`insert into admission_events (institution_id, application_id, kind, body, to_status, author_user_id) values ($1,$2,'status',$3,'submitted',$4)`, [
    institutionId, app.id, o.note ?? (o.source === 'online' ? 'Application submitted online' : 'Walk-in application recorded by the office'), o.userId,
  ]);
  return { id: app.id as string, reference };
}

export async function publicSchool(slug: string) {
  const s = await withSystem(
    async (tx) =>
      (
        await tx.query<any>(
          `select id, name, slug, institution_type as type, motto, logo_url as "logoUrl", primary_color as "primaryColor", phone, email, region, country, currency, locale, timezone
           from institutions where slug = $1 and status = 'active'`,
          [slug],
        )
      ).rows[0],
  );
  if (!s) throw new HttpError(404, 'We could not find that school. Check the link with the school.');
  return s;
}

/** Public pages: work inside one school's data (RLS applies) with its own time zone and phone rules. */
export async function inSchool<T>(slug: string, fn: (tx: Tx, school: any) => Promise<T>): Promise<T> {
  const s = await publicSchool(slug);
  return withLocaleOf(s, () => withTenant({ institutionId: s.id, userId: '' }, (tx) => fn(tx, s)));
}
export const withLocaleOf = <T,>(s: any, fn: () => Promise<T>) => runWithLocale({ country: s.country, timezone: s.timezone, currency: s.currency, locale: s.locale }, fn);

export async function setStatus(tx: Tx, auth: TenantAuth, a: { id: string; status: string }, to: Status, note: string, kind = 'status', extra: Record<string, unknown> = {}) {
  const allowed = NEXT[a.status as Status] ?? [];
  if (!allowed.includes(to)) throw new HttpError(409, `An application that is ${STATUS_LABEL[a.status as Status].toLowerCase()} cannot move to ${STATUS_LABEL[to].toLowerCase()}`);
  await tx.query(
    `update admission_applications set status = $2, status_changed_at = case when status = $2 then status_changed_at else now() end,
       decided_at = case when decided_at is null and $2 = any($3::text[]) then now() else decided_at end where id = $1`,
    [a.id, to, DECISIONS],
  );
  await tx.query(`insert into admission_events (institution_id, application_id, kind, body, from_status, to_status, author_user_id) values ($1,$2,$3,$4,$5,$6,$7)`, [
    auth.institutionId, a.id, kind, note, a.status, to, auth.user.id,
  ]);
  await audit(tx, auth, `admission.${to}`, 'admission_application', a.id, { from: a.status, ...extra });
}
