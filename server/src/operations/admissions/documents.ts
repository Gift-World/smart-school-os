import { Hono } from 'hono';
import { z } from 'zod';
import type { Tx } from '../../core/db/client.js';
import { audit, requirePerm, tenant, type Env } from '../../core/identity/context.js';
import { sha256 } from '../../core/identity/crypto.js';
import { clientIp, rateLimit } from '../../core/identity/security.js';
import { body, HttpError, zUuid } from '../../core/lib/http.js';
import { localDate } from '../../core/lib/time.js';
import { IMAGE_RE } from '../finance/slips.js';
import { readDocument, readsDocuments, type DocumentReading } from './document-reader.js';
import { fasterReady, needFaster } from './places.js';
import { inSchool, isClosed, loadApp, settingsOf } from './store.js';

/**
 * Photos sent with an application: birth certificate, report card, passport photo. Parents upload
 * them without signing in, so a photo belongs to a draft (a random secret kept in that browser)
 * until the form is sent. After that only staff with admissions.manage can see it. Photos of forms
 * that were never sent are deleted after two days.
 */
export const DOC_KINDS = ['birth_certificate', 'report_card', 'passport_photo', 'other'] as const;
const MAX_FILES = 4;
const MAX_BYTES = 1_200_000;
const TOO_LARGE = 'That photo is too large. Take it again a little further away.';

const uploadsByIp = rateLimit(40, 60 * 60_000);
const uploadsByDraft = rateLimit(15, 60 * 60_000);
const uploadsBySchool = rateLimit(1500, 24 * 60 * 60_000);
const readsByDraft = rateLimit(4, 24 * 60 * 60_000);
const readsByIp = rateLimit(20, 24 * 60 * 60_000);
const readsBySchool = rateLimit(200, 24 * 60 * 60_000);

const zImage = z.string({ required_error: 'Add a photo' }).max(1_700_000, TOO_LARGE);
const zDraft = z.string().min(20).max(80);

/** Checks the size and that the bytes really are the picture type they claim to be. */
function checkImage(dataUrl: string) {
  const m = IMAGE_RE.exec(dataUrl);
  const fail = (msg: string) => new HttpError(422, msg, { image: [msg] });
  if (!m) throw fail('Use a JPEG, PNG or WebP photo');
  const bytes = Buffer.from(m[2], 'base64');
  if (bytes.length > MAX_BYTES) throw fail(TOO_LARGE);
  const head = bytes.subarray(0, 12);
  const real = head[0] === 0xff && head[1] === 0xd8 ? 'image/jpeg' : head.subarray(1, 4).toString('latin1') === 'PNG' ? 'image/png' : head.subarray(8, 12).toString('latin1') === 'WEBP' ? 'image/webp' : null;
  if (bytes.length < 200 || real !== m[1]) throw fail('That photo could not be opened. Try again.');
  return { mediaType: m[1] as 'image/jpeg' | 'image/png' | 'image/webp', base64: m[2], bytes: bytes.length };
}

/** Photos of forms that were started but never sent. */
export async function clearOldDrafts(tx: Tx) {
  await tx.query(`delete from admission_documents where application_id is null and created_at < now() - interval '2 days'`);
}

/** Gives the draft's photos to the application it was sent with. */
export async function attachDrafts(tx: Tx, draft: string | undefined, applicationId: string) {
  if (!draft || !(await fasterReady(tx))) return 0;
  return (await tx.query(`update admission_documents set application_id = $2, draft_hash = null where draft_hash = $1 and application_id is null`, [sha256(draft), applicationId])).affectedRows ?? 0;
}

export async function documentsOf(tx: Tx, applicationId: string) {
  if (!(await fasterReady(tx))) return [];
  return (
    await tx.query(
      `select d.id, d.kind, d.bytes, d.created_at as "createdAt", u.full_name as "uploadedBy" from admission_documents d left join users u on u.id = d.uploaded_by
       where d.application_id = $1 order by array_position(array['birth_certificate','report_card','passport_photo','other'], d.kind), d.created_at`,
      [applicationId],
    )
  ).rows;
}

export const documentRoutes = new Hono<Env>();

