import { can } from '../../core/identity/context.js';
import type { AssistantContext, Engine, Proposal, Reply } from './types.js';
import { MODEL_TOOLS, TOOLS } from './tools.js';
import { canOpen, PAGES } from './pages.js';
import { announcementProposal, calendarEventProposal, coverProposal, feeRemindersProposal, insightAckProposal, leaveProposal, smsProposal, type Built } from './actions.js';
import { roleSuggestions } from './builtin.js';

/**
 * Claude engine (Anthropic Messages API with tool use), called with fetch so EduOS needs
 * no extra dependency. Used only when ANTHROPIC_API_KEY is set AND the school turned on the
 * external provider. Claude sees only what its tools return, and every tool runs as the
 * signed-in user, so it cannot read anything the user could not open themselves. Changes
 * come back as proposals; nothing is written without the user's confirmation.
 */
export const AI_MODEL = () => process.env.AI_MODEL || 'claude-opus-5-5';
export const claudeConfigured = () => !!process.env.ANTHROPIC_API_KEY;

const MAX_TURNS = 6;
const MAX_RESULT_CHARS = 14000;

type Block = { type: string; [k: string]: any };
type Msg = { role: 'user' | 'assistant'; content: string | Block[] };

const SYSTEM = `You are the EduOS assistant inside a school operating system used in Kenya (CBE curriculum, M-Pesa fees, SMS to guardians).
You help the signed-in staff member, parent or learner understand their school's records and get work done.

Rules:
- Answer only from tool results. Never invent numbers, names or dates. If a tool returns an error or "not permitted", say politely that their role cannot see that information; do not guess it.
- Tools run with the user's own permissions. Only tools the user may use are offered.
- To change anything (announcement, calendar event, SMS, fee reminders, lesson cover, leave decision, acknowledging an insight) call the matching propose_* tool. That only shows the user a confirmation card; it never executes. Tell the user to check and confirm it.
- Use open_page to open a relevant page when it helps; the user stays in this chat.
- Forecasts or judgements are estimates: say so. Learners' welfare comes first; never label a child.
- Be brief and practical: short paragraphs, "- " bullets, **bold** for key figures. Use the school's money format (KES). Internal links as [label](/app/...).`;

