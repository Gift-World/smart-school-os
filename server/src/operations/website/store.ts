import type { Tx } from '../../core/db/client.js';
import { HttpError } from '../../core/lib/http.js';
import { localDate } from '../../core/lib/time.js';
import { isClosed, settingsOf } from '../admissions/store.js';
import type { WebLink } from './fields.js';

/** False until migration 0038 is applied; the rest of the app does not notice. */
let ready = false;
export async function websiteReady(tx: Tx): Promise<boolean> {
  if (!ready) ready = (await tx.query<{ ok: boolean }>(`select to_regclass('school_sites') is not null and to_regclass('school_files') is not null as ok`)).rows[0].ok;
  return ready;
}
export async function needWebsite(tx: Tx) {
  if (!(await websiteReady(tx))) throw new HttpError(503, 'This needs database update 0038.');
}

export const logoPath = (id: string) => `/api/public/logos/${id}`;
export const photoPath = (id: string) => `/api/public/school-photos/${id}`;

export interface SitePage {
  published: boolean;
  about: string | null;
  mission: string | null;
  vision: string | null;
  postalAddress: string | null;
  mapUrl: string | null;
  whatsapp: string | null;
  otherPhones: string[];
  clubs: string[];
  socials: Record<string, string>;
  feeLinks: WebLink[];
  showTerms: boolean;
}
const EMPTY: SitePage = { published: false, about: null, mission: null, vision: null, postalAddress: null, mapUrl: null, whatsapp: null, otherPhones: [], clubs: [], socials: {}, feeLinks: [], showTerms: true };

export async function sitePage(tx: Tx): Promise<SitePage> {
  const r = (
    await tx.query<SitePage>(`select published, about, mission, vision, postal_address as "postalAddress", map_url as "mapUrl", whatsapp, other_phones as "otherPhones",
      clubs, socials, fee_links as "feeLinks", show_terms as "showTerms" from school_sites`)
  ).rows[0];
  return r ?? EMPTY;
}

const COLUMN: Record<Exclude<keyof SitePage, 'published'>, string> = {
  about: 'about', mission: 'mission', vision: 'vision', postalAddress: 'postal_address', mapUrl: 'map_url', whatsapp: 'whatsapp', otherPhones: 'other_phones',
  clubs: 'clubs', socials: 'socials', feeLinks: 'fee_links', showTerms: 'show_terms',
};
/** Saves only the parts given. */
export async function saveSitePage(tx: Tx, institutionId: string, userId: string, values: Partial<Omit<SitePage, 'published'>>) {
  await tx.query(`insert into school_sites (institution_id) values ($1) on conflict do nothing`, [institutionId]);
  const keys = (Object.keys(values) as (keyof typeof COLUMN)[]).filter((k) => k in COLUMN && values[k] !== undefined);
  if (!keys.length) return;
  const json = (k: string) => k === 'socials' || k === 'feeLinks';
  await tx.query(
    `update school_sites set ${keys.map((k, i) => `${COLUMN[k]} = $${i + 3}${json(k) ? '::jsonb' : ''}`).join(', ')}, updated_by = $2, updated_at = now() where institution_id = $1`,
    [institutionId, userId, ...keys.map((k) => (json(k) ? JSON.stringify(values[k]) : values[k]))],
  );
}

/** The school's own details. to_jsonb keeps this working when a newer column is not there yet. */
export async function schoolRow(tx: Tx, institutionId: string) {
  return (
    await tx.query<any>(
      `select i.id, i.name, i.slug, i.institution_type as type, i.motto, i.logo_url as "logoUrl", i.primary_color as "primaryColor", i.phone, i.email, i.region, i.country,
         to_jsonb(i)->>'website' as website, coalesce(to_jsonb(i)->'sections', '[]'::jsonb) as sections, to_jsonb(i)->>'day_boarding' as "dayBoarding",
         to_jsonb(i)->>'ownership' as ownership, to_jsonb(i)->>'learner_mix' as "learnerMix"
       from institutions i where i.id = $1`,
      [institutionId],
    )
  ).rows[0];
}

export interface PublicNews { title: string; body: string; publishedAt: string }
export interface PublicEvent { title: string; startsOn: string; endsOn: string; startsAt: string | null; location: string | null }

/** Only what a leader marked for the public. No author, no audience, and never the event's inside notes. */
export async function publicNews(tx: Tx, limit = 6): Promise<{ news: PublicNews[]; events: PublicEvent[] }> {
  const news = (await tx.query<PublicNews>(`select title, body, published_at as "publishedAt" from announcements where public_at is not null order by published_at desc limit $1`, [limit])).rows;
  const events = (
    await tx.query<PublicEvent>(
      `select title, starts_on::text as "startsOn", ends_on::text as "endsOn", to_char(starts_at, 'HH24:MI') as "startsAt", location
       from calendar_events where public_at is not null and ends_on >= $1::date order by starts_on, starts_at nulls first limit $2`,
      [localDate(), limit + 4],
    )
  ).rows;
  return { news, events };
}

/** Everything on /school/:slug. Nothing here is about a learner or a named member of staff. */
export async function schoolPage(tx: Tx, institutionId: string) {
  const { id: _id, ...school } = await schoolRow(tx, institutionId);
  const { published, ...page } = await sitePage(tx);
  const today = localDate();
  const photos = (await tx.query<{ id: string; caption: string | null }>(`select id, caption from school_files where kind = 'photo' order by created_at`)).rows.map((p) => ({ id: p.id, url: photoPath(p.id), caption: p.caption }));
  const terms = page.showTerms
    ? (await tx.query<{ name: string; startsOn: string; endsOn: string }>(`select name, starts_on::text as "startsOn", ends_on::text as "endsOn" from academic_periods where ends_on >= $1::date order by starts_on limit 4`, [today])).rows
    : [];
  const st = await settingsOf(tx);
  const open = !!st && !isClosed(st, today);
  return {
    published,
    school,
    page,
    photos,
    terms,
    ...(await publicNews(tx)),
    apply: { open, year: open ? st!.intake_year : null, closesOn: open ? st!.closes_on : null },
  };
}
