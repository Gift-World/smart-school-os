import { Hono } from 'hono';
import { z } from 'zod';
import { withSystem, withTenant, type Tx } from '../../core/db/client.js';
import { audit, requireAuth, type Env } from '../../core/identity/context.js';
import { sha256 } from '../../core/identity/crypto.js';
import { clientIp, rateLimit } from '../../core/identity/security.js';
import { body, HttpError, isUniqueViolation, query, zOptEmail, zPhone, zUuid } from '../../core/lib/http.js';
import { localDate } from '../../core/lib/time.js';
import { IMAGE_RE } from '../finance/slips.js';
import { cleanApplicants, KEEP_MONTHS } from './jobs.js';
import { offerFields, offerTexts, openOffers } from './offers.js';
import { checkText, code, howMuch, inLocale, JOB_PERMS, NEED_KINDS, needReady, opportunitiesReady, realSchools, SCHOOL_COLS, shown, SUPPORT_PERMS, tellSchool, TODAY, whoText, zLine, zLines, type PublicSchoolRow } from './shared.js';
import { NEED_SUMS } from './support.js';

/**
 * What anyone can see and do without signing in. Every read lists its columns one by one: a learner's
 * id, name, class, consent or a sponsor's contacts are never selected here at all.
 */
export const publicOpportunityRoutes = new Hono<Env>();
const r = publicOpportunityRoutes;

const pledgeByIp = rateLimit(20, 60 * 60_000);
const pledgeByContact = rateLimit(6, 24 * 60 * 60_000);
const pledgeBySchool = rateLimit(300, 24 * 60 * 60_000);
const applyByIp = rateLimit(30, 60 * 60_000);
const applyByPhone = rateLimit(10, 24 * 60 * 60_000);
const filesByIp = rateLimit(40, 60 * 60_000);
const filesByDraft = rateLimit(12, 60 * 60_000);
const filesBySchool = rateLimit(1000, 24 * 60 * 60_000);
const statusByIp = rateLimit(20, 15 * 60_000);
const reportByIp = rateLimit(10, 60 * 60_000);
const offerByIp = rateLimit(5, 60 * 60_000);

const OPEN_NEED = `n.status = 'open' and n.taken_down_at is null and (n.deadline is null or n.deadline >= ${TODAY}) and i.status = 'active'`;
const OPEN_JOB = `j.status = 'open' and j.taken_down_at is null and (j.deadline is null or j.deadline >= ${TODAY}) and i.status = 'active'`;

const needRows = async (tx: Tx, where: string, params: unknown[], limit = 100) =>
  (
    await tx.query<any>(
      `select * from (
         select n.id, n.scope, n.kind, n.who_band as "whoBand", n.who_gender as "whoGender", n.title, n.story, n.unit, n.needed::float8 as needed, n.deadline, n.published_at as "publishedAt",
           i.name as "schoolName", i.slug as "schoolSlug", i.institution_type as "schoolType", i.region as county, ${NEED_SUMS}
         from support_needs n join institutions i on i.id = n.institution_id where ${OPEN_NEED} and ${where}) x
       where x.received < x.needed order by x.deadline nulls last, x."publishedAt" desc limit ${limit}`,
      params,
    )
  ).rows.map((n) => ({ ...n, who: n.scope === 'learner' ? whoText(n.schoolType, n.whoBand, n.whoGender) : null }));

const jobRows = async (tx: Tx, where: string, params: unknown[], limit = 100) =>
  (
    await tx.query<any>(
      `select j.id, j.title, j.is_teaching as "isTeaching", j.subjects, j.employment_type as "employmentType", j.pay, j.starts_on as "startsOn", j.deadline, j.places, j.published_at as "publishedAt",
         i.name as "schoolName", i.slug as "schoolSlug", i.institution_type as "schoolType", i.region as county
       from job_openings j join institutions i on i.id = j.institution_id where ${OPEN_JOB} and ${where} order by j.published_at desc limit ${limit}`,
      params,
    )
  ).rows;

