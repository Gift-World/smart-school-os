import type { Tx } from '../db/client.js';

/**
 * Message language. A user's `language` (migration 0024) decides whether the SMS and emails
 * they receive are in English or Kiswahili. People without an account get English.
 */
export type Lang = 'en' | 'sw';
export const LANGS: readonly Lang[] = ['en', 'sw'];
export const asLang = (v: unknown): Lang => (v === 'sw' ? 'sw' : 'en');

// Until migration 0024 is applied to a managed database the column is missing; messages then
// stay in English instead of failing (a failed query would abort the caller's transaction).
let columnReady = false;
let checkedAt = 0;
export async function languageColumnReady(tx: Tx): Promise<boolean> {
  if (columnReady) return true;
  if (Date.now() - checkedAt < 60_000 && checkedAt) return false;
  const r = await tx.query(`select 1 from pg_attribute where attrelid = to_regclass('users') and attname = 'language' and not attisdropped`);
  columnReady = r.rows.length > 0;
  checkedAt = Date.now();
  return columnReady;
}

/** Language of each user id (missing, unknown or invisible users are left out: treat as 'en'). */
export async function languagesOf(tx: Tx, userIds: (string | null | undefined)[]): Promise<Map<string, Lang>> {
  const ids = [...new Set(userIds.filter((x): x is string => !!x))];
  const out = new Map<string, Lang>();
  if (!ids.length || !(await languageColumnReady(tx))) return out;
  const rows = (await tx.query<{ id: string; language: string }>(`select id, language from users where id = any($1::uuid[])`, [ids])).rows;
  for (const r of rows) out.set(r.id, asLang(r.language));
  return out;
}

export async function languageOf(tx: Tx, userId: string | null | undefined): Promise<Lang> {
  return (await languagesOf(tx, [userId])).get(userId ?? '') ?? 'en';
}

export async function languageByEmail(tx: Tx, email: string): Promise<Lang> {
  if (!(await languageColumnReady(tx))) return 'en';
  const r = (await tx.query<{ language: string }>(`select language from users where lower(email) = lower($1) limit 1`, [email])).rows[0];
  return asLang(r?.language);
}

