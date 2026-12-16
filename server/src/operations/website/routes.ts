import { Hono } from 'hono';
import { z } from 'zod';
import { withSystem, withTenant, type Tx } from '../../core/db/client.js';
import { audit, can, requirePerm, tenant, type Env, type TenantAuth } from '../../core/identity/context.js';
import { clientIp, rateLimit } from '../../core/identity/security.js';
import { body, HttpError, zDate, zEmail, zPhone, zUuid } from '../../core/lib/http.js';
import { localDate } from '../../core/lib/time.js';
import { getCountry } from '../../core/locale/countries.js';
import { appUrl } from '../../core/messaging/outbox.js';
import { externalProviderEnabled } from '../../intelligence/assistant/routes.js';
import { isSection } from '../academics/sections.js';
import { isClosed, publicSchool, settingsOf, withLocaleOf } from '../admissions/store.js';
import { newsHtml } from './embed.js';
import { WebsiteError } from './errors.js';
import { contrastWithWhite, mapLink, socialLink, type FieldKey, type Suggestion } from './fields.js';
import { readImage } from './images.js';
import { readWebsite } from './reader.js';
import type { Getter } from './safe-fetch.js';
import { logoPath, needWebsite, photoPath, publicNews, saveSitePage, schoolPage, schoolRow, sitePage, websiteReady } from './store.js';
import { siteTidier } from './tidy.js';

/**
 * A school's own website, both ways: reading it to save typing, and pieces to put on it. Schools
 * without one get a free public page at /school/:slug, off until a leader turns it on.
 */
export const websiteRoutes = new Hono<Env>();

export const READS_PER_HOUR = 6;
const MAX_PHOTOS = 8;
const LOGO_BYTES = 400_000;
const PHOTO_BYTES = 1_200_000;

let getter: Getter | undefined;
/** Tests answer for the network. */
export function setWebsiteGetter(g: Getter | undefined) {
  getter = g;
}

const guard = (c: Parameters<typeof requirePerm>[0]) => requirePerm(c, 'institution.manage');