/** Builds "a and b and c" with numbered parameters. */
function filters() {
  const params: unknown[] = [];
  const where: string[] = ['true'];
  return { params, add: (sql: string, v: unknown) => (params.push(v), where.push(sql.replaceAll('$?', `$${params.length}`))), get where() { return where.join(' and '); } };
}
const like = (s: string) => `%${s.toLowerCase().replace(/[%_\\]/g, '')}%`;
const zText = z.string().trim().max(60).optional().transform((v) => v || undefined);

// ───────────────────────── For one school's own website. Keep this shape: another part of the app reads it.
r.get('/public/opportunities', async (c) => {
  const { school } = query(c, z.object({ school: z.string().trim().min(1).max(120) }));
  const out = await withSystem(async (tx) => {
    if (!(await opportunitiesReady(tx))) return { needs: [], jobs: [], offers: [] };
    const needs = await needRows(tx, 'i.slug = $1', [school], 20);
    const jobs = await jobRows(tx, 'i.slug = $1', [school], 20);
    const offers = await openOffers(tx, 'i.slug = $1', [school]);
    return {
      needs: needs.map((n) => ({ id: n.id, title: n.title, summary: n.story || n.who || '', kind: n.kind, needed: n.needed, unit: n.unit, pledged: n.pledged, received: n.received, deadline: n.deadline, url: `/support/${n.id}` })),
      jobs: jobs.map((j) => ({ id: j.id, title: j.title, kind: j.isTeaching ? 'teaching' : 'non_teaching', type: j.employmentType, deadline: j.deadline, url: `/jobs/${j.id}` })),
      offers: offers.map((o) => ({ id: o.id, title: o.title, summary: o.whoCanGet, sponsor: o.sponsorName, value: o.value, places: o.places, deadline: o.deadline, url: `/support/offers/${o.id}` })),
    };
  });
  return c.json(out);
});

// ───────────────────────── Support
r.get('/public/support', async (c) => {
  const f = query(c, z.object({ county: zText, kind: z.enum(NEED_KINDS).optional().catch(undefined), school: z.string().trim().max(120).optional(), q: zText }));
  const out = await withSystem(async (tx) => {
    if (!(await opportunitiesReady(tx))) return { available: false, counties: [], needs: [], offers: [] };
    const base = f.school ? 'true' : realSchools();
    const n = filters();
    const o = filters();
    // "Only on our own page" posts are found by their link or the school's own page, not on the shared list.
    if (f.school) [n, o].forEach((x) => x.add('i.slug = $?', f.school));
    if (f.county) [n, o].forEach((x) => x.add('i.region = $?', f.county));
    if (f.kind) n.add('n.kind = $?', f.kind);
    if (f.q) {
      n.add(`(lower(n.title) like $? or lower(i.name) like $?)`, like(f.q));
      o.add(`(lower(o.title) like $? or lower(i.name) like $? or lower(o.who_can_get) like $?)`, like(f.q));
    }
    const needs = await needRows(tx, `${base} and ${f.school ? 'true' : 'n.listed'} and ${n.where}`, n.params);
    const offers = f.kind ? [] : (await openOffers(tx, `${base} and ${f.school ? 'true' : 'o.listed'} and ${o.where}`, o.params)).map(({ institutionId: _i, ...x }) => x);
    const counties = (
      await tx.query<{ region: string }>(
        `select distinct i.region from institutions i where i.region is not null and ${realSchools()} and (exists (select 1 from support_needs n where n.institution_id = i.id and n.listed and ${OPEN_NEED})
           or exists (select 1 from support_offers o where o.institution_id = i.id and o.listed and o.status = 'open' and o.taken_down_at is null)) and i.status = 'active' order by 1`,
      )
    ).rows.map((x) => x.region);
    return { available: true, counties, needs, offers };
  });
  return c.json(out);
});

/** Schools a sponsor can send a scholarship to: those that already chose to be on the public list. */
r.get('/public/support/schools', async (c) => {
  const rows = await withSystem(async (tx) =>
    (await opportunitiesReady(tx))
      ? (
          await tx.query(
            `select i.name, i.slug, i.region as county from institutions i where i.status = 'active' and ${realSchools()} and (
               exists (select 1 from support_needs n where n.institution_id = i.id and n.listed and n.published_at is not null and n.taken_down_at is null)
               or exists (select 1 from support_offers o where o.institution_id = i.id and o.listed and o.published_at is not null and o.taken_down_at is null)) order by i.name limit 500`,
          )
        ).rows
      : [],
  );
  return c.json(rows);
});

