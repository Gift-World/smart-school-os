export interface Proposal {
  id: string;
  kind: 'announcement' | 'fee_reminders' | 'cover' | 'leave_decision' | 'insight_ack' | 'sms' | 'calendar_event';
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

export interface ChatReply {
  engine: 'builtin' | 'claude';
  model: string | null;
  notice?: string;
  text: string;
  sources: { label: string }[];
  navigate?: { path: string; label: string };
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
