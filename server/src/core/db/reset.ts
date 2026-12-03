import { rmSync } from 'node:fs';
import path from 'node:path';
import { initDb, closeDb } from './client.js';
import { seedDemo } from './seed.js';

// Resets the LOCAL development database only. It never touches DATABASE_URL.
if (process.env.DATABASE_URL) {
  console.error('[db] db:reset only resets the local PGlite database. Unset DATABASE_URL to use it.');
  process.exit(1);
}
const dir = process.env.DATA_DIR || path.resolve(process.cwd(), '.data/eduos');
rmSync(dir, { recursive: true, force: true });
await initDb({ dataDir: dir });
await seedDemo();
await closeDb();
console.log('[db] reset and seeded', dir);