async function schoolBy(slug: string): Promise<PublicSchoolRow> {
  const s = (await withSystem((tx) => tx.query<PublicSchoolRow>(`select ${SCHOOL_COLS} from institutions i where i.slug = $1 and i.status = 'active'`, [slug]))).rows[0];
  if (!s) throw new HttpError(404, 'We could not find that school. Check the link with the school.');
  return s;
}

/** A sponsor without an account suggests a scholarship. The school checks it first: nothing is public yet. */
r.post('/public/support/offers', async (c) => {
  const raw = await c.req.json().catch(() => null);
  const s = await schoolBy(String(raw?.school ?? ''));
  const input = await inLocale(s, () =>
    body(c, z.object({ ...offerFields, sponsorKind: z.enum(['person', 'company', 'church', 'ngo', 'alumni']), contactName: z.string().trim().min(3, 'Enter your name').max(120), contactPhone: zPhone, contactEmail: zOptEmail, website: z.string().max(200).optional() })),
  );
  if (input.website) throw new HttpError(400, 'We could not accept this. Please try again.');
  if (!offerByIp(clientIp(c))) throw new HttpError(429, 'Too many offers from this network. Please try again in an hour, or call the school.');
  const id = await inLocale(s, () =>
    withTenant({ institutionId: s.id, userId: '' }, async (tx) => {
      await needReady(tx);
      if (input.deadline && input.deadline < localDate()) throw new HttpError(422, 'Choose a last day that has not passed', { deadline: ['This day has passed'] });
      await checkText(tx, offerTexts(input));
      return (
        await tx.query<{ id: string }>(
          `insert into support_offers (institution_id, title, sponsor_name, sponsor_kind, who_can_get, value, places, requirements, deadline, status, contact_name, contact_phone, contact_email)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'proposed',$10,$11,$12) returning id`,
          [s.id, input.title, input.sponsorName, input.sponsorKind, input.whoCanGet, input.value, input.places, input.requirements, input.deadline, input.contactName, input.contactPhone, input.contactEmail ?? null],
        )
      ).rows[0].id;
    }),
  );
  await tellSchool(s.id, SUPPORT_PERMS, { template: 'support_offer', body: `${input.sponsorName} wants to give a scholarship: “${input.title}”. Call them to check, then publish it.`, entity: 'support_offer', entityId: id });
  return c.json({ ok: true, school: shown(s) }, 201);
});

r.get('/public/support/offers/:id', async (c) => {
  const id = zUuid.parse(c.req.param('id'));
  const out = await withSystem(async (tx) => {
    await needReady(tx);
    const o = (await openOffers(tx, 'o.id = $1', [id]))[0];
    if (!o) throw new HttpError(404, 'This scholarship is closed, or the link is wrong');
    const s = (await tx.query<PublicSchoolRow>(`select ${SCHOOL_COLS} from institutions i where i.id = $1`, [o.institutionId])).rows[0];
    const { institutionId: _i, ...offer } = o;
    return { offer, school: shown(s) };
  });
  return c.json(out);
});

/** The school's own paybill, so a sponsor can tell a real request from a false one. Never a test number. */
async function officialPay(tx: Tx, institutionId: string, demo: boolean) {
  if (!(await tx.query<{ ok: boolean }>(`select to_regclass('mpesa_settings') is not null as ok`)).rows[0].ok) return null;
  const m = (await tx.query<any>(`select shortcode, shortcode_type, environment, reject_unknown_accounts from mpesa_settings where institution_id = $1 and shortcode is not null`, [institutionId])).rows[0];
  if (!m || (m.environment !== 'production' && !demo)) return null;
  return { number: m.shortcode as string, type: m.shortcode_type as 'paybill' | 'till', takesReference: !m.reject_unknown_accounts };
}