/** Date words for SMS, e.g. "today (8 Dec)" / "leo (8 Des)", "on Tue 3 Dec" / "siku ya Jumanne 3 Des". */
export function smsDate(date: string, today: string, lang: Lang, locale = 'en-KE') {
  const d = new Date(date + 'T12:00:00Z');
  const loc = lang === 'sw' ? 'sw-KE' : locale;
  const short = new Intl.DateTimeFormat(loc, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(d);
  if (lang === 'sw') {
    if (date === today) return `leo (${short})`;
    return `siku ya ${new Intl.DateTimeFormat(loc, { weekday: 'long', timeZone: 'UTC' }).format(d)} ${short}`;
  }
  if (date === today) return `today (${short})`;
  return `on ${new Intl.DateTimeFormat(loc, { weekday: 'short', timeZone: 'UTC' }).format(d)} ${short}`;
}

// ───── SMS text. English wording is unchanged from before (tests and schools rely on it).
export const SMS = {
  absence: (lang: Lang) =>
    lang === 'sw'
      ? 'Mpendwa {guardian}, {learner} amerekodiwa kuwa hayupo shuleni {school} {when}. Tafadhali piga simu shuleni ikiwa hukutarajia hili.'
      : 'Dear {guardian}, {learner} was marked absent at {school} {when}. Please call the school if unexpected.',

  receipt: (lang: Lang, o: { guardian: string; amount: string; learner: string; admissionNo: string; receiptNo: string; balance: number; balanceText: string; school: string }) => {
    if (lang === 'sw') {
      const bal = o.balance > 0 ? `Salio: ${o.balanceText}.` : o.balance < 0 ? `Malipo ya ziada: ${o.balanceText}.` : 'Ada imelipwa kikamilifu.';
      return `Mpendwa ${o.guardian}, tumepokea ${o.amount} kwa ajili ya ${o.learner} (Nambari ya usajili ${o.admissionNo}). Risiti ${o.receiptNo}. ${bal} Asante. ${o.school}`;
    }
    const bal = o.balance > 0 ? `Balance: ${o.balanceText}.` : o.balance < 0 ? `Credit: ${o.balanceText}.` : 'Fees fully paid.';
    return `Dear ${o.guardian}, we have received ${o.amount} for ${o.learner} (Adm ${o.admissionNo}). Receipt ${o.receiptNo}. ${bal} Thank you. ${o.school}`;
  },

  feeReminder: (lang: Lang, o: { guardian: string; learner: string; balance: string; admissionNo: string; paybill: string | null; note?: string; school: string }) => {
    const note = o.note ? ` ${o.note}` : '';
    if (lang === 'sw') {
      const how = o.paybill ? `Lipa kupitia M-Pesa Paybill ${o.paybill}, akaunti ${o.admissionNo}.` : `Tumia nambari ya usajili ${o.admissionNo} kama akaunti unapolipa.`;
      return `Mpendwa ${o.guardian}, tunakukumbusha kwa heshima kwamba salio la ada la ${o.learner} ni ${o.balance}. ${how}${note} Asante. ${o.school}`;
    }
    const how = o.paybill ? `Pay via M-Pesa Paybill ${o.paybill}, account ${o.admissionNo}.` : `Use admission number ${o.admissionNo} as the account when paying.`;
    return `Dear ${o.guardian}, a friendly reminder that ${o.learner}'s fee balance is ${o.balance}. ${how}${note} Thank you. ${o.school}`;
  },
};

// ───── Email words
export const EMAIL = {
  pasteLink: (lang: Lang) => (lang === 'sw' ? 'Au bandika kiungo hiki kwenye kivinjari chako:' : 'Or paste this link into your browser:'),
  sentWith: (lang: Lang) => (lang === 'sw' ? 'Imetumwa kupitia Owlbrain' : 'Sent with Owlbrain'),

  code: {
    en: {
      signup: { subject: 'Your Owlbrain verification code', heading: 'Confirm your email', line: 'Use this code to finish registering your school on Owlbrain.' },
      invite: { subject: 'Your code to join on Owlbrain', heading: 'Join your school on Owlbrain', line: 'Use this code to accept your invitation.' },
      device: { subject: 'Your Owlbrain sign-in code', heading: 'New sign-in', line: 'Someone (hopefully you) is signing in to Owlbrain on a new device. Enter this code to continue.' },
      preheader: (code: string) => `${code} is your Owlbrain code`,
      yourCode: (code: string) => `Your code: ${code}`,
      expires: (min: number) => `It expires in ${min} minutes. If you didn't ask for it, you can ignore this email.`,
      devNote: 'Email is not connected yet, so the code is shown here for testing.',
    },
    sw: {
      signup: { subject: 'Nambari yako ya uthibitisho ya Owlbrain', heading: 'Thibitisha barua pepe yako', line: 'Tumia nambari hii kukamilisha usajili wa shule yako kwenye Owlbrain.' },
      invite: { subject: 'Nambari yako ya kujiunga na Owlbrain', heading: 'Jiunge na shule yako kwenye Owlbrain', line: 'Tumia nambari hii kukubali mwaliko wako.' },
      device: { subject: 'Nambari yako ya kuingia Owlbrain', heading: 'Kuingia kwa kifaa kipya', line: 'Mtu (tunatumaini ni wewe) anaingia kwenye Owlbrain kwa kifaa kipya. Weka nambari hii ili kuendelea.' },
      preheader: (code: string) => `${code} ni nambari yako ya Owlbrain`,
      yourCode: (code: string) => `Nambari yako: ${code}`,
      expires: (min: number) => `Inaisha baada ya dakika ${min}. Ikiwa hukuiomba, unaweza kupuuza barua pepe hii.`,
      devNote: 'Barua pepe bado haijaunganishwa, kwa hivyo nambari inaonyeshwa hapa kwa majaribio.',
    },
  },

  invitation: (lang: Lang, o: { school: string | null; inviter: string | null; role: string | null; firstName: string }) => {
    if (lang === 'sw') {
      const school = o.school ?? 'shule yako';
      return {
        preheader: `${o.school ?? 'Shule yako'} imekualika kwenye Owlbrain`,
        heading: `Jiunge na ${school} kwenye Owlbrain`,
        paragraphs: [
          `Habari ${o.firstName},`,
          `${o.inviter ? `${o.inviter} amekualika` : 'Shule yako imekualika'} kwenye Owlbrain kama ${o.role ?? 'mwanachama'}.`,
          'Fungua kiungo, weka nambari ya tarakimu 6 tutakayokutumia kwa barua pepe, kisha uchague nenosiri. Inachukua dakika moja tu.',
          'Kiungo kinafanya kazi kwa siku 14.',
        ],
        button: 'Kubali mwaliko',
        subject: `Umealikwa kujiunga na ${school} kwenye Owlbrain`,
        from: school,
      };
    }
    const school = o.school ?? 'your school';
    return {
      preheader: `${school} invited you to Owlbrain`,
      heading: `Join ${school} on Owlbrain`,
      paragraphs: [
        `Hello ${o.firstName},`,
        `${o.inviter ?? 'Your school'} has invited you to Owlbrain as ${o.role ?? 'a member'}.`,
        'Open the link, confirm the 6-digit code we email you, and choose a password. It takes a minute.',
        'The link works for 14 days.',
      ],
      button: 'Accept invitation',
      subject: `You're invited to ${school} on Owlbrain`,
      from: school,
    };
  },
};
