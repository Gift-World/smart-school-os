// Builds Owlbrain for Vercel using the Build Output API (https://vercel.com/docs/build-output-api):
//   .vercel/output/static/                 the web app (Vite build)
//   .vercel/output/functions/api.func/     the API as one Node serverless function
//   .vercel/output/config.json             routes: /api/* → function, everything else → SPA
import { execSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';

const OUT = '.vercel/output';
const FUNC = `${OUT}/functions/api.func`;

rmSync(OUT, { recursive: true, force: true });
mkdirSync(FUNC, { recursive: true });

console.log('[vercel] building the web app…');
execSync('npx vite build --config web/vite.config.ts', { stdio: 'inherit' });
cpSync('dist/web', `${OUT}/static`, { recursive: true });

console.log('[vercel] bundling the API function…');
await build({
  entryPoints: ['server/src/vercel.ts'],
  outfile: `${FUNC}/index.mjs`,
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  // Local-only database engine and pg's optional native addon are never used on Vercel.
  external: ['@electric-sql/pglite', '@electric-sql/pglite-socket', 'pg-native'],
  // CommonJS dependencies (pg) need require() inside an ES module.
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'warning',
});
cpSync('server/migrations', `${FUNC}/migrations`, { recursive: true });

writeFileSync(
  `${FUNC}/.vc-config.json`,
  JSON.stringify({ runtime: 'nodejs22.x', handler: 'index.mjs', launcherType: 'Nodejs', shouldAddHelpers: false, maxDuration: 60 }, null, 2),
);

writeFileSync(
  `${OUT}/config.json`,
  JSON.stringify(
    {
      version: 3,
      routes: [
        // Other websites may not put the app inside their own page. The news box under /api sets its own rule.
        { src: '^/(?!api/).*$', headers: { 'X-Frame-Options': 'SAMEORIGIN', 'Content-Security-Policy': "frame-ancestors 'self'", 'X-Content-Type-Options': 'nosniff' }, continue: true },
        { src: '^/api/(.*)$', dest: '/api?__eduos_path=/api/$1' },
        { handle: 'filesystem' },
        { src: '^/assets/(.*)$', status: 404 },
        { src: '^/(.*)$', dest: '/index.html' },
      ],
    },
    null,
    2,
  ),
);
console.log('[vercel] done: .vercel/output');