r.get('/public/support/:id', async (c) => {
  const id = zUuid.parse(c.req.param('id'));
  const out = await withSystem(async (tx) => {
    await needReady(tx);
    const n = (
      await tx.query<any>(
        `select n.id, n.scope, n.kind, n.who_band as "whoBand", n.who_gender as "whoGender", n.title, n.story, n.unit, n.needed::float8 as needed, n.deadline, n.thank_you as "thankYou", n.institution_id as "institutionId",
           (${OPEN_NEED}) as open, ${NEED_SUMS}
         from support_needs n join institutions i on i.id = n.institution_id where n.id = $1 and n.published_at is not null and n.taken_down_at is null and i.status = 'active'
           -- A learner's post disappears with the guardian's agreement.
           and (n.scope = 'school' or n.consent_recorded_at is not null)`,
        [id],
      )
    ).rows[0];
    if (!n) throw new HttpError(404, 'This post is no longer here, or the link is wrong');
    const s = (await tx.query<PublicSchoolRow>(`select ${SCHOOL_COLS} from institutions i where i.id = $1`, [n.institutionId])).rows[0];
    // Only sponsors the school has spoken to, and only if they did not ask to stay unknown.
    const thanks = (await tx.query<{ name: string }>(`select p.name from support_pledges p where p.need_id = $1 and p.status = 'contacted' and not p.hide_name order by p.created_at limit 30`, [id])).rows.map((x) => x.name);
    const hidden = (await tx.query<{ n: number }>(`select count(*)::int as n from support_pledges p where p.need_id = $1 and p.status = 'contacted' and p.hide_name`, [id])).rows[0].n;
    const { institutionId, ...need } = n;
    const met = n.received >= n.needed;
    const pay = await officialPay(tx, institutionId, s.demo);
    return {
      need: { ...need, open: n.open && !met, met, who: n.scope === 'learner' ? whoText(s.type, n.whoBand, n.whoGender) : null },
      school: shown(s),
      sponsors: { names: thanks, unnamed: hidden },
      pay: pay && { number: pay.number, type: pay.type },
    };
  });
  return c.json(out);
});

r.post('/public/support/:id/pledge', async (c) => {
  const id = zUuid.parse(c.req.param('id'));
  if (!pledgeByIp(clientIp(c))) throw new HttpError(429, 'Too many offers from this network. Please try again in an hour, or call the school.');
  const at = await withSystem(async (tx) => {
    await needReady(tx);
    return (
      await tx.query<PublicSchoolRow & { title: string; unit: string; needed: number; scope: string; open: boolean; received: number }>(
        `select ${SCHOOL_COLS}, n.title, n.unit, n.scope, n.needed::float8 as needed, (${OPEN_NEED}) as open, ${NEED_SUMS} from support_needs n join institutions i on i.id = n.institution_id where n.id = $1 and n.taken_down_at is null`,
        [id],
      )
    ).rows[0];
  });
  if (!at || !at.open || at.received >= at.needed) throw new HttpError(409, 'This one is closed now. Thank you for wanting to help. Please look at the others.');
  const input = await inLocale(at, () =>
    body(
      c,
      z
        .object({
          name: z.string().trim().min(2, 'Enter your name').max(120),
          phone: zPhone.optional().or(z.literal('').transform(() => undefined)),
          email: zOptEmail,
          amount: z.number({ invalid_type_error: 'Enter a number', required_error: 'Enter a number' }).positive('Enter a number above 0'),
          message: zLine(500),
          hideName: z.boolean().default(false),
          website: z.string().max(200).optional(),
        })
        .superRefine((v, ctx) => {
          if (!v.phone && !v.email) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['phone'], message: 'Enter a phone number or an email so the school can reach you' });
          if (v.amount > at.needed) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['amount'], message: `They need ${howMuch(at.needed, at.unit)} in all` });
          if (at.unit !== 'KES' && !Number.isInteger(v.amount)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['amount'], message: 'Use a whole number' });
        }),
    ),
  );
  if (input.website) throw new HttpError(400, 'We could not accept this. Please try again.');
  if (/https?:|www\./i.test(input.name)) throw new HttpError(422, 'Enter your name', { name: ['Enter your name only'] });
  if (!pledgeByContact(`${at.id}|${input.phone ?? input.email}`) || !pledgeBySchool(at.id)) throw new HttpError(429, 'We already have several offers from you today. The school will call you.');
  const ref = code('SP');
  const { pid, pay } = await inLocale(at, async () => {
    const pid = await withTenant({ institutionId: at.id, userId: '' }, async (tx) =>
      (
        await tx.query<{ id: string }>(`insert into support_pledges (institution_id, need_id, reference, name, phone, email, amount, message, hide_name) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`, [
          at.id, id, ref, input.name, input.phone ?? null, input.email ?? null, input.amount, input.message, input.hideName,
        ])
      ).rows[0].id,
    );
    return { pid, pay: await withSystem((tx) => officialPay(tx, at.id, at.demo)) };
  });
  await tellSchool(at.id, SUPPORT_PERMS, { template: 'support_pledge', body: `${input.name} wants to give ${howMuch(input.amount, at.unit)} for “${at.title}”. Call them to say thank you and agree how.`, entity: 'support_pledge', entityId: pid });
  // For a learner's money the reference works as the account: it lands in Fees with no name on it, and the bursar puts it on the right learner.
  const account = pay?.type === 'paybill' && pay.takesReference && at.unit === 'KES' && at.scope === 'learner' ? ref : null;
  return c.json({ reference: ref, amount: input.amount, unit: at.unit, school: shown(at), pay: pay && { number: pay.number, type: pay.type, account } }, 201);
});