// ───────────────────────── What each field must look like before it is saved
const text = (min: number, max: number) => z.string().trim().min(min, 'Too short').max(max, `Use ${max} letters or fewer`);
const items = (max: number) => z.array(text(2, 60)).max(max).transform((v) => [...new Map(v.map((x) => [x.toLowerCase(), x])).values()]);
const zPhoneLoose = z.string().trim().regex(/^\+?[\d ()-]{7,18}$/, 'Enter a phone number');
const zMap = z.string().trim().max(500).transform((v, ctx) => mapLink(v) ?? (ctx.addIssue({ code: 'custom', message: 'Paste the Share link from Google Maps' }), z.NEVER));
const zSocials = z.record(z.string().max(20), z.string().trim().max(300)).transform((v, ctx) => {
  const out: Record<string, string> = {};
  for (const url of Object.values(v)) {
    if (!url) continue;
    const s = socialLink(/^https?:/i.test(url) ? url : `https://${url}`);
    if (!s) {
      ctx.addIssue({ code: 'custom', message: `${url.slice(0, 60)} is not a Facebook, Instagram, X, YouTube, TikTok or LinkedIn page` });
      return z.NEVER;
    }
    out[s.site] = s.url;
  }
  return out;
});
const zFeeLinks = z.array(z.object({ title: text(1, 100), url: z.string().trim().url('Use a full link').max(500).refine((u) => /^https?:\/\//i.test(u), 'Use a full link') })).max(6);
const zEvents = z
  .array(z.object({ title: text(2, 160), startsOn: zDate, endsOn: zDate, kind: z.enum(['term', 'holiday', 'exam', 'meeting', 'sports', 'parents_day', 'trip', 'other']) }).refine((e) => !Number.isNaN(Date.parse(e.startsOn)) && e.endsOn >= e.startsOn && Date.parse(e.endsOn) - Date.parse(e.startsOn) <= 366 * 86_400_000, 'Check the dates'))
  .max(20);
const zColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour like #1d4ed8');

const FIELD: Record<FieldKey, z.ZodTypeAny> = {
  name: text(3, 120),
  motto: text(2, 160),
  logo: z.object({ url: z.string().max(2000).optional(), image: z.string().max(600_000, 'That picture is too large. Try a smaller one.') }),
  color: zColor.refine((v) => contrastWithWhite(v) >= 2.5, 'That colour is too light for white words'),
  phone: zPhone,
  otherPhones: z.array(zPhoneLoose).max(4),
  whatsapp: zPhone,
  email: zEmail,
  postalAddress: text(3, 160),
  county: text(2, 60),
  mapUrl: zMap,
  about: text(10, 1500),
  mission: text(5, 600),
  vision: text(5, 600),
  dayBoarding: z.enum(['day', 'boarding', 'both']),
  learnerMix: z.enum(['mixed', 'boys', 'girls']),
  ownership: z.enum(['public', 'private', 'faith', 'community']),
  clubs: items(30),
  departments: items(25),
  events: zEvents,
  feeLinks: zFeeLinks,
  socials: zSocials,
  sections: z.array(z.string().refine(isSection, 'Unknown section')).max(13),
  subjects: items(60),
};
/** Fields kept on the school itself, and those kept with its public page. */
const ON_SCHOOL: Partial<Record<FieldKey, string>> = { name: 'name', motto: 'motto', color: 'primary_color', phone: 'phone', email: 'email', county: 'region', dayBoarding: 'day_boarding', learnerMix: 'learner_mix', ownership: 'ownership' };
const ON_PAGE: FieldKey[] = ['otherPhones', 'whatsapp', 'postalAddress', 'mapUrl', 'about', 'mission', 'vision', 'clubs', 'feeLinks', 'socials'];

async function currentValues(tx: Tx, institutionId: string): Promise<Partial<Record<FieldKey, unknown>>> {
  const s = await schoolRow(tx, institutionId);
  const p = await sitePage(tx);
  const departments = (await tx.query<{ name: string }>(`select name from departments order by name`)).rows.map((r) => r.name);
  const subjects = (await tx.query<{ name: string }>(`select name from subjects order by name`)).rows.map((r) => r.name);
  return {
    name: s.name, motto: s.motto, logo: s.logoUrl, color: s.primaryColor, phone: s.phone, email: s.email, county: s.region, dayBoarding: s.dayBoarding, learnerMix: s.learnerMix,
    ownership: s.ownership, sections: s.sections, departments, subjects, otherPhones: p.otherPhones, whatsapp: p.whatsapp, postalAddress: p.postalAddress, mapUrl: p.mapUrl,
    about: p.about, mission: p.mission, vision: p.vision, clubs: p.clubs, feeLinks: p.feeLinks, socials: p.socials,
  };
}

const key = (v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase().replace(/\s+/g, ' ') : JSON.stringify(v));
/** Adds what Owlbrain has now, and whether the website says anything new. */
async function compare(tx: Tx, institutionId: string, list: Suggestion[]) {
  const now = await currentValues(tx, institutionId);
  const known = (await tx.query<{ k: string }>(`select starts_on::text || '|' || lower(title) as k from calendar_events where ends_on >= $1::date`, [localDate()])).rows.map((r) => r.k);
  return list.map((s) => {
    const current = now[s.field] ?? null;
    let same = false;
    if (s.field === 'events') same = (s.value as { startsOn: string; title: string }[]).every((e) => known.includes(`${e.startsOn}|${e.title.toLowerCase()}`));
    else if (s.field === 'logo') same = false;
    else if (Array.isArray(s.value) && Array.isArray(current)) {
      const have = new Set(current.map(key));
      same = s.value.every((x) => have.has(key(x)));
    } else if (s.field === 'socials') same = Object.entries(s.value as object).every(([k, v]) => (current as any)?.[k] === v);
    else same = current != null && key(current) === key(s.value);
    const empty = current == null || current === '' || (typeof current === 'object' && !Object.keys(current as object).length);
    return { ...s, current: empty ? null : current, same };
  });
}

// ───────────────────────── Read and approve
websiteRoutes.post('/website/read', async (c) => {
  const auth = guard(c);
  const input = await body(c, z.object({ url: z.string().trim().min(4, 'Paste your website link').max(300, 'That link is too long') }));
  const started = await tenant(auth, async (tx) => {
    await needWebsite(tx);
    // One at a time per school, so two taps cannot both take the last reading of the hour.
    await tx.query(`select pg_advisory_xact_lock(hashtext($1))`, [`website:${auth.institutionId}`]);
    const used = (await tx.query<{ n: number }>(`select count(*)::int as n from website_reads where created_at > now() - interval '1 hour'`)).rows[0].n;
    if (used >= READS_PER_HOUR) throw new HttpError(429, 'You have read your website several times this hour. Please try again in an hour.');
    return (await tx.query<{ id: string }>(`insert into website_reads (institution_id, url, read_by) values ($1,$2,$3) returning id`, [auth.institutionId, input.url, auth.user.id])).rows[0].id;
  });
  const finish = (tx: Tx, outcome: string, found: number) => tx.query(`update website_reads set outcome = $2, found = $3 where id = $1`, [started, outcome, found]);
  const tidier = siteTidier();
  try {
    const r = await readWebsite(input.url, { today: localDate(), country: auth.locale.country, get: getter, tidier: tidier && (await externalProviderEnabled(auth)) ? tidier : null });
    return c.json(
      await tenant(auth, async (tx) => {
        await finish(tx, 'ok', r.suggestions.length);
        await audit(tx, auth, 'website.read', 'institution', auth.institutionId, { url: r.url, pages: r.pages.length, found: r.suggestions.map((s) => s.field), ai: r.ai });
        return { ...r, suggestions: await compare(tx, auth.institutionId, r.suggestions) };
      }),
    );
  } catch (e) {
    if (!(e instanceof WebsiteError)) throw e;
    await tenant(auth, (tx) => finish(tx, e.code, 0));
    throw new HttpError(422, e.message, { url: [e.message], code: [e.code] });
  }
});

websiteRoutes.post('/website/apply', async (c) => {
  const auth = guard(c);
  const input = await body(
    c,
    z.object({
      url: z.string().trim().url().max(300).refine((u) => /^https?:\/\//i.test(u), 'Use a full link'),
      items: z.array(z.object({ field: z.enum(Object.keys(FIELD) as [FieldKey, ...FieldKey[]]), value: z.unknown() })).max(30),
    }),
  );
  // Check everything first: either all of it is saved or none of it.
  const values: Partial<Record<FieldKey, any>> = {};
  const problems: Record<string, string[]> = {};
  for (const { field, value } of input.items) {
    const r = FIELD[field].safeParse(value);
    if (r.success) values[field] = r.data;
    else problems[field] = [r.error.issues[0].message];
  }
  const regions = getCountry(auth.locale.country).regions;
  if (values.county && regions) {
    const match = regions.find((x) => key(x) === key(values.county));
    if (match) values.county = match;
    else problems.county = ['Choose one of the counties'];
  }
  if (Object.keys(problems).length) throw new HttpError(422, 'Some details need a look before we can save them', problems);
  const logo = values.logo ? readImage(values.logo.image, LOGO_BYTES, 'logo') : null;

  const out = await tenant(auth, async (tx) => {
    await needWebsite(tx);
    const before = await currentValues(tx, auth.institutionId);
    const skipped: { field: FieldKey; reason: string }[] = [];
    if (values.departments && !can(auth, 'academics.manage')) {
      skipped.push({ field: 'departments', reason: 'Ask someone who manages academics to add departments.' });
      delete values.departments;
    }
    if (values.events && !can(auth, 'calendar.manage')) {
      skipped.push({ field: 'events', reason: 'Ask someone who manages the calendar to add these dates.' });
      delete values.events;
    }
    const sets = (Object.keys(ON_SCHOOL) as FieldKey[]).filter((k) => values[k] !== undefined);
    await tx.query(`update institutions set website = $2${sets.map((k, i) => `, ${ON_SCHOOL[k]} = $${i + 3}`).join('')} where id = $1`, [auth.institutionId, input.url, ...sets.map((k) => values[k])]);
    const page = Object.fromEntries(ON_PAGE.filter((k) => values[k] !== undefined).map((k) => [k, values[k]]));
    if (Object.keys(page).length) await saveSitePage(tx, auth.institutionId, auth.user.id, page);
    for (const name of values.departments ?? [])
      await tx.query(`insert into departments (institution_id, name, kind) select $1::uuid, $2::text, 'academic' where not exists (select 1 from departments where lower(name) = lower($2))`, [auth.institutionId, name]);
    for (const e of values.events ?? [])
      await tx.query(
        `insert into calendar_events (institution_id, title, kind, starts_on, ends_on, created_by) select $1::uuid, $2::text, $3::text, $4::date, $5::date, $6::uuid
         where not exists (select 1 from calendar_events where starts_on = $4::date and lower(title) = lower($2))`,
        [auth.institutionId, e.title, e.kind, e.startsOn, e.endsOn, auth.user.id],
      );
    const applied: Record<string, unknown> = { website: input.url, ...values };
    if (logo) applied.logo = await saveLogo(tx, auth, logo);
    const fields = Object.keys(values) as FieldKey[];
    const changes = Object.fromEntries(sets.filter((k) => key(before[k]) !== key(values[k])).map((k) => [k, { from: before[k] ?? null, to: values[k] }]));
    await audit(tx, auth, 'website.imported', 'institution', auth.institutionId, { url: input.url, fields, changes, ...(values.logo?.url ? { logoFrom: String(values.logo.url).slice(0, 300) } : {}) });
    return { applied, skipped };
  });
  return c.json(out);
});

// ───────────────────────── Logo
async function saveLogo(tx: Tx, auth: TenantAuth, img: { mime: string; base64: string }) {
  await tx.query(`delete from school_files where kind = 'logo'`);
  const id = (await tx.query<{ id: string }>(`insert into school_files (institution_id, kind, mime, data, uploaded_by) values ($1,'logo',$2,$3,$4) returning id`, [auth.institutionId, img.mime, img.base64, auth.user.id])).rows[0].id;
  await tx.query(`update institutions set logo_url = $2 where id = $1`, [auth.institutionId, logoPath(id)]);
  return logoPath(id);
}

websiteRoutes.put('/institution/logo', async (c) => {
  const auth = guard(c);
  const input = await body(c, z.object({ image: z.string().max(600_000, 'That picture is too large. Try a smaller one.') }));
  const img = readImage(input.image, LOGO_BYTES);
  const logoUrl = await tenant(auth, async (tx) => {
    await needWebsite(tx);
    const url = await saveLogo(tx, auth, img);
    await audit(tx, auth, 'institution.logo_changed', 'institution', auth.institutionId, { mime: img.mime });
    return url;
  });
  return c.json({ logoUrl });
});

websiteRoutes.delete('/institution/logo', async (c) => {
  const auth = guard(c);
  await tenant(auth, async (tx) => {
    if (await websiteReady(tx)) await tx.query(`delete from school_files where kind = 'logo'`);
    await tx.query(`update institutions set logo_url = null where id = $1`, [auth.institutionId]);
    await audit(tx, auth, 'institution.logo_removed', 'institution', auth.institutionId);
  });
  return c.json({ logoUrl: null });
});

// ───────────────────────── The "Your website" settings page
websiteRoutes.get('/website', async (c) => {
  const auth = guard(c);
  const data = await tenant(auth, async (tx) => {
    const school = await schoolRow(tx, auth.institutionId);
    const base = { available: await websiteReady(tx), website: school.website as string | null, slug: school.slug as string, origin: appUrl() };
    if (!base.available) return base;
    const used = (await tx.query<{ n: number }>(`select count(*)::int as n from website_reads where created_at > now() - interval '1 hour'`)).rows[0].n;
    const news = (await tx.query(`select id, title, left(body, 160) as body, published_at as "publishedAt", audience, public_at is not null as "isPublic" from announcements order by published_at desc limit 20`)).rows;
    const events = (
      await tx.query(`select id, title, starts_on::text as "startsOn", ends_on::text as "endsOn", audience, public_at is not null as "isPublic" from calendar_events where ends_on >= $1::date order by starts_on limit 30`, [localDate()])
    ).rows;
    const st = await settingsOf(tx);
    const applyOpen = !!st && !isClosed(st, localDate());
    return { ...base, readsLeft: Math.max(0, READS_PER_HOUR - used), applyOpen, news, events, preview: await schoolPage(tx, auth.institutionId) };
  });
  return c.json(data);
});

const orNull = <S extends z.ZodTypeAny>(s: S) => z.union([z.literal('').transform(() => null), z.null(), s]).optional();
websiteRoutes.put('/website/page', async (c) => {
  const auth = guard(c);
  const input = await body(
    c,
    z.object({
      about: orNull(text(1, 1500)), mission: orNull(text(1, 600)), vision: orNull(text(1, 600)), postalAddress: orNull(text(1, 160)), mapUrl: orNull(zMap), whatsapp: orNull(zPhone),
      otherPhones: z.array(zPhoneLoose).max(4).optional(), clubs: items(30).optional(), socials: zSocials.optional(), feeLinks: zFeeLinks.optional(), showTerms: z.boolean().optional(),
    }),
  );
  await tenant(auth, async (tx) => {
    await needWebsite(tx);
    await saveSitePage(tx, auth.institutionId, auth.user.id, input as any);
    await audit(tx, auth, 'website.page_changed', 'institution', auth.institutionId, { fields: Object.keys(input) });
  });
  return c.json({ ok: true });
});

websiteRoutes.put('/website/published', async (c) => {
  const auth = guard(c);
  const { on } = await body(c, z.object({ on: z.boolean() }));
  await tenant(auth, async (tx) => {
    await needWebsite(tx);
    await tx.query(
      `insert into school_sites (institution_id, published, published_at, updated_by) values ($1,$2, case when $2 then now() end, $3)
       on conflict (institution_id) do update set published = $2, published_at = case when $2 then now() end, updated_by = $3, updated_at = now()`,
      [auth.institutionId, on, auth.user.id],
    );
    await audit(tx, auth, on ? 'website.page_opened' : 'website.page_closed', 'institution', auth.institutionId);
  });
  return c.json({ published: on });
});

websiteRoutes.post('/website/photos', async (c) => {
  const auth = guard(c);
  const input = await body(
    c,
    z.object({
      image: z.string().max(1_700_000, 'That photo is too large. Try another one.'),
      caption: z.string().trim().max(120).optional(),
      permission: z.literal(true, { errorMap: () => ({ message: 'Confirm that everyone in the photo has agreed' }) }),
    }),
  );
  const img = readImage(input.image, PHOTO_BYTES);
  const out = await tenant(auth, async (tx) => {
    await needWebsite(tx);
    await tx.query(`select pg_advisory_xact_lock(hashtext($1))`, [`photos:${auth.institutionId}`]);
    const n = (await tx.query<{ n: number }>(`select count(*)::int as n from school_files where kind = 'photo'`)).rows[0].n;
    if (n >= MAX_PHOTOS) throw new HttpError(422, `You have ${MAX_PHOTOS} photos, which is the most a page can show. Remove one first.`);
    const id = (
      await tx.query<{ id: string }>(`insert into school_files (institution_id, kind, mime, data, caption, permission_at, uploaded_by) values ($1,'photo',$2,$3,$4,now(),$5) returning id`, [
        auth.institutionId, img.mime, img.base64, input.caption || null, auth.user.id,
      ])
    ).rows[0].id;
    await audit(tx, auth, 'website.photo_added', 'school_file', id, { permissionConfirmed: true });
    return { id, url: photoPath(id), caption: input.caption || null };
  });
  return c.json(out, 201);
});

websiteRoutes.delete('/website/photos/:id', async (c) => {
  const auth = guard(c);
  const id = zUuid.parse(c.req.param('id'));
  await tenant(auth, async (tx) => {
    await needWebsite(tx);
    const r = await tx.query(`delete from school_files where id = $1 and kind = 'photo' returning id`, [id]);
    if (!r.rows.length) throw new HttpError(404, 'Photo not found');
    await audit(tx, auth, 'website.photo_removed', 'school_file', id);
  });
  return c.json({ ok: true });
});

/** Shows one announcement or event to the public, or takes it back. */
websiteRoutes.put('/website/public', async (c) => {
  const auth = guard(c);
  const input = await body(c, z.object({ kind: z.enum(['news', 'event']), id: zUuid, on: z.boolean() }));
  await tenant(auth, async (tx) => {
    await needWebsite(tx);
    const r = await tx.query<{ title: string }>(`update ${input.kind === 'news' ? 'announcements' : 'calendar_events'} set public_at = case when $2 then now() end where id = $1 returning title`, [input.id, input.on]);
    if (!r.rows.length) throw new HttpError(404, 'Not found');
    await audit(tx, auth, input.on ? 'website.made_public' : 'website.made_private', input.kind === 'news' ? 'announcement' : 'calendar_event', input.id, { title: r.rows[0].title });
  });
  return c.json({ ok: true });
});

// ───────────────────────── Public
const publicHits = rateLimit(600, 10 * 60_000);
const allow = (c: Parameters<typeof clientIp>[0]) => {
  if (!publicHits(clientIp(c))) throw new HttpError(429, 'Too many visits from this network. Please wait a few minutes.');
};

websiteRoutes.get('/public/school/:slug', async (c) => {
  allow(c);
  const s = await publicSchool(c.req.param('slug'));
  const data = await withLocaleOf(s, () => withTenant({ institutionId: s.id, userId: '' }, async (tx) => ((await websiteReady(tx)) && (await sitePage(tx)).published ? schoolPage(tx, s.id) : null)));
  // The same answer as for a school that does not exist.
  if (!data) throw new HttpError(404, 'We could not find that school. Check the link with the school.');
  return c.json(data, 200, { 'Cache-Control': 'public, max-age=60' });
});

const FILE_HEADERS = { 'Content-Security-Policy': "default-src 'none'; sandbox", 'Cross-Origin-Resource-Policy': 'cross-origin' };
websiteRoutes.get('/public/logos/:id', async (c) => {
  const id = zUuid.safeParse(c.req.param('id'));
  const f = id.success && (await withSystem(async (tx) => ((await websiteReady(tx)) ? (await tx.query<{ mime: string; data: string }>(`select mime, data from school_files where id = $1 and kind = 'logo'`, [id.data])).rows[0] : null)));
  if (!f) throw new HttpError(404, 'Not found');
  return c.body(Buffer.from(f.data, 'base64'), 200, { 'Content-Type': f.mime, 'Cache-Control': 'public, max-age=31536000, immutable', ...FILE_HEADERS });
});

websiteRoutes.get('/public/school-photos/:id', async (c) => {
  const id = zUuid.safeParse(c.req.param('id'));
  const f =
    id.success &&
    (await withSystem(async (tx) =>
      (await websiteReady(tx))
        ? (
            await tx.query<{ mime: string; data: string; institution_id: string; live: boolean }>(
              `select f.mime, f.data, f.institution_id, coalesce(s.published, false) and i.status = 'active' as live
               from school_files f join institutions i on i.id = f.institution_id left join school_sites s on s.institution_id = f.institution_id where f.id = $1 and f.kind = 'photo'`,
              [id.data],
            )
          ).rows[0]
        : null,
    ));
  // Before the page is on, only the school's own people can see its photos (for the preview).
  if (!f || (!f.live && c.get('auth')?.institutionId !== f.institution_id)) throw new HttpError(404, 'Not found');
  return c.body(Buffer.from(f.data, 'base64'), 200, { 'Content-Type': f.mime, 'Cache-Control': f.live ? 'public, max-age=3600' : 'private, no-store', ...FILE_HEADERS });
});

websiteRoutes.get('/public/embed/:slug/news', async (c) => {
  allow(c);
  const s = await publicSchool(c.req.param('slug'));
  const html = await withLocaleOf(s, () =>
    withTenant({ institutionId: s.id, userId: '' }, async (tx) => {
      if (!(await websiteReady(tx))) throw new HttpError(404, 'Not found');
      const live = (await sitePage(tx)).published;
      return newsHtml({ school: s.name, color: s.primaryColor, timezone: s.timezone, ...(await publicNews(tx)), lang: c.req.query('lang') === 'sw' ? 'sw' : 'en', pageUrl: live ? `${appUrl()}/school/${encodeURIComponent(s.slug)}` : null });
    }),
  );
  return c.html(html, 200, { 'Cache-Control': 'public, max-age=300' });
});
