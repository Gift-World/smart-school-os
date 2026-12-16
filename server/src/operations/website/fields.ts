/** What a school website can tell us, and what each thing is called on screen. */
export interface WebEvent { title: string; startsOn: string; endsOn: string; kind: 'term' | 'holiday' | 'exam' | 'meeting' | 'sports' | 'parents_day' | 'trip' | 'other' }
export interface WebLink { title: string; url: string }
export interface Values {
  name: string;
  motto: string;
  logo: { url: string; image?: string };
  color: string;
  phone: string;
  otherPhones: string[];
  whatsapp: string;
  email: string;
  postalAddress: string;
  county: string;
  mapUrl: string;
  about: string;
  mission: string;
  vision: string;
  dayBoarding: 'day' | 'boarding' | 'both';
  learnerMix: 'mixed' | 'boys' | 'girls';
  ownership: 'public' | 'private' | 'faith' | 'community';
  clubs: string[];
  departments: string[];
  events: WebEvent[];
  feeLinks: WebLink[];
  socials: Record<string, string>;
  sections: string[];
  subjects: string[];
}
export type FieldKey = keyof Values;
export type Confidence = 'high' | 'medium' | 'low';
export interface Suggestion<K extends FieldKey = FieldKey> {
  field: K;
  label: string;
  value: Values[K];
  from: string;
  confidence: Confidence;
  /** true: the set-up steps use it (sections, subjects); it is not saved by itself. */
  setup?: boolean;
  /** Set when the school's AI tidied it up. */
  ai?: boolean;
}

export const FIELD_LABEL: Record<FieldKey, string> = {
  name: 'School name', motto: 'Motto', logo: 'Logo', color: 'School colour', phone: 'Phone', otherPhones: 'Other phones', whatsapp: 'WhatsApp', email: 'Email',
  postalAddress: 'Postal address', county: 'County', mapUrl: 'Map', about: 'About the school', mission: 'Mission', vision: 'Vision', dayBoarding: 'Day or boarding',
  learnerMix: 'Boys, girls or mixed', ownership: 'Who runs it', clubs: 'Clubs', departments: 'Departments', events: 'Dates for the calendar', feeLinks: 'Fee structure files',
  socials: 'Social pages', sections: 'Sections', subjects: 'Subjects',
};
export const ORDER = Object.keys(FIELD_LABEL) as FieldKey[];
export const SETUP_FIELDS: FieldKey[] = ['sections', 'subjects'];

export const SOCIAL_HOSTS: Record<string, RegExp> = {
  facebook: /^(?:[a-z-]+\.)?(?:facebook|fb)\.com$/,
  instagram: /^(?:www\.)?instagram\.com$/,
  x: /^(?:www\.|mobile\.)?(?:twitter|x)\.com$/,
  youtube: /^(?:www\.|m\.)?youtube\.com$/,
  tiktok: /^(?:www\.|vm\.)?tiktok\.com$/,
  linkedin: /^(?:[a-z]{2,3}\.)?linkedin\.com$/,
};
/** A clean https link to a school's own page on one of those sites, or null (share buttons, home pages). */
export function socialLink(href: string): { site: string; url: string } | null {
  let u: URL;
  try {
    u = new URL(href);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol) || u.username || u.port) return null;
  const site = Object.keys(SOCIAL_HOSTS).find((k) => SOCIAL_HOSTS[k].test(u.hostname));
  if (!site || u.pathname.length < 3 || u.pathname.length > 200 || /^\/(sharer?|share|intent|plugins|dialog|home|login|watch|embed|hashtag|search|shareArticle|tr)\b/i.test(u.pathname)) return null;
  const id = u.pathname === '/profile.php' && /^\d+$/.test(u.searchParams.get('id') ?? '') ? `?id=${u.searchParams.get('id')}` : '';
  return { site, url: `https://${u.hostname}${u.pathname}${id}` };
}
export function mapLink(href: string): string | null {
  try {
    const u = new URL(href);
    const ok = /^(maps\.app\.goo\.gl|maps\.google\.[a-z.]{2,6})$/.test(u.hostname) || (u.hostname === 'goo.gl' && u.pathname.startsWith('/maps')) || (/^(www\.)?google\.[a-z.]{2,6}$/.test(u.hostname) && u.pathname.startsWith('/maps'));
    return ok && u.protocol === 'https:' && !u.username && !u.port && u.href.length <= 500 ? u.href : null;
  } catch {
    return null;
  }
}

/** Contrast of a colour with white text (1 to 21). The school's colour sits behind white words, so pale colours do not work. */
export function contrastWithWhite(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05);
}