// ───────────────────────── Jobs
r.get('/public/jobs', async (c) => {
  const f = query(c, z.object({ county: zText, kind: z.enum(['teaching', 'other']).optional().catch(undefined), school: z.string().trim().max(120).optional(), q: zText }));
  await cleanApplicants();
  const out = await withSystem(async (tx) => {
    if (!(await opportunitiesReady(tx))) return { available: false, counties: [], jobs: [] };
    const w = filters();
    if (f.school) w.add('i.slug = $?', f.school);
    if (f.county) w.add('i.region = $?', f.county);
    if (f.kind) w.add('j.is_teaching = $?', f.kind === 'teaching');
    if (f.q) w.add(`(lower(j.title) like $? or lower(i.name) like $? or lower(array_to_string(j.subjects, ' ')) like $?)`, like(f.q));
    const jobs = await jobRows(tx, `${f.school ? 'true' : `${realSchools()} and j.listed`} and ${w.where}`, w.params);
    const counties = (await tx.query<{ region: string }>(`select distinct i.region from job_openings j join institutions i on i.id = j.institution_id where ${OPEN_JOB} and j.listed and ${realSchools()} and i.region is not null order by 1`)).rows.map((x) => x.region);
    return { available: true, counties, jobs };
  });
  return c.json(out);
});

type JobRow = PublicSchoolRow & { jobId: string; title: string; requirements: string[]; askTsc: boolean; open: boolean };
async function openJob(id: string): Promise<JobRow> {
  const j = await withSystem(async (tx) => {
    await needReady(tx);
    return (
      await tx.query<JobRow>(`select ${SCHOOL_COLS}, j.id as "jobId", j.title, j.requirements, j.ask_tsc as "askTsc", (${OPEN_JOB}) as open from job_openings j join institutions i on i.id = j.institution_id where j.id = $1 and j.taken_down_at is null`, [id])
    ).rows[0];
  });
  if (!j || !j.open) throw new HttpError(409, 'This job is closed. Please look at the other openings.');
  return j;
}

r.get('/public/jobs/:id', async (c) => {
  const id = zUuid.parse(c.req.param('id'));
  const out = await withSystem(async (tx) => {
    await needReady(tx);
    const j = (
      await tx.query<any>(
        `select j.id, j.title, j.is_teaching as "isTeaching", j.subjects, j.employment_type as "employmentType", j.about, j.requirements, j.ask_tsc as "askTsc", j.pay, j.starts_on as "startsOn", j.deadline, j.places,
           j.institution_id as "institutionId", (${OPEN_JOB}) as open
         from job_openings j join institutions i on i.id = j.institution_id where j.id = $1 and j.published_at is not null and j.taken_down_at is null and i.status = 'active'`,
        [id],
      )
    ).rows[0];
    if (!j) throw new HttpError(404, 'This job is no longer here, or the link is wrong');
    const s = (await tx.query<PublicSchoolRow>(`select ${SCHOOL_COLS} from institutions i where i.id = $1`, [j.institutionId])).rows[0];
    const { institutionId: _i, ...job } = j;
    return { job, school: shown(s), keepMonths: KEEP_MONTHS };
  });
  return c.json(out);
});

