import type { Tx } from '../../core/db/client.js';
import { queueMessage, emailLayout, appUrl } from '../../core/messaging/outbox.js';

/** Pipeline: where an application can go next. "enrolled" is reached only through enrolment. */
export const STATUSES = ['submitted', 'reviewing', 'interview_scheduled', 'offered', 'accepted', 'enrolled', 'waitlisted', 'rejected', 'withdrawn'] as const;
export type Status = (typeof STATUSES)[number];

export const NEXT: Record<Status, Status[]> = {
  submitted: ['reviewing', 'interview_scheduled', 'offered', 'waitlisted', 'rejected', 'withdrawn'],
  reviewing: ['interview_scheduled', 'offered', 'waitlisted', 'rejected', 'withdrawn'],
  interview_scheduled: ['interview_scheduled', 'reviewing', 'offered', 'waitlisted', 'rejected', 'withdrawn'],
  waitlisted: ['reviewing', 'interview_scheduled', 'offered', 'rejected', 'withdrawn'],
  offered: ['accepted', 'enrolled', 'waitlisted', 'withdrawn'],
  accepted: ['enrolled', 'withdrawn'],
  rejected: ['reviewing'],
  withdrawn: ['reviewing'],
  enrolled: [],
};

export const STATUS_LABEL: Record<Status, string> = {
  submitted: 'Submitted', reviewing: 'Reviewing', interview_scheduled: 'Interview scheduled', offered: 'Offered', accepted: 'Accepted',
  enrolled: 'Enrolled', waitlisted: 'Waitlisted', rejected: 'Not offered', withdrawn: 'Withdrawn',
};

/** Decisions start the "days to decision" clock. */
export const DECISIONS: Status[] = ['offered', 'waitlisted', 'rejected'];

export async function nextReference(tx: Tx, institutionId: string, year: number): Promise<string> {
  const n = (
    await tx.query<{ last: number }>(
      `insert into admission_counters (institution_id, year, last) values ($1,$2,1)
       on conflict (institution_id, year) do update set last = admission_counters.last + 1 returning last`,
      [institutionId, year],
    )
  ).rows[0].last;
  return `APP-${year}-${String(n).padStart(5, '0')}`;
}

export interface School {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  slug: string;
  primary_color: string;
  timezone: string;
  institution_type: string;
}

export async function schoolOf(tx: Tx, institutionId: string): Promise<School> {
  return (await tx.query<School>(`select id, name, phone, email, slug, primary_color, timezone, institution_type from institutions where id = $1`, [institutionId])).rows[0];
}

export function fmtWhen(iso: string | Date, timeZone: string) {
  const d = new Date(iso);
  const day = new Intl.DateTimeFormat('en-KE', { weekday: 'short', day: 'numeric', month: 'short', timeZone }).format(d);
  const time = new Intl.DateTimeFormat('en-KE', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone }).format(d).replace(' ', '').toLowerCase();
  return `${day}, ${time}`;
}

export interface AppRow {
  id: string;
  reference: string;
  intake_year: number;
  level_name: string;
  programme: string | null;
  first_name: string;
  last_name: string;
  gender: string | null;
  guardian_name: string;
  guardian_phone: string;
  guardian_email: string | null;
  consents: Record<string, boolean>;
  interview_at: string | null;
  interview_location: string | null;
  offer_text: string | null;
}

const first = (full: string) => full.trim().split(/\s+/)[0] ?? full;
const what = (a: AppRow) => (a.programme ? `${a.programme} (${a.level_name})` : a.level_name);

