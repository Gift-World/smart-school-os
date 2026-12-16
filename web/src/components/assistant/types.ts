export interface Proposal {
  id: string;
  kind: 'announcement' | 'fee_reminders' | 'cover' | 'leave_decision' | 'insight_ack' | 'sms' | 'calendar_event' | 'setup';
  title: string;
  summary: string;
  details: { label: string; value: string }[];
  preview?: string;
  editable?: { field: string; label: string; multiline?: boolean; max?: number }[];
  request: { method: 'POST' | 'PUT' | 'PATCH'; path: string; body: Record<string, unknown> };
  confirmLabel: string;
  successText: string;
  tone?: 'brand' | 'danger';
}

export type ProposalState = { status: 'pending' | 'working' | 'done' | 'cancelled' | 'error'; message?: string; body?: Record<string, unknown> };

export type ChatTone = 'good' | 'warn' | 'bad' | 'neutral';
export type ChatBlock =
  | { type: 'stats'; title?: string; items: { label: string; value: string; hint?: string; tone?: ChatTone }[] }
  | { type: 'table'; title?: string; columns: string[]; rows: (string | number)[][]; more?: number }
  | { type: 'list'; title?: string; items: { primary: string; secondary?: string; tone?: ChatTone }[] };

export interface ChatReply {
  engine: 'builtin' | 'claude';
  model: string | null;
  notice?: string;
  text: string;
  sources: { label: string }[];
  /** Shown as an "Open" chip; the panel only changes page by itself when `auto` is set. */
  navigate?: { path: string; label: string; auto?: boolean };
  blocks?: ChatBlock[];
  proposals: Proposal[];
  suggestions: string[];
  refused?: boolean;
}

export interface ChatMsg {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  at: number;
  reply?: Omit<ChatReply, 'text'>;
  proposalState?: Record<string, ProposalState>;
  error?: boolean;
}

export interface AssistantStatus {
  engine: 'builtin' | 'claude';
  externalProvider: boolean;
  keyConfigured: boolean;
  model: string | null;
  canManage: boolean;
}
