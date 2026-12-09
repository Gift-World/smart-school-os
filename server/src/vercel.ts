import type { IncomingMessage, ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import { getRequestListener } from '@hono/node-server';

/**
 * Vercel serverless entry for the Owlbrain API (built by scripts/build-vercel.mjs).
 * The web app is served as static files; every /api/* request lands here.
 */
process.env.COOKIE_SECURE ??= 'true'; // HTTPS only on Vercel
process.env.DATABASE_POOL_MAX ??= '5'; // per instance; Supabase's transaction pooler shares its server connections
process.env.EDUOS_MIGRATIONS_DIR ??= fileURLToPath(new URL('./migrations/', import.meta.url));

// Serverless opens many short-lived instances; Supabase's session pooler (port 5432) allows only
// a handful of clients on small plans. Use its transaction pooler (port 6543), built for this.
if (process.env.DATABASE_URL && process.env.DATABASE_POOL_MODE !== 'session') {
  try {
    const u = new URL(process.env.DATABASE_URL);
    if (u.hostname.endsWith('.pooler.supabase.com') && u.port === '5432') {
      u.port = '6543';
      process.env.DATABASE_URL = u.toString();
    }
  } catch {
    /* leave it as configured */
  }
}

type Listener = (req: IncomingMessage, res: ServerResponse) => void;
let ready: Promise<Listener> | null = null;

function boot(): Promise<Listener> {
  return (async () => {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
    const { initDb } = await import('./core/db/client.js');
    const { createApp } = await import('./app.js');
    await initDb();
    return getRequestListener(createApp().fetch);
  })();
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  // Vercel rewrites /api/<path> to this function as /api?__eduos_path=/api/<path>&<query>.
  const u = new URL(req.url ?? '/', 'http://local');
  const original = u.searchParams.get('__eduos_path');
  if (original) {
    u.searchParams.delete('__eduos_path');
    req.url = original + (u.searchParams.size ? `?${u.searchParams}` : '');
  }
  try {
    ready ??= boot();
    (await ready)(req, res);
  } catch (e) {
    ready = null; // retry on the next request
    const msg = (e as Error).message;
    console.error('[vercel] API failed to start:', msg);
    res.statusCode = 503;
    res.setHeader('content-type', 'application/json');
    res.end(
      JSON.stringify({
        error: msg.includes('DATABASE_URL')
          ? 'Owlbrain is not connected to its database yet. Add DATABASE_URL in Vercel → Settings → Environment Variables, then redeploy.'
          : 'Owlbrain could not reach its database. Please try again shortly.',
      }),
    );
  }
}
