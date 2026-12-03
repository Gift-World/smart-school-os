import type { TenantAuth } from '../../core/identity/context.js';
import type { ToolRunner } from './tools.js';

/** Where an answer's data came from, shown as "From: Attendance · today". */
export interface Source {
  label: string;
}

/**
 * A change the assistant proposes. Nothing is written until the user presses Confirm;
 * the client then calls the normal EduOS API (`request`) with the user's own session,
 * so every permission check, validation rule and audit entry of that endpoint applies.
 */
export interface Proposal {
  id: string;
  kind: 'announcement' | 'fee_reminders' | 'cover' | 'leave_decision' | 'insight_ack' | 'sms' | 'calendar_event';
  title: string;
  summary: string;
  details: { label: string; value: string }[];
  /** Exact text that will be published or sent, when there is one. */
  preview?: string;
  /** Fields of `request.body` the user may edit before confirming. */
  editable?: { field: string; label: string; multiline?: boolean; max?: number }[];
  request: { method: 'POST' | 'PUT' | 'PATCH'; path: string; body: Record<string, unknown> };
  confirmLabel: string;
  successText: string;
  tone?: 'brand' | 'danger';
}

export interface Reply {
  text: string;
  sources: Source[];
  navigate?: { path: string; label: string };
  proposals: Proposal[];
  suggestions: string[];
  /** True when the request was declined because the user's role cannot see the data. */
  refused?: boolean;
  /** Machine-readable intent (built-in engine) for audit and tests. */
  intent?: string;
}

export interface PageRef {
  path: string;
  title?: string;
}

export interface Turn {
  role: 'user' | 'assistant';
  text: string;
}

export interface AssistantContext {
  auth: TenantAuth;
  tools: ToolRunner;
  page?: PageRef;
  history: Turn[];
  today: string;
  institutionType: string | null;
}

export type EngineName = 'builtin' | 'claude';

export interface Engine {
  name: EngineName;
  reply(ctx: AssistantContext, message: string): Promise<Reply>;
}