// ───── Papers: private from the first second, and owned by a secret kept in that browser until the form is sent.
const MAX_FILES = 4;
const MAX_PHOTO = 1_200_000;
const MAX_PDF = 3_000_000;
const zDraft = z.string().min(20).max(80);
const PDF_RE = /^data:application\/pdf;base64,([A-Za-z0-9+/=]+)$/;

/** What the bytes really are, whatever the phone called the file. */
export function checkPaper(dataUrl: string): { mime: string; data: string; bytes: number } {
  const fail = (msg: string) => new HttpError(422, msg, { file: [msg] });
  const pdf = PDF_RE.exec(dataUrl);
  const img = pdf ? null : IMAGE_RE.exec(dataUrl);
  if (!pdf && !img) throw fail('Use a PDF or a photo');
  const data = pdf ? pdf[1] : img![2];
  const bytes = Buffer.from(data, 'base64');
  if (pdf) {
    if (bytes.length > MAX_PDF) throw fail('This PDF is too large. Use one under 3 MB, or take photos of the pages.');
    if (bytes.length < 60 || bytes.subarray(0, 5).toString('latin1') !== '%PDF-' || !bytes.subarray(-2048).toString('latin1').includes('%%EOF')) throw fail('That PDF could not be opened. Save it again, or take photos of the pages.');
    if (/\/(JavaScript|Launch|EmbeddedFile)\b/.test(bytes.toString('latin1'))) throw fail('This PDF has hidden parts we do not accept. Print it to a new PDF, or take photos of the pages.');
    return { mime: 'application/pdf', data, bytes: bytes.length };
  }
  if (bytes.length > MAX_PHOTO) throw fail('That photo is too large. Take it again a little further away.');
  const real = bytes[0] === 0xff && bytes[1] === 0xd8 ? 'image/jpeg' : bytes.subarray(1, 4).toString('latin1') === 'PNG' ? 'image/png' : bytes.subarray(8, 12).toString('latin1') === 'WEBP' ? 'image/webp' : null;
  if (bytes.length < 200 || real !== img![1]) throw fail('That photo could not be opened. Try again.');
  return { mime: real, data, bytes: bytes.length };
}

r.post('/public/jobs/:id/files', async (c) => {
  const id = zUuid.parse(c.req.param('id'));
  if (!filesByIp(clientIp(c))) throw new HttpError(429, 'Too many files from this network. Please try again in an hour. You can also apply without them.');
  const input = await body(c, z.object({ draft: zDraft, name: z.string().trim().max(120).default('Paper'), file: z.string({ required_error: 'Add a file' }).max(4_100_000, 'This file is too large. Use one under 3 MB.') }));
  const hash = sha256(input.draft);
  if (!filesByDraft(hash)) throw new HttpError(429, 'Too many files. You can apply now and bring the rest to the interview.');
  const paper = checkPaper(input.file);
  const j = await openJob(id);
  if (!filesBySchool(j.id)) throw new HttpError(429, 'The school has received many files today. Please apply without them and bring them to the interview.');
  const out = await withTenant({ institutionId: j.id, userId: '' }, async (tx) => {
    const n = (await tx.query<{ n: number }>(`select count(*)::int as n from job_files where draft_hash = $1 and application_id is null`, [hash])).rows[0].n;
    if (n >= MAX_FILES) throw new HttpError(422, `You can add up to ${MAX_FILES} files`);
    return (
      await tx.query<{ id: string }>(`insert into job_files (institution_id, job_id, draft_hash, name, mime, data, bytes) values ($1,$2,$3,$4,$5,$6,$7) returning id`, [j.id, id, hash, input.name || 'Paper', paper.mime, paper.data, paper.bytes])
    ).rows[0];
  });
  return c.json({ id: out.id, name: input.name, bytes: paper.bytes }, 201);
});