function toolDefs(ctx: AssistantContext) {
  const defs: { name: string; description: string; input_schema: object }[] = [];
  for (const name of MODEL_TOOLS) {
    if (!ctx.tools.allowed(name)) continue;
    const t = TOOLS[name] as { description: string; params?: Record<string, object>; required?: string[] };
    defs.push({ name, description: t.description, input_schema: { type: 'object', properties: t.params ?? {}, required: t.required ?? [] } });
  }
  defs.push({
    name: 'open_page',
    description: `Open an EduOS page for the user. Allowed: ${PAGES.filter((p) => !p.perms || can(ctx.auth, ...p.perms)).map((p) => `${p.path} (${p.label})`).join(', ')}, and detail pages such as /app/students/{id}, /app/report-cards/{studentId}, /app/attendance/register/{classId}, /app/finance/learners/{studentId}.`,
    input_schema: { type: 'object', properties: { path: { type: 'string' }, label: { type: 'string' } }, required: ['path'] },
  });
  const a = ctx.auth;
  if (can(a, 'announcements.publish'))
    defs.push({ name: 'propose_announcement', description: 'Prepare an announcement for the user to confirm (not published until they confirm).', input_schema: { type: 'object', properties: { title: { type: 'string' }, body: { type: 'string' }, audience: { type: 'array', items: { type: 'string', enum: ['all', 'staff', 'parents', 'students'] } } }, required: ['title', 'body', 'audience'] } });
  if (can(a, 'finance.manage', 'finance.collect') && can(a, 'messages.send'))
    defs.push({ name: 'propose_fee_reminders', description: 'Prepare fee reminder SMS to guardians (optionally one class) for confirmation.', input_schema: { type: 'object', properties: { classId: { type: 'string' }, className: { type: 'string' }, minBalance: { type: 'number' } } } });
  if (can(a, 'messages.send'))
    defs.push({ name: 'propose_sms', description: 'Prepare an SMS for confirmation. audienceType parents_all | parents_classes (with classIds) | staff_all.', input_schema: { type: 'object', properties: { audienceType: { type: 'string', enum: ['parents_all', 'parents_classes', 'staff_all'] }, classIds: { type: 'array', items: { type: 'string' } }, audienceLabel: { type: 'string' }, body: { type: 'string' } }, required: ['audienceType', 'body'] } });
  if (can(a, 'timetable.manage'))
    defs.push({ name: 'propose_cover', description: 'Prepare a lesson cover assignment (slotId and teacherId from cover_day suggestions).', input_schema: { type: 'object', properties: { slotId: { type: 'string' }, date: { type: 'string' }, teacherId: { type: 'string' } }, required: ['slotId', 'teacherId'] } });
  if (can(a, 'leave.manage'))
    defs.push({ name: 'propose_leave_decision', description: 'Prepare approving or declining a pending leave request (id from leave_requests).', input_schema: { type: 'object', properties: { leaveId: { type: 'string' }, decision: { type: 'string', enum: ['approve', 'decline'] }, note: { type: 'string' } }, required: ['leaveId', 'decision'] } });
  if (can(a, 'calendar.manage'))
    defs.push({ name: 'propose_calendar_event', description: 'Prepare an all-day school calendar event for confirmation.', input_schema: { type: 'object', properties: { title: { type: 'string' }, startsOn: { type: 'string', description: 'YYYY-MM-DD' }, kind: { type: 'string', enum: ['term', 'holiday', 'exam', 'meeting', 'sports', 'parents_day', 'trip', 'other'] }, audience: { type: 'string', enum: ['everyone', 'staff', 'parents', 'learners'] }, description: { type: 'string' }, location: { type: 'string' } }, required: ['title', 'startsOn'] } });
  if (can(a, 'insights.manage'))
    defs.push({ name: 'propose_insight_ack', description: 'Prepare acknowledging an insight (key and title from principal_dashboard insights).', input_schema: { type: 'object', properties: { key: { type: 'string' }, title: { type: 'string' } }, required: ['key', 'title'] } });
  return defs;
}

async function runTool(ctx: AssistantContext, name: string, input: any, state: { proposals: Proposal[]; navigate?: Reply['navigate'] }): Promise<{ content: string; isError?: boolean }> {
  const s = (v: unknown) => (typeof v === 'string' ? v : '');
  const prop = (b: Built) => {
    if ('error' in b) return { content: b.error, isError: true };
    state.proposals.push(b);
    return { content: `Confirmation card shown to the user: "${b.title}". It has NOT been executed; the user must press "${b.confirmLabel}".` };
  };
  switch (name) {
    case 'open_page': {
      const path = s(input.path);
      if (!canOpen(ctx.auth, path)) return { content: 'Not allowed: that page is not part of the user role.', isError: true };
      state.navigate = { path, label: s(input.label) || 'page' };
      return { content: `Opened ${path}.` };
    }
    case 'propose_announcement':
      return prop(announcementProposal(ctx, { title: s(input.title), body: s(input.body), audience: Array.isArray(input.audience) ? input.audience.map(String) : ['all'] }));
    case 'propose_fee_reminders':
      return prop(await feeRemindersProposal(ctx, { classId: s(input.classId) || undefined, className: s(input.className) || undefined, minBalance: typeof input.minBalance === 'number' ? input.minBalance : undefined }));
    case 'propose_sms': {
      const type = s(input.audienceType);
      const audience = type === 'parents_classes' && Array.isArray(input.classIds) ? { type: 'parents_classes' as const, classIds: input.classIds.map(String) } : type === 'staff_all' ? { type: 'staff_all' as const } : { type: 'parents_all' as const };
      return prop(await smsProposal(ctx, { audience, audienceLabel: s(input.audienceLabel) || type.replace('_', ' '), body: s(input.body) }));
    }
    case 'propose_cover':
      return prop(await coverProposal(ctx, { slotId: s(input.slotId), date: s(input.date) || undefined, teacherId: s(input.teacherId) }));
    case 'propose_leave_decision':
      return prop(await leaveProposal(ctx, { leaveId: s(input.leaveId), decision: input.decision === 'decline' ? 'decline' : 'approve', note: s(input.note) || undefined }));
    case 'propose_calendar_event':
      return prop(calendarEventProposal(ctx, { title: s(input.title), startsOn: s(input.startsOn), kind: s(input.kind) || undefined, audience: s(input.audience) || undefined, description: s(input.description) || undefined, location: s(input.location) || undefined }));
    case 'propose_insight_ack':
      return prop(insightAckProposal(ctx, { key: s(input.key), title: s(input.title) }));
  }
  if (!(MODEL_TOOLS as string[]).includes(name)) return { content: 'Unknown tool', isError: true };
  const r = await ctx.tools.call(name as (typeof MODEL_TOOLS)[number], input ?? {});
  if (!r.ok) return { content: r.status === 403 ? 'Not permitted for this user role.' : r.error, isError: true };
  const json = JSON.stringify(r.data);
  return { content: json.length > MAX_RESULT_CHARS ? json.slice(0, MAX_RESULT_CHARS) + '…(truncated)' : json };
}

