/** Display locale follows the active institution (set by AuthProvider from /auth/me). */
const display = { locale: 'en-KE', timeZone: 'Africa/Nairobi', currency: 'KES' };
export function setDisplayLocale(l: { locale?: string; timezone?: string; currency?: string }) {
  if (l.locale) display.locale = l.locale;
  if (l.timezone) display.timeZone = l.timezone;
  if (l.currency) display.currency = l.currency;
}

/** Language of the words (set by LanguageProvider). Kiswahili dates use the sw-KE locale. */
let lang: 'en' | 'sw' = 'en';
export function setDisplayLanguage(l: 'en' | 'sw') {
  lang = l;
}
const dateLocale = () => (lang === 'sw' ? 'sw-KE' : display.locale);

/** Today's date (YYYY-MM-DD) in the school's timezone. */
export const schoolToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: display.timeZone }).format(new Date());

export const fmtMoney = (n: number) => new Intl.NumberFormat(display.locale, { style: 'currency', currency: display.currency, maximumFractionDigits: 0 }).format(n);
/** Short money for tight spaces: "Ksh 5.37M", "Ksh 478K"; small amounts stay exact. */
export const fmtMoneyShort = (n: number) =>
  Math.abs(n) < 100_000
    ? fmtMoney(n)
    : new Intl.NumberFormat(display.locale, { style: 'currency', currency: display.currency, notation: 'compact', maximumFractionDigits: Math.abs(n) >= 10_000_000 ? 1 : 2 }).format(n);

export const fmtDate = (d: string | Date, opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' }) =>
  new Intl.DateTimeFormat(dateLocale(), { timeZone: display.timeZone, ...opts }).format(typeof d === 'string' && d.length === 10 ? new Date(d + 'T12:00:00Z') : new Date(d));

export const fmtTime = (d: string | null | undefined) =>
  d ? new Intl.DateTimeFormat(dateLocale(), { timeZone: display.timeZone, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(d)) : '—';

export const fmtLongDate = (d: string) => fmtDate(d, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

export const fmtNum = (n: number | null | undefined) => (n == null ? '—' : new Intl.NumberFormat(display.locale).format(n));

export const pct = (part: number, whole: number) => (whole ? Math.round((100 * part) / whole) : null);

export const initials = (name: string) =>
  name
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('');

export function timeAgo(iso: string) {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (lang === 'sw') {
    if (s < 60) return 'sasa hivi';
    if (s < 3600) return `dakika ${Math.floor(s / 60)} zilizopita`;
    if (s < 86400) return `saa ${Math.floor(s / 3600)} zilizopita`;
    return `siku ${Math.floor(s / 86400)} zilizopita`;
  }
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

export function greeting() {
  const h = Number(new Intl.DateTimeFormat('en-GB', { timeZone: display.timeZone, hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
  if (lang === 'sw') return h < 12 ? 'Habari za asubuhi' : h < 17 ? 'Habari za mchana' : 'Habari za jioni';
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

export function hexToRgbTriplet(hex: string) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  return m ? `${parseInt(m[1], 16)} ${parseInt(m[2], 16)} ${parseInt(m[3], 16)}` : '37 99 235';
}

export const TYPE_LABEL: Record<string, string> = {
  primary: 'Primary school (PP1–Grade 6)',
  comprehensive: 'Comprehensive school (PP1–Grade 9)',
  junior: 'Junior school (Grade 7–9)',
  senior: 'Senior school (Grade 10–12)',
  secondary: 'Secondary school (8-4-4)',
  combined: 'School with several sections',
  international: 'International school (Cambridge)',
  tvet: 'TVET institution',
  college: 'College',
  university: 'University',
};

/** First name for greetings, skipping titles: "Dr. Josephine Mutiso" → "Josephine". */
export function firstNameOf(fullName: string | null | undefined): string {
  const parts = (fullName ?? '').split(/\s+/).filter(Boolean);
  const titles = /^(dr|prof|mr|mrs|ms|miss|rev|fr|sr|eng|hon|mwalimu)\.?$/i;
  return parts.find((p) => !titles.test(p) && !p.includes('·')) ?? parts[0] ?? '';
}