documentRoutes.post('/public/admissions/:slug/documents', async (c) => {
  if (!uploadsByIp(clientIp(c))) throw new HttpError(429, 'Too many photos from this network. Please try again in an hour. You can also send the form without them.');
  const input = await body(
    c,
    z.object({
      draft: zDraft,
      kind: z.enum(DOC_KINDS),
      image: zImage,
      consent: z.literal(true, { errorMap: () => ({ message: 'Please agree first, then add the photo' }) }),
    }),
  );
  if (!uploadsByDraft(sha256(input.draft))) throw new HttpError(429, 'Too many photos. You can send the form now and bring the rest to the school.');
  const image = checkImage(input.image);
  const slug = c.req.param('slug');
  const saved = await inSchool(slug, async (tx, s) => {
    await needFaster(tx);
    const st = await settingsOf(tx);
    if (!st || isClosed(st, localDate())) throw new HttpError(403, `${s.name} is not taking applications online right now.`);
    if (!uploadsBySchool(s.id)) throw new HttpError(429, 'The school has received many photos today. Please send the form without them and bring them to the school.');
    await clearOldDrafts(tx);
    const hash = sha256(input.draft);
    // A new photo of the same paper replaces the old one.
    if (input.kind !== 'other') await tx.query(`delete from admission_documents where draft_hash = $1 and kind = $2 and application_id is null`, [hash, input.kind]);
    const n = (await tx.query<{ n: number }>(`select count(*)::int as n from admission_documents where draft_hash = $1 and application_id is null`, [hash])).rows[0].n;
    if (n >= MAX_FILES) throw new HttpError(422, `You can add up to ${MAX_FILES} photos`);
    const id = (
      await tx.query<{ id: string }>(`insert into admission_documents (institution_id, draft_hash, kind, image, bytes) values ($1,$2,$3,$4,$5) returning id`, [s.id, hash, input.kind, input.image, image.bytes])
    ).rows[0].id;
    return { id, schoolId: s.id as string };
  });
  // Reading happens after the photo is safely stored and outside the database transaction.
  let reading: DocumentReading | null = null;
  if ((input.kind === 'birth_certificate' || input.kind === 'report_card') && readsDocuments() && readsByDraft(sha256(input.draft)) && readsByIp(clientIp(c)) && readsBySchool(saved.schoolId))
    reading = await readDocument({ mediaType: image.mediaType, base64: image.base64 }, input.kind);
  return c.json({ id: saved.id, kind: input.kind, reading }, 201);
});

documentRoutes.post('/public/admissions/:slug/documents/:id/remove', async (c) => {
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ draft: zDraft }));
  await inSchool(c.req.param('slug'), async (tx) => {
    await needFaster(tx);
    await tx.query(`delete from admission_documents where id = $1 and draft_hash = $2 and application_id is null`, [id, sha256(input.draft)]);
  });
  return c.json({ ok: true });
});

documentRoutes.get('/admissions/documents/:id/image', async (c) => {
  const auth = requirePerm(c, 'admissions.manage');
  const id = zUuid.parse(c.req.param('id'));
  const row = await tenant(auth, async (tx) => {
    await needFaster(tx);
    return (await tx.query<{ image: string }>(`select image from admission_documents where id = $1 and application_id is not null`, [id])).rows[0];
  });
  const m = row && IMAGE_RE.exec(row.image);
  if (!m) throw new HttpError(404, 'Photo not found');
  return c.body(Buffer.from(m[2], 'base64'), 200, { 'Content-Type': m[1], 'Cache-Control': 'private, no-store' });
});

/** The office photographs papers the parent brought. */
documentRoutes.post('/admissions/applications/:id/documents', async (c) => {
  const auth = requirePerm(c, 'admissions.manage');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ kind: z.enum(DOC_KINDS), image: zImage }));
  const image = checkImage(input.image);
  const out = await tenant(auth, async (tx) => {
    await needFaster(tx);
    await loadApp(tx, id, { lock: true });
    const n = (await tx.query<{ n: number }>(`select count(*)::int as n from admission_documents where application_id = $1`, [id])).rows[0].n;
    if (n >= MAX_FILES) throw new HttpError(422, `There are already ${MAX_FILES} photos. Remove one first.`);
    const docId = (
      await tx.query<{ id: string }>(`insert into admission_documents (institution_id, application_id, kind, image, bytes, uploaded_by) values ($1,$2,$3,$4,$5,$6) returning id`, [
        auth.institutionId, id, input.kind, input.image, image.bytes, auth.user.id,
      ])
    ).rows[0].id;
    await audit(tx, auth, 'admission.document_added', 'admission_application', id, { kind: input.kind });
    return { id: docId };
  });
  return c.json(out, 201);
});

documentRoutes.delete('/admissions/documents/:id', async (c) => {
  const auth = requirePerm(c, 'admissions.manage');
  const id = zUuid.parse(c.req.param('id'));
  await tenant(auth, async (tx) => {
    await needFaster(tx);
    const d = (await tx.query<{ application_id: string; kind: string }>(`delete from admission_documents where id = $1 and application_id is not null returning application_id, kind`, [id])).rows[0];
    if (!d) throw new HttpError(404, 'Photo not found');
    await audit(tx, auth, 'admission.document_removed', 'admission_application', d.application_id, { kind: d.kind });
  });
  return c.json({ ok: true });
});