async function callClaude(body: object): Promise<any> {
  const base = (process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/$/, '');
  const res = await fetch(`${base}/v1/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': process.env.ANTHROPIC_API_KEY!,
      'anthropic-version': '2023-06-01',
      'anthropic-beta': 'server-side-fallback-2026-07-01',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(90_000),
  });
  const data: any = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`Claude API ${res.status}: ${data?.error?.type ?? 'error'}`);
  return data;
}

export const claudeEngine: Engine = {
  name: 'claude',
  async reply(ctx, message) {
    const state: { proposals: Proposal[]; navigate?: Reply['navigate'] } = { proposals: [] };
    const tools = toolDefs(ctx);
    const context = `Today is ${ctx.today}. User: ${ctx.auth.user.fullName}, role ${ctx.auth.activeRole?.name ?? 'member'}. Institution type: ${ctx.institutionType ?? 'school'}. Current page: ${ctx.page?.path ?? '/app'}${ctx.page?.title ? ` ("${ctx.page.title}")` : ''}.`;
    const messages: Msg[] = [];
    for (const t of ctx.history.slice(-8)) if (t.text.trim()) messages.push({ role: t.role, content: t.text.slice(0, 4000) });
    while (messages.length && messages[0].role !== 'user') messages.shift();
    messages.push({ role: 'user', content: `${context}\n\n${message}` });
    let text = '';
    for (let turn = 0; turn < MAX_TURNS; turn++) {
      const res = await callClaude({
        model: AI_MODEL(),
        max_tokens: 16000,
        system: SYSTEM,
        tools,
        output_config: { effort: process.env.AI_EFFORT || 'medium' },
        fallbacks: 'default',
        messages,
      });
      if (res.stop_reason === 'refusal') {
        text = "I can't help with that request.";
        break;
      }
      const content: Block[] = res.content ?? [];
      text = content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim() || text;
      if (res.stop_reason !== 'tool_use') break;
      // Keep the assistant turn unchanged (thinking/fallback blocks included), then answer every tool call in one message.
      messages.push({ role: 'assistant', content });
      const results: Block[] = [];
      for (const b of content.filter((x) => x.type === 'tool_use')) {
        const r = await runTool(ctx, b.name, b.input, state);
        results.push({ type: 'tool_result', tool_use_id: b.id, content: r.content, ...(r.isError ? { is_error: true } : {}) });
      }
      messages.push({ role: 'user', content: results });
    }
    return {
      intent: 'claude',
      text: text || 'Done.',
      sources: ctx.tools.sources,
      proposals: state.proposals,
      navigate: state.navigate,
      suggestions: roleSuggestions(ctx).slice(0, 3),
    };
  },
};
