import { Hono } from 'hono';
import { z } from 'zod';
import { withSystem } from '../db/client.js';
import { body, HttpError } from '../lib/http.js';
import { languageColumnReady } from '../messaging/lang.js';
import { photoColumnReady, photoUrl } from './photo.js';
import { requireAuth, type Env } from './context.js';

/** The signed-in person's own preferences. Mounted at /api. */
export const profileRoutes = new Hono<Env>();

/** English or Kiswahili: the app's words and the SMS/emails this person receives. */
profileRoutes.put('/me/language', async (c) => {
  const auth = requireAuth(c);
  const input = await body(c, z.object({ language: z.enum(['en', 'sw'], { errorMap: () => ({ message: 'Choose English or Kiswahili' }) }) }));
  await withSystem(async (tx) => {
    if (!(await languageColumnReady(tx))) throw new HttpError(503, 'Saving a language needs database migration 0024. Your choice is kept on this device for now.');
    await tx.query('update users set language = $2 where id = $1', [auth.user.id, input.language]);
  });
  return c.json({ language: input.language });
});

// ───── Profile photo
const MAX_PHOTO_BYTES = 300_000;
const PHOTO_RE = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/;

/** Upload or replace the signed-in person's photo (a data URL the browser already resized). */
profileRoutes.put('/me/photo', async (c) => {
  const auth = requireAuth(c);
  const input = await body(c, z.object({ photo: z.string().max(450_000, 'That photo is too large. Try another one.') }));
  const m = PHOTO_RE.exec(input.photo);
  if (!m) throw new HttpError(422, 'Use a JPEG, PNG or WebP photo', { photo: ['Use a JPEG, PNG or WebP photo'] });
  if (Buffer.from(m[2], 'base64').length > MAX_PHOTO_BYTES) throw new HttpError(422, 'That photo is too large. Try another one.', { photo: ['Too large'] });
  const at = await withSystem(async (tx) => {
    if (!(await photoColumnReady(tx))) throw new HttpError(503, 'Profile photos need database update 0027.');
    return (await tx.query<{ at: string }>('update users set photo = $2, photo_updated_at = now() where id = $1 returning photo_updated_at as at', [auth.user.id, input.photo])).rows[0].at;
  });
  return c.json({ photoUrl: photoUrl(auth.user.id, at) });
});

profileRoutes.delete('/me/photo', async (c) => {
  const auth = requireAuth(c);
  await withSystem(async (tx) => {
    if (await photoColumnReady(tx)) await tx.query('update users set photo = null, photo_updated_at = null where id = $1', [auth.user.id]);
  });
  return c.json({ photoUrl: null });
});

/** A person's photo, for anyone signed in who shares a school or a connection with them, or whom they let find them. */
profileRoutes.get('/users/:id/photo', async (c) => {
  const auth = requireAuth(c);
  const id = c.req.param('id');
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(404, 'Not found');
  const row = await withSystem(async (tx) => {
    if (!(await photoColumnReady(tx))) return null;
    // Staff who chose to be found, seen by staff when both schools are in the Network; and people connected with each other.
    const staff = auth.roles.some((r) => r.dashboard !== 'parent' && r.dashboard !== 'student');
    const others = !!(await tx.query<{ t: string | null }>(`select to_regclass('staff_profiles')::text as t`)).rows[0]?.t;
    return (
      await tx.query<{ photo: string | null }>(
        `select u.photo from users u where u.id = $1 and u.photo is not null and (
           u.id = $2 or exists (select 1 from memberships a join memberships b on a.institution_id = b.institution_id
                                where a.user_id = u.id and b.user_id = $2 and a.status = 'active' and b.status = 'active')
           ${others ? `or exists (select 1 from staff_profiles p where p.user_id = u.id and p.visible_to_schools and $3::boolean and eduos_network_listed($4::uuid) and eduos_at_listed_school(u.id)) or eduos_people_connected(u.id, $2)` : ''})`,
        others ? [id, auth.user.id, staff, auth.institutionId] : [id, auth.user.id],
      )
    ).rows[0];
  });
  const m = row?.photo ? PHOTO_RE.exec(row.photo) : null;
  if (!m) throw new HttpError(404, 'No photo');
  return c.body(Buffer.from(m[2], 'base64'), 200, { 'Content-Type': `image/${m[1]}`, 'Cache-Control': 'private, max-age=31536000, immutable' });
});
