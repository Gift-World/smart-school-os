import { serve } from '@hono/node-server';
import { initDb, withSystem, SCHEMA } from './core/db/client.js';
import { createApp } from './app.js';
import { seedDemo } from './core/db/seed.js';

const port = Number(process.env.API_PORT || 8787);
const kind = await initDb({ dataDir: process.env.DATA_DIR || undefined });
console.log(kind === 'postgres' ? `[db] connected to Postgres (schema ${SCHEMA})` : '[db] using local PGlite database (.data/eduos)');

// Demo data is loaded automatically only into the local development database.
// A managed database (Supabase) is seeded only when SEED_DEMO=true is set explicitly.
const shouldSeed = kind === 'pglite' ? process.env.SEED_DEMO !== 'false' : process.env.SEED_DEMO === 'true';
if (shouldSeed) {
  const empty = await withSystem(async (tx) => (await tx.query<{ n: number }>('select count(*)::int as n from institutions')).rows[0].n === 0);
  if (empty) {
    console.log('[seed] empty database: loading demo institutions…');
    await seedDemo();
    console.log('[seed] done. Demo logins are listed in README.md');
  }
}

serve({ fetch: createApp().fetch, port }, () => console.log(`[api] Owlbrain API on http://localhost:${port}`));
