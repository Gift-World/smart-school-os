import { Hono } from 'hono';
import { z } from 'zod';
import { withSystem } from '../db/client.js';
import { body, HttpError } from '../lib/http.js';
import { languageColumnReady } from '../messaging/lang.js';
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
