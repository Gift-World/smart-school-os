import { z } from 'zod';
import { AI_MODEL, claudeConfigured } from '../../intelligence/assistant/claude.js';

/**
 * Reads a deposit slip photo (bank counter slip, bank-app transfer screenshot or M-Pesa message)
 * into fields. The provider is swappable: `readSlip` uses whichever `SlipReader` is active.
 * Only Claude is implemented; with no ANTHROPIC_API_KEY there is no reader and the person types
 * the fields themselves. Whatever a reader returns is validated here before anyone sees it.
 */

export interface SlipImage {
  mediaType: 'image/jpeg' | 'image/png' | 'image/webp';
  base64: string;
}

export interface SlipReading {
  kind: 'bank_slip' | 'bank_app' | 'mpesa' | 'other';
  bankName: string | null;
  branch: string | null;
  date: string | null; // YYYY-MM-DD
  amount: number | null;
  currency: string | null;
  slipNumber: string | null;
  accountNumber: string | null;
  accountName: string | null;
  depositorName: string | null;
  reference: string | null;
  confidence: number; // 0..1
  looksEdited: boolean;
  unreadable: boolean;
  warnings: string[];
}

export interface SlipReader {
  name: string;
  read(image: SlipImage): Promise<unknown>;
}

const str = (max: number) =>
  z.preprocess((v) => (v == null ? null : typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim() || null : null), z.string().max(max).nullable().catch(null));

const readingSchema = z.object({
  kind: z.enum(['bank_slip', 'bank_app', 'mpesa', 'other']).catch('other'),
  bankName: str(80),
  branch: str(80),
  date: z.preprocess((v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.trim()) && !Number.isNaN(Date.parse(v.trim())) ? v.trim() : null), z.string().nullable()),
  amount: z.preprocess((v) => {
    const n = typeof v === 'string' ? Number(v.replace(/[^0-9.\-]/g, '')) : v;
    return typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
  }, z.number().nullable()),
  currency: z.preprocess((v) => (typeof v === 'string' && v.trim() ? v.trim().toUpperCase().slice(0, 8) : null), z.string().nullable()),
  slipNumber: z.preprocess((v) => (v == null ? null : String(v).trim().replace(/\s+/g, '') || null), z.string().max(40).nullable().catch(null)),
  accountNumber: str(40),
  accountName: str(120),
  depositorName: str(120),
  reference: str(200),
  confidence: z.preprocess((v) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0), z.number()),
  looksEdited: z.boolean().catch(false),
  unreadable: z.boolean().catch(false),
  warnings: z.array(z.string().max(200)).max(8).catch([]),
});

/** Validates a reader's raw output. Unknown or malformed values become null, never errors. */
export function validateReading(raw: unknown): SlipReading {
  const obj = raw && typeof raw === 'object' ? raw : {};
  return readingSchema.parse(obj) as SlipReading;
}

// ───── Claude (Anthropic Messages API, vision + structured output), via fetch like the assistant.
const PROMPT = `You read payment evidence for a school in Kenya: a bank deposit slip, a bank-app transfer screenshot, or an M-Pesa confirmation message.
Return only what is actually visible. Never guess: use null for anything you cannot read clearly.
- kind: bank_slip (paper counter or agent slip), bank_app (mobile/internet banking screenshot), mpesa (M-Pesa SMS or app message), other.
- date: the transaction date as YYYY-MM-DD (Kenyan slips write day first, e.g. 05/12/2026 is 2026-12-05).
- amount: the amount paid as a number without commas; currency e.g. KES.
- slipNumber: the slip, transaction or reference number that identifies this payment (M-Pesa code like TLK4H2J9QX, bank FT/TRN number).
- accountNumber / accountName: the account the money was paid INTO (the school's account), not the payer's.
- depositorName: who paid. reference: narration or account reference the payer wrote (often the learner's admission number).
- confidence: 0 to 1 for how sure you are of amount, date and slipNumber together.
- looksEdited: true if anything looks altered (mismatched fonts, overwritten digits, pasted areas). unreadable: true if the image is not payment evidence or too blurred.
- warnings: short plain-English notes for the bursar (at most 4).`;

const JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    kind: { type: 'string', enum: ['bank_slip', 'bank_app', 'mpesa', 'other'] },
    bankName: { type: ['string', 'null'] },
    branch: { type: ['string', 'null'] },
    date: { type: ['string', 'null'] },
    amount: { type: ['number', 'null'] },
    currency: { type: ['string', 'null'] },
    slipNumber: { type: ['string', 'null'] },
    accountNumber: { type: ['string', 'null'] },
    accountName: { type: ['string', 'null'] },
    depositorName: { type: ['string', 'null'] },
    reference: { type: ['string', 'null'] },
    confidence: { type: 'number' },
    looksEdited: { type: 'boolean' },
    unreadable: { type: 'boolean' },
    warnings: { type: 'array', items: { type: 'string' } },
  },
  required: ['kind', 'bankName', 'branch', 'date', 'amount', 'currency', 'slipNumber', 'accountNumber', 'accountName', 'depositorName', 'reference', 'confidence', 'looksEdited', 'unreadable', 'warnings'],
};

/** Sends one photo to Claude and returns the JSON it answers with (shared by slips and receipts). */
export async function askClaudeAboutImage(image: SlipImage, prompt: string, schema: object): Promise<unknown> {
  const base = (process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/$/, '');
  const res = await fetch(`${base}/v1/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': process.env.ANTHROPIC_API_KEY!,
      'anthropic-version': '2023-06-01',
      'anthropic-beta': 'server-side-fallback-2026-07-01',
    },
    body: JSON.stringify({
      model: AI_MODEL(),
      max_tokens: 4000,
      output_config: { effort: 'low', format: { type: 'json_schema', schema } },
      fallbacks: 'default',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.base64 } },
            { type: 'text', text: prompt },
          ],
        },
      ],
    }),
    signal: AbortSignal.timeout(60_000),
  });
  const data: any = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`Claude API ${res.status}: ${data?.error?.type ?? 'error'}`);
  if (data?.stop_reason === 'refusal') throw new Error('The reader declined this image');
  const text: string = (data?.content ?? []).filter((b: any) => b.type === 'text').map((b: any) => b.text).join('').trim();
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('The reader returned no JSON');
  return JSON.parse(m[0]);
}

export const claudeSlipReader: SlipReader = {
  name: 'claude',
  read: (image) => askClaudeAboutImage(image, PROMPT, JSON_SCHEMA),
};

// ───── Active reader
let override: SlipReader | null | undefined;

/** Tests (or a future provider switch) set the reader; `undefined` restores the default. */
export function setSlipReader(r: SlipReader | null | undefined) {
  override = r;
}

export function activeSlipReader(): SlipReader | null {
  if (override !== undefined) return override;
  if (process.env.NODE_ENV === 'test') return null; // never call the network from tests
  return claudeConfigured() ? claudeSlipReader : null;
}

/** Reads the slip with the active provider. null = no reader (type the fields); error = reader failed. */
export async function readSlip(image: SlipImage): Promise<{ provider: string; reading: SlipReading } | { provider: string; error: string } | null> {
  const reader = activeSlipReader();
  if (!reader) return null;
  try {
    return { provider: reader.name, reading: validateReading(await reader.read(image)) };
  } catch (e) {
    return { provider: reader.name, error: e instanceof Error ? e.message.slice(0, 200) : 'Could not read' };
  }
}
