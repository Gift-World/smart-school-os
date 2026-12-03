import { initDb, withSystem } from '../src/core/db/client.js';
import { seedDemo, DEMO_PASSWORD } from '../src/core/db/seed.js';
import { createApp } from '../src/app.js';

process.env.NODE_ENV = 'test';

export async function setup() {
  await initDb({ memory: true });
  await seedDemo();
  return createApp();
}

export type App = ReturnType<typeof createApp>;

export class Client {
  cookie = '';
  constructor(private app: App) {}
  async req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await this.app.request(path, {
      method,
      headers: { 'content-type': 'application/json', ...(this.cookie ? { cookie: this.cookie } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set?.startsWith('sso_session=')) this.cookie = set.split(';')[0];
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
    return { status: res.status, body: json };
  }
  get = (p: string) => this.req('GET', p);
  post = (p: string, b?: unknown) => this.req('POST', p, b ?? {});
  put = (p: string, b?: unknown) => this.req('PUT', p, b ?? {});
  patch = (p: string, b?: unknown) => this.req('PATCH', p, b ?? {});
  async login(email: string, password = DEMO_PASSWORD) {
    const r = await this.post('/api/auth/login', { email, password });
    if (r.status !== 200) throw new Error(`login failed for ${email}: ${r.status} ${JSON.stringify(r.body)}`);
    return this;
  }
}

export async function idOf(sql: string, params: unknown[] = []) {
  return withSystem(async (tx) => (await tx.query<{ id: string }>(sql, params)).rows[0]?.id);
}
