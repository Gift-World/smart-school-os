/**
 * SMS templates and text helpers. Templates are starting text: the sender can edit the body
 * before sending. Merge fields: {guardian}, {learner}, {school}.
 */
export interface SmsTemplate {
  key: string;
  name: string;
  body: string;
  /** Which audiences the template is written for. */
  audience: 'parents' | 'staff' | 'any';
}

export const SMS_TEMPLATES: SmsTemplate[] = [
  { key: 'general_notice', name: 'General notice', audience: 'any', body: 'Dear {guardian}, ' },
  { key: 'meeting_reminder', name: 'Meeting reminder', audience: 'parents', body: 'Dear {guardian}, this is a reminder of the parents meeting at {school} on Saturday at 9:00 am. We look forward to discussing {learner}’s progress with you.' },
  { key: 'fee_reminder', name: 'Fee reminder', audience: 'parents', body: 'Dear {guardian}, kindly clear the outstanding school fees for {learner} at {school}. Pay by M-Pesa or at the bursar’s office. Thank you.' },
  { key: 'absence_follow_up', name: 'Absence follow-up', audience: 'parents', body: 'Dear {guardian}, {learner} has missed school recently. Please call {school} so we can support them back to class.' },
  { key: 'school_closure', name: 'School closure', audience: 'any', body: 'Dear {guardian}, {school} will be closed on Friday. Learning resumes on Monday at the usual time.' },
];

/** Template keys used by automatic messages (not offered in compose). */
export const SYSTEM_TEMPLATES: Record<string, string> = {
  absence_alert: 'Absence alert',
  fee_reminder: 'Fee reminder',
  receipt: 'Payment receipt',
};

export function templateName(key: string) {
  return SMS_TEMPLATES.find((t) => t.key === key)?.name ?? SYSTEM_TEMPLATES[key] ?? key.replace(/_/g, ' ');
}

// GSM 03.38 basic set + extension table. Anything else forces UCS-2 (70/67 chars).
const GSM = '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const GSM_EXT = '^{}\\[~]|€\f';

/** Characters, encoding and SMS segment count (160/153 for GSM-7, 70/67 for Unicode). */
export function smsSegments(text: string) {
  let gsm = true;
  let units = 0;
  for (const ch of text) {
    if (GSM.includes(ch)) units += 1;
    else if (GSM_EXT.includes(ch)) units += 2;
    else {
      gsm = false;
      break;
    }
  }
  if (!gsm) units = [...text].length;
  const single = gsm ? 160 : 70;
  const multi = gsm ? 153 : 67;
  const segments = units === 0 ? 0 : units <= single ? 1 : Math.ceil(units / multi);
  return { characters: [...text].length, encoding: gsm ? ('GSM-7' as const) : ('Unicode' as const), segments };
}

/** Typographic quotes and dashes cost a whole Unicode SMS; send the plain ASCII equivalents. */
export function smsSafe(text: string) {
  return text.replace(/[‘’‚′]/g, "'").replace(/[“”„″]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...').replace(/ /g, ' ');
}

export function firstName(full: string | null | undefined) {
  return (full ?? '').trim().split(/\s+/)[0] ?? '';
}

/** "Zawadi", "Zawadi and Baraka", "Amani, Zawadi and Baraka" */
export function joinNames(names: string[]) {
  const n = [...new Set(names.filter(Boolean))];
  if (n.length <= 1) return n[0] ?? '';
  return `${n.slice(0, -1).join(', ')} and ${n.at(-1)}`;
}

/** Short school name for SMS, e.g. "Mwangaza Comprehensive School" → "Mwangaza". */
export function shortSchool(name: string) {
  const s = name.replace(/\s+(Comprehensive|Primary|Junior|Senior|Secondary|Academy|High)?\s*(School|Academy)$/i, '').trim();
  return s || name;
}

export function renderSms(body: string, fields: { guardian?: string; learner?: string; school?: string }) {
  return smsSafe(
    body
      .replace(/\{guardian\}/g, fields.guardian || 'Parent')
      .replace(/\{learner\}/g, fields.learner || 'your child')
      .replace(/\{school\}/g, fields.school || 'the school'),
  )
    .replace(/[ \t]+/g, ' ')
    .trim();
}
