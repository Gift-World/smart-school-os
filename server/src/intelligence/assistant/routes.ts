import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { z } from 'zod';
import { audit, requirePerm, SESSION_COOKIE, tenant, can, type Env, type TenantAuth } from '../../core/identity/context.js';
import { body, HttpError } from '../../core/lib/http.js';
import { localDate } from '../../core/lib/time.js';
import { ToolRunner } from './tools.js';
import { builtinEngine } from './builtin.js';
import { claudeConfigured, claudeEngine, AI_MODEL } from './claude.js';
import { buildBrief } from './brief.js';
import { pathPattern } from './pages.js';
import type { AssistantContext, EngineName, Reply } from './types.js';

export const assistantRoutes = new Hono<Env>();

// ───── Rate limit (per user, in memory; move to a shared store for multi-instance deploys)
const WINDOW_MS = 5 * 60_000;
const MAX_PER_WINDOW = Number(process.env.AI_RATE_LIMIT || 40);
const hits = new Map<string, number[]>();
function rateLimit(userId: string) {
  const now = Date.now();
  const recent = (hits.get(userId) ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= MAX_PER_WINDOW) throw new HttpError(429, 'You are asking very quickly. Please wait a minute and try again.');
  recent.push(now);
  hits.set(userId, recent);
}

/** Per-school setting; default OFF. A database without migration 0013 reads as OFF. */
export async function externalProviderEnabled(auth: TenantAuth): Promise<boolean> {
  try {
    return await tenant(auth, async (tx) => (await tx.query<{ on: boolean }>(`select external_provider as on from assistant_settings where institution_id = $1`, [auth.institutionId])).rows[0]?.on ?? false);
  } catch {
    return false;
  }
}

async function context(c: Parameters<typeof requirePerm>[0], auth: TenantAuth, page?: { path: string; title?: string }, history: AssistantContext['history'] = []): Promise<AssistantContext> {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) throw new HttpError(401, 'Please sign in');
  const institutionType = await tenant(auth, async (tx) => (await tx.query<{ type: string }>(`select institution_type as type from institutions where id = $1`, [auth.institutionId])).rows[0]?.type ?? null);
  return { auth, tools: new ToolRunner(auth, token), page, history, today: localDate(), institutionType };
}

const chatSchema = z.object({
  message: z.string().trim().min(1, 'Type a question').max(1000),
  page: z.object({ path: z.string().max(200).regex(/^\/[\w\-/]*$/), title: z.string().max(120).optional() }).optional(),
  history: z.array(z.object({ role: z.enum(['user', 'assistant']), text: z.string().max(4000) })).max(20).default([]),
});

assistantRoutes.post('/assistant/chat', async (c) => {
  const auth = requirePerm(c, 'ai.use');
  rateLimit(auth.user.id);
  const input = await body(c, chatSchema);
  const ctx = await context(c, auth, input.page, input.history);
  const useClaude = claudeConfigured() && (await externalProviderEnabled(auth));
  let engine: EngineName = useClaude ? 'claude' : 'builtin';
  let reply: Reply;
  let notice: string | undefined;
  try {
    reply = await (useClaude ? claudeEngine : builtinEngine).reply(ctx, input.message);
  } catch (e) {
    if (!useClaude) throw e;
    console.error('[assistant] Claude engine failed, using built-in', (e as Error).message);
    engine = 'builtin';
    notice = 'Claude is unavailable right now, so the built-in assistant answered.';
    reply = await builtinEngine.reply(ctx, input.message);
  }
  // Audit: who, which engine and which data tools; never the message text.
  await tenant(auth, (tx) =>
    audit(tx, auth, 'ai.chat', 'assistant', null, {
      engine,
      tools: ctx.tools.used,
      intent: reply.intent ?? null,
      proposals: reply.proposals.map((p) => p.kind),
      refused: !!reply.refused,
      page: input.page ? pathPattern(input.page.path) : null,
    }),
  );
  return c.json({ engine, model: engine === 'claude' ? AI_MODEL() : null, notice, ...reply });
});

assistantRoutes.get('/assistant/status', async (c) => {
  const auth = requirePerm(c, 'ai.use');
  const enabled = await externalProviderEnabled(auth);
  const keyConfigured = claudeConfigured();
  return c.json({
    engine: keyConfigured && enabled ? 'claude' : 'builtin',
    externalProvider: enabled,
    keyConfigured,
    model: keyConfigured ? AI_MODEL() : null,
    canManage: can(auth, 'institution.manage'),
  });
});

assistantRoutes.put('/assistant/settings', async (c) => {
  const auth = requirePerm(c, 'institution.manage');
  const input = await body(c, z.object({ externalProvider: z.boolean() }));
  try {
    await tenant(auth, async (tx) => {
      await tx.query(
        `insert into assistant_settings (institution_id, external_provider, updated_by) values ($1,$2,$3)
         on conflict (institution_id) do update set external_provider = excluded.external_provider, updated_by = excluded.updated_by, updated_at = now()`,
        [auth.institutionId, input.externalProvider, auth.user.id],
      );
      await audit(tx, auth, input.externalProvider ? 'ai.provider_enabled' : 'ai.provider_disabled', 'assistant_settings', auth.institutionId, { provider: 'anthropic' });
    });
  } catch (e) {
    if ((e as any)?.code === '42P01') throw new HttpError(503, 'The assistant settings table is missing. Run the database migrations first.');
    throw e;
  }
  return c.json({ externalProvider: input.externalProvider, engine: claudeConfigured() && input.externalProvider ? 'claude' : 'builtin' });
});

assistantRoutes.get('/assistant/brief', async (c) => {
  const auth = requirePerm(c, 'ai.use');
  if (!can(auth, 'insights.view', 'leave.manage', 'timetable.manage')) return c.json({ items: [], total: 0, sources: [] });
  const ctx = await context(c, auth);
  const brief = await buildBrief(ctx);
  await tenant(auth, (tx) => audit(tx, auth, 'ai.brief', 'assistant', null, { engine: 'builtin', tools: ctx.tools.used, items: brief.items.length }));
  return c.json({ ...brief, generatedAt: new Date().toISOString() });
});