/** SMS + email wording for each moment in the pipeline. Plain, warm, and says what happens next. */
export function messageFor(kind: string, a: AppRow, s: School, extra: { docs?: string[]; admissionNo?: string; custom?: string; feeNote?: string | null; replyBy?: string | null; deposit?: string | null } = {}) {
  const learner = a.first_name;
  const ref = a.reference;
  const call = s.phone ? ` Questions? Call ${s.phone}.` : '';
  const when = a.interview_at ? fmtWhen(a.interview_at, s.timezone) : '';
  const docs = extra.docs?.length ? `Please bring: ${extra.docs.join(', ')}.` : '';
  const m: Record<string, { subject: string; heading: string; sms: string; paragraphs: string[] }> = {
    received: {
      subject: `Application received: ${learner} (${ref})`,
      heading: `We have received ${learner}'s application`,
      sms: `${s.name}: we have received ${learner}'s application for ${what(a)}, ${a.intake_year}. Reference ${ref}. We will update you by SMS.${call}`,
      paragraphs: [`Thank you for applying to ${s.name} for ${learner}: ${what(a)}, intake ${a.intake_year}.`, `Your reference number is ${ref}. Keep it handy if you call the school.`, `What happens next: the admissions team reviews every application and will contact you by SMS${a.guardian_email ? ' and email' : ''}, usually within a week.`],
    },
    reviewing: {
      subject: `${learner}'s application is being reviewed`,
      heading: `We are reviewing ${learner}'s application`,
      sms: `${s.name}: we are now reviewing ${learner}'s application (${ref}). We will be in touch soon.${call}`,
      paragraphs: [`The admissions team at ${s.name} has started reviewing ${learner}'s application (${ref}).`, 'You do not need to do anything right now. We will contact you with the next step.'],
    },
    interview_scheduled: {
      subject: `Interview for ${learner}: ${when}`,
      heading: `${learner} is invited for an interview`,
      sms: `${s.name}: ${learner} is invited for an interview on ${when}${a.interview_location ? ` at ${a.interview_location}` : ''}. ${docs} Ref ${ref}.${call}`.replace(/\s+/g, ' '),
      paragraphs: [`We would like to meet ${learner} on ${when}${a.interview_location ? ` at ${a.interview_location}` : ''}.`, ...(docs ? [docs] : []), `If this time does not work, call the school${s.phone ? ` on ${s.phone}` : ''} and quote ${ref}.`],
    },
    offered: {
      subject: `Offer of a place for ${learner} at ${s.name}`,
      heading: `Good news: a place for ${learner}`,
      sms: `${s.name}: we are pleased to offer ${learner} a place in ${what(a)} for ${a.intake_year}. Please confirm with the school office${extra.replyBy ? ` by ${extra.replyBy}` : ''}.${extra.deposit ? ` ${extra.deposit}` : ''} Ref ${ref}.${call}`,
      paragraphs: a.offer_text ? a.offer_text.split(/\n{2,}/) : [`${s.name} is pleased to offer ${learner} a place in ${what(a)} for ${a.intake_year}.`, 'Please confirm with the school office.'],
    },
    accepted: {
      subject: `Thank you for accepting: ${learner}`,
      heading: `Thank you, we have your acceptance`,
      sms: `${s.name}: thank you for accepting ${learner}'s place (${ref}). We will share reporting details soon.${call}`,
      paragraphs: [`Thank you for accepting the offer for ${learner} (${ref}).`, 'We will share reporting dates, the fee structure and what to bring on the first day.'],
    },
    enrolled: {
      subject: `Welcome to ${s.name}, ${learner}`,
      heading: `${learner} is now enrolled`,
      sms: `${s.name}: welcome! ${learner} is now enrolled${extra.admissionNo ? `, admission number ${extra.admissionNo}` : ''}. Use it as the account number for fee payments.${call}`,
      paragraphs: [`${learner} is now enrolled at ${s.name}${extra.admissionNo ? ` with admission number ${extra.admissionNo}` : ''}.`, 'Use the admission number as the account number when paying fees by M-Pesa.', 'We look forward to the year ahead together.'],
    },
    waitlisted: {
      subject: `${learner} is on our waiting list`,
      heading: `${learner} is on our waiting list`,
      sms: `${s.name}: ${learner} is on our waiting list for ${what(a)} (${ref}). We will contact you as soon as a place opens.${call}`,
      paragraphs: [`Thank you for your patience. All places in ${what(a)} are currently filled, so ${learner} is on our waiting list (${ref}).`, 'We will contact you as soon as a place opens.'],
    },
    rejected: {
      subject: `About ${learner}'s application`,
      heading: `About ${learner}'s application`,
      sms: `${s.name}: thank you for applying for ${learner} (${ref}). We are sorry we cannot offer a place in ${what(a)} this time.${call}`,
      paragraphs: [`Thank you for applying to ${s.name} for ${learner} (${ref}).`, `We are sorry that we cannot offer a place in ${what(a)} for ${a.intake_year}. We wish ${learner} every success.`],
    },
    withdrawn: {
      subject: `${learner}'s application was withdrawn`,
      heading: 'Application withdrawn',
      sms: `${s.name}: ${learner}'s application (${ref}) has been withdrawn. If this is a mistake, please call the school.${call}`,
      paragraphs: [`${learner}'s application (${ref}) has been withdrawn.`, 'If this is a mistake, please call the school and we will reopen it.'],
    },
    custom: {
      subject: `A message about ${learner}'s application`,
      heading: `About ${learner}'s application`,
      sms: `${s.name}: ${extra.custom ?? ''}`,
      paragraphs: (extra.custom ?? '').split(/\n{2,}/),
    },
  };
  return m[kind] ?? null;
}

