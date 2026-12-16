// Runs a second, fully local copy of Owlbrain (local PGlite database with the demo schools)
// beside your normal `npm run dev`, without touching the database in .env.
//   npm run dev:local   →  http://localhost:5181
import { spawn } from 'node:child_process';

const env = {
  ...process.env,
  DATABASE_URL: '', // defined-but-empty beats .env, so the local PGlite database is used
  DATA_DIR: process.env.DATA_DIR || '.data/local',
  API_PORT: '8788',
  WEB_PORT: '5181',
  APP_URL: 'http://localhost:5181',
  SESSION_COOKIE: 'sso_session_local', // keeps you signed in to your own copy on port 5180
  DEMO_LOGIN: 'true',
  SEED_DEMO: 'true', // load the demo schools into this local copy on first start
};
const child = spawn('npm', ['run', 'dev'], { env, stdio: 'inherit', shell: true });
child.on('exit', (code) => process.exit(code ?? 0));
