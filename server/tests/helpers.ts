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
    // Keep a small cookie jar: the session and the trusted-device cookie.
    for (const line of res.headers.getSetCookie?.() ?? []) {
      const [pair] = line.split(';');
      const [name, ...rest] = pair.split('=');
      const value = rest.join('=');
      const jar = new Map(this.cookie ? this.cookie.split('; ').map((kv) => [kv.split('=')[0], kv.slice(kv.indexOf('=') + 1)] as [string, string]) : []);
      if (!value || /max-age=0/i.test(line)) jar.delete(name);
      else jar.set(name, value);
      this.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    }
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
  del = (p: string) => this.req('DELETE', p);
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

/** Email verification for sign-up (tests run with email simulated, so the code comes back on screen). */
export async function signupVerification(c: Client, email: string) {
  const r = await c.post('/api/auth/signup/send-code', { email });
  if (r.status !== 200 || !r.body.devCode) throw new Error(`send-code failed: ${r.status} ${JSON.stringify(r.body)}`);
  return { codeId: r.body.codeId, code: r.body.devCode };
}

/** Accept an invitation the way a new person does: emailed code, then a password. */
export async function acceptInvite(c: Client, token: string, extra: Record<string, unknown>) {
  const sent = await c.post(`/api/auth/invitations/${token}/send-code`, {});
  if (sent.status !== 200) return sent;
  return c.post(`/api/auth/invitations/${token}/accept`, { ...extra, verification: { codeId: sent.body.codeId, code: sent.body.devCode } });
}