/**
 * Sends one update to the applicant's guardian by SMS (and email when we have one). Respects the
 * guardian's choice on the form: without the updates consent, nothing goes out.
 */
export async function notifyGuardian(tx: Tx, a: AppRow, s: School, kind: string, createdBy: string | null, extra: Parameters<typeof messageFor>[3] = {}): Promise<{ sms: boolean; email: boolean; skipped?: string }> {
  if (!a.consents?.sms_notifications) return { sms: false, email: false, skipped: 'The guardian did not agree to updates by SMS or email' };
  const msg = messageFor(kind, a, s, extra);
  if (!msg) return { sms: false, email: false };
  const common = { institutionId: s.id, toName: a.guardian_name, template: `admission_${kind}`, entity: 'admission_application', entityId: a.id, createdBy };
  await queueMessage(tx, { ...common, channel: 'sms', to: a.guardian_phone, body: msg.sms.slice(0, 480) });
  let email = false;
  if (a.guardian_email) {
    const mail = emailLayout({
      from: s.name,
      accent: s.primary_color,
      heading: msg.heading,
      preheader: msg.sms,
      paragraphs: [`Dear ${first(a.guardian_name)},`, ...msg.paragraphs],
      footnote: `Reference ${a.reference}. You are receiving this because you applied to ${s.name} through Owlbrain.`,
      ...(kind === 'received' ? { button: { label: 'View the school', url: `${appUrl()}/apply/${s.slug}` } } : {}),
    });
    await queueMessage(tx, { ...common, channel: 'email', to: a.guardian_email, subject: msg.subject, body: mail.text, html: mail.html });
    email = true;
  }
  return { sms: true, email };
}

/** A complete, editable offer letter. */
export function defaultOfferLetter(a: AppRow & { guardian_name: string }, s: School, o: { signatory: string; title: string; feeNote?: string | null; docs: string[]; replyBy: string }) {
  const pronoun = a.gender === 'female' ? 'her' : a.gender === 'male' ? 'him' : 'them';
  return [
    `Dear ${a.guardian_name},`,
    `OFFER OF ADMISSION: ${a.first_name.toUpperCase()} ${a.last_name.toUpperCase()}, ${what(a).toUpperCase()}, ${a.intake_year}`,
    `Following ${a.first_name}'s application (reference ${a.reference}), ${s.name} is pleased to offer ${pronoun} a place in ${what(a)} for the ${a.intake_year} academic year.`,
    `To accept this offer, please confirm with the school office by ${o.replyBy}.${o.feeNote ? ` ${o.feeNote}` : ''}`,
    ...(o.docs.length ? [`Please bring the following on reporting day: ${o.docs.join(', ')}.`] : []),
    `We look forward to welcoming ${a.first_name} to ${s.name}.`,
    `Yours faithfully,\n\n${o.signatory}\n${o.title}, ${s.name}`,
  ].join('\n\n');
}