r.post('/public/jobs/files/:id/remove', async (c) => {
  const id = zUuid.parse(c.req.param('id'));
  const { draft } = await body(c, z.object({ draft: zDraft }));
  await withSystem(async (tx) => {
    await needReady(tx);
    await tx.query(`delete from job_files where id = $1 and draft_hash = $2 and application_id is null`, [id, sha256(draft)]);
  });
  return c.json({ ok: true });
});

r.post('/public/jobs/:id/apply', async (c) => {
  const id = zUuid.parse(c.req.param('id'));
  if (!applyByIp(clientIp(c))) throw new HttpError(429, 'Too many applications from this network. Please try again in an hour, or call the school.');
  const j = await openJob(id);
  const input = await inLocale(j, () =>
    body(
      c,
      z.object({
        name: z.string().trim().min(3, 'Enter your full name').max(120),
        phone: zPhone,
        email: zOptEmail,
        tscNo: zLine(20),
        meets: zLines(20, 200),
        note: zLine(800),
        draft: zDraft.optional(),
        agree: z.literal(true, { errorMap: () => ({ message: 'Please agree so the school can read your details' }) }),
        website: z.string().max(200).optional(),
      }),
    ),
  );
  if (input.website) throw new HttpError(400, 'We could not accept this. Please try again.');
  if (!applyByPhone(input.phone)) throw new HttpError(429, 'This phone number has applied for many jobs today. Please continue tomorrow.');
  const reference = code('JB');
  let aid: string;
  try {
    aid = await withTenant({ institutionId: j.id, userId: '' }, async (tx) => {
      const a = (
        await tx.query<{ id: string }>(`insert into job_applications (institution_id, job_id, reference, name, phone, email, tsc_no, meets, note) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`, [
          j.id, id, reference, input.name, input.phone, input.email ?? null, j.askTsc ? input.tscNo : null, input.meets.filter((m) => j.requirements.includes(m)), input.note,
        ])
      ).rows[0].id;
      if (input.draft) await tx.query(`update job_files set application_id = $2, draft_hash = null where draft_hash = $1 and job_id = $3 and application_id is null`, [sha256(input.draft), a, id]);
      return a;
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'This phone number has already applied for this job. The school has your details.', { phone: ['Already applied'] });
    throw e;
  }
  await tellSchool(j.id, JOB_PERMS, { template: 'job_application', body: `${input.name} applied for ${j.title}.`, entity: 'job_application', entityId: aid });
  return c.json({ reference, title: j.title, school: shown(j) }, 201);
});

/** Phone and reference together. A wrong pair always gives the same answer. Private notes are never sent. */
r.post('/public/jobs/status', async (c) => {
  if (!statusByIp(clientIp(c))) throw new HttpError(429, 'Too many tries. Wait a few minutes and try again.');
  const input = await body(c, z.object({ reference: z.string().trim().toUpperCase().min(4, 'Enter your reference').max(20), phone: z.string().trim().min(7, 'Enter your phone number').max(20) }));
  const tail = input.phone.replace(/\D/g, '').slice(-9);
  const a = await withSystem(async (tx) => {
    await needReady(tx);
    return (
      await tx.query<any>(
        `select a.stage, a.created_at as "appliedAt", j.title, i.name as "schoolName", i.phone as "schoolPhone", i.institution_type as "schoolType" from job_applications a join job_openings j on j.id = a.job_id join institutions i on i.id = a.institution_id
         where a.reference = $1 and right(regexp_replace(a.phone, '\\D', '', 'g'), 9) = $2`,
        [input.reference, tail],
      )
    ).rows[0];
  });
  if (!a || tail.length < 9) throw new HttpError(404, 'We could not find that. Check the reference and the phone number you applied with.');
  return c.json(a);
});

// ───────────────────────── "Something is wrong with this post", and taking posts down (Owlbrain only)
const POSTS = { need: 'support_needs', offer: 'support_offers', job: 'job_openings' } as const;
const zKind = z.enum(['need', 'offer', 'job']);

r.post('/public/report', async (c) => {
  if (!reportByIp(clientIp(c))) throw new HttpError(429, 'Thank you. We already have several reports from you and will look at them.');
  const input = await body(c, z.object({ kind: zKind, id: zUuid, reason: z.enum(['asks_money', 'names_child', 'not_true', 'other'], { errorMap: () => ({ message: 'Choose one' }) }), detail: zLine(500) }));
  await withSystem(async (tx) => {
    await needReady(tx);
    const p = (await tx.query<{ school: string }>(`select institution_id as school from ${POSTS[input.kind]} where id = $1`, [input.id])).rows[0];
    if (!p) throw new HttpError(404, 'This post is no longer here');
    await tx.query(`insert into opportunity_reports (school_id, post_kind, post_id, reason, detail) values ($1,$2,$3,$4,$5)`, [p.school, input.kind, input.id, input.reason, input.detail]);
  });
  return c.json({ ok: true }, 201);
});

const platform = (c: any) => {
  const auth = requireAuth(c);
  if (!auth.user.isPlatformAdmin) throw new HttpError(403, 'Platform administrators only');
  return auth;
};

/** Public posts of every school, reported ones first. The words shown are the public words. */
r.get('/platform/opportunities', async (c) => {
  platform(c);
  const out = await withSystem(async (tx) => {
    if (!(await opportunitiesReady(tx))) return { available: false, posts: [] };
    const one = (kind: string, table: string, text: string) =>
      `select '${kind}' as kind, p.id, p.title, ${text} as text, i.name as school, p.published_at as at, p.status, p.taken_down_at as "takenDownAt", p.taken_down_reason as "takenDownReason",
         (select count(*)::int from opportunity_reports x where x.post_id = p.id and x.handled_at is null) as reports,
         coalesce((select jsonb_agg(jsonb_build_object('reason', x.reason, 'detail', x.detail, 'at', x.created_at) order by x.created_at desc) from opportunity_reports x where x.post_id = p.id and x.handled_at is null), '[]') as why
       from ${table} p join institutions i on i.id = p.institution_id where p.published_at is not null`;
    const posts = (
      await tx.query<any>(
        `select * from (${one('need', 'support_needs', 'p.story')} union all ${one('offer', 'support_offers', 'p.who_can_get')} union all ${one('job', 'job_openings', 'p.about')}) z order by (reports > 0) desc, reports desc, at desc limit 200`,
      )
    ).rows.map((p) => ({ ...p, why: typeof p.why === 'string' ? JSON.parse(p.why) : p.why }));
    return { available: true, posts };
  });
  return c.json(out);
});

r.post('/platform/opportunities/:kind/:id', async (c) => {
  const auth = platform(c);
  const kind = zKind.parse(c.req.param('kind'));
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ action: z.enum(['take_down', 'restore', 'fine']), reason: zLine(300) }));
  if (input.action === 'take_down' && !input.reason) throw new HttpError(422, 'Say why. The school will see this.', { reason: ['Say why'] });
  const p = await withSystem(async (tx) => {
    await needReady(tx);
    const p = (await tx.query<{ school: string; title: string }>(`select institution_id as school, title from ${POSTS[kind]} where id = $1 for update`, [id])).rows[0];
    if (!p) throw new HttpError(404, 'This post was not found');
    if (input.action === 'take_down') await tx.query(`update ${POSTS[kind]} set taken_down_at = now(), taken_down_reason = $2 where id = $1`, [id, input.reason]);
    if (input.action === 'restore') await tx.query(`update ${POSTS[kind]} set taken_down_at = null, taken_down_reason = null where id = $1`, [id]);
    await tx.query(`update opportunity_reports set handled_at = now(), handled_by = $2 where post_id = $1 and handled_at is null`, [id, auth.user.id]);
    await audit(tx, { institutionId: p.school, user: auth.user }, `post.${input.action}`, kind, id, { reason: input.reason });
    return p;
  });
  if (input.action === 'take_down')
    await tellSchool(p.school, kind === 'job' ? JOB_PERMS : SUPPORT_PERMS, { template: kind === 'job' ? 'job_taken_down' : 'support_taken_down', body: `Owlbrain took down “${p.title}”. Reason: ${input.reason}`, entity: 'post_taken_down', entityId: id });
  return c.json({ ok: true });
});
