/**
 * Country registry: the only place country-specific defaults live.
 *
 * Core code never hardcodes a country, currency, phone format, region name or
 * payment provider. It asks this registry (and the institution's own settings,
 * which can override every default). Adding a country is a data change here,
 * not a code change across modules.
 */

export interface PhoneRule {
  /** International dialling code without "+" */
  dial: string;
  /** National significant number pattern (after the trunk prefix is removed) */
  national: RegExp;
  /** Trunk prefix used for local dialling, usually "0" */
  trunk: string;
  example: string;
}

export interface PaymentProvider {
  key: string;
  name: string;
  kind: 'mobile_money' | 'card' | 'bank';
  /** Integrations are listed so admins can see what is coming; none are live yet. */
  status: 'planned' | 'available';
}

export interface Country {
  code: string; // ISO 3166-1 alpha-2
  name: string;
  currency: string; // ISO 4217
  locale: string; // BCP 47
  timezone: string; // IANA
  /** What the first administrative level is called: County, District, Region… */
  regionLabel: string;
  regions?: string[];
  phone: PhoneRule;
  curricula: string[];
  /** Typical academic calendar shape; schools can still configure their own. */
  calendar: { periodKind: 'term' | 'semester' | 'trimester'; periodsPerYear: number; yearStartsMonth: number };
  payments: PaymentProvider[];
  /** National data-protection law the platform's processing notices reference. */
  dataProtection: string;
}

export const KENYA_COUNTIES = [
  'Baringo', 'Bomet', 'Bungoma', 'Busia', 'Elgeyo-Marakwet', 'Embu', 'Garissa', 'Homa Bay', 'Isiolo', 'Kajiado',
  'Kakamega', 'Kericho', 'Kiambu', 'Kilifi', 'Kirinyaga', 'Kisii', 'Kisumu', 'Kitui', 'Kwale', 'Laikipia', 'Lamu',
  'Machakos', 'Makueni', 'Mandera', 'Marsabit', 'Meru', 'Migori', 'Mombasa', "Murang'a", 'Nairobi', 'Nakuru', 'Nandi',
  'Narok', 'Nyamira', 'Nyandarua', 'Nyeri', 'Samburu', 'Siaya', 'Taita-Taveta', 'Tana River', 'Tharaka-Nithi',
  'Trans Nzoia', 'Turkana', 'Uasin Gishu', 'Vihiga', 'Wajir', 'West Pokot',
];

export const COUNTRIES: Record<string, Country> = {
  KE: {
    code: 'KE',
    name: 'Kenya',
    currency: 'KES',
    locale: 'en-KE',
    timezone: 'Africa/Nairobi',
    regionLabel: 'County',
    regions: KENYA_COUNTIES,
    phone: { dial: '254', trunk: '0', national: /^(7|1)\d{8}$/, example: '0712 345 678' },
    curricula: ['CBE', '8-4-4', 'IGCSE', 'IB', 'TVET CBET'],
    calendar: { periodKind: 'term', periodsPerYear: 3, yearStartsMonth: 1 },
    payments: [
      { key: 'mpesa', name: 'M-Pesa (Daraja)', kind: 'mobile_money', status: 'planned' },
      { key: 'airtel_money', name: 'Airtel Money', kind: 'mobile_money', status: 'planned' },
      { key: 'bank', name: 'Bank transfer', kind: 'bank', status: 'planned' },
    ],
    dataProtection: 'Data Protection Act, 2019',
  },
  UG: {
    code: 'UG',
    name: 'Uganda',
    currency: 'UGX',
    locale: 'en-UG',
    timezone: 'Africa/Kampala',
    regionLabel: 'District',
    phone: { dial: '256', trunk: '0', national: /^7\d{8}$/, example: '0772 123 456' },
    curricula: ['NCDC Lower Secondary', 'UNEB', 'IGCSE'],
    calendar: { periodKind: 'term', periodsPerYear: 3, yearStartsMonth: 2 },
    payments: [
      { key: 'mtn_momo', name: 'MTN MoMo', kind: 'mobile_money', status: 'planned' },
      { key: 'airtel_money', name: 'Airtel Money', kind: 'mobile_money', status: 'planned' },
    ],
    dataProtection: 'Data Protection and Privacy Act, 2019',
  },
  TZ: {
    code: 'TZ',
    name: 'Tanzania',
    currency: 'TZS',
    locale: 'en-TZ',
    timezone: 'Africa/Dar_es_Salaam',
    regionLabel: 'Region',
    phone: { dial: '255', trunk: '0', national: /^(6|7)\d{8}$/, example: '0712 345 678' },
    curricula: ['NECTA', 'IGCSE'],
    calendar: { periodKind: 'term', periodsPerYear: 2, yearStartsMonth: 1 },
    payments: [
      { key: 'mpesa_tz', name: 'M-Pesa Tanzania', kind: 'mobile_money', status: 'planned' },
      { key: 'tigo_pesa', name: 'Mixx by Yas (Tigo Pesa)', kind: 'mobile_money', status: 'planned' },
    ],
    dataProtection: 'Personal Data Protection Act, 2022',
  },
  RW: {
    code: 'RW',
    name: 'Rwanda',
    currency: 'RWF',
    locale: 'en-RW',
    timezone: 'Africa/Kigali',
    regionLabel: 'District',
    phone: { dial: '250', trunk: '0', national: /^7\d{8}$/, example: '0788 123 456' },
    curricula: ['CBC Rwanda', 'IGCSE'],
    calendar: { periodKind: 'term', periodsPerYear: 3, yearStartsMonth: 9 },
    payments: [{ key: 'mtn_momo', name: 'MTN MoMo', kind: 'mobile_money', status: 'planned' }],
    dataProtection: 'Law No. 058/2021 on personal data protection',
  },
  NG: {
    code: 'NG',
    name: 'Nigeria',
    currency: 'NGN',
    locale: 'en-NG',
    timezone: 'Africa/Lagos',
    regionLabel: 'State',
    phone: { dial: '234', trunk: '0', national: /^[789][01]\d{8}$/, example: '0803 123 4567' },
    curricula: ['UBE', 'WAEC', 'IGCSE'],
    calendar: { periodKind: 'term', periodsPerYear: 3, yearStartsMonth: 9 },
    payments: [{ key: 'card', name: 'Card payments', kind: 'card', status: 'planned' }],
    dataProtection: 'Nigeria Data Protection Act, 2023',
  },
};

export const DEFAULT_COUNTRY = 'KE';

export function getCountry(code: string | null | undefined): Country {
  return COUNTRIES[(code ?? '').toUpperCase()] ?? COUNTRIES[DEFAULT_COUNTRY];
}

export function isSupportedCountry(code: string): boolean {
  return code.toUpperCase() in COUNTRIES;
}

/** Normalise a local or international number to E.164 for the given country, or null if invalid. */
export function normalizePhone(raw: string, countryCode: string): string | null {
  const { phone } = getCountry(countryCode);
  const digits = raw.replace(/[\s\-().]/g, '');
  let national: string | null = null;
  if (digits.startsWith('+' + phone.dial)) national = digits.slice(phone.dial.length + 1);
  else if (digits.startsWith(phone.dial) && digits.length > phone.dial.length + 6) national = digits.slice(phone.dial.length);
  else if (phone.trunk && digits.startsWith(phone.trunk)) national = digits.slice(phone.trunk.length);
  else if (/^\+\d{8,15}$/.test(digits)) return digits; // another country's number in E.164: accept as given
  if (national && phone.national.test(national)) return `+${phone.dial}${national}`;
  return null;
}

/** Public, serialisable view (regexes removed) for the web app. */
export function publicCountry(c: Country) {
  const { phone, ...rest } = c;
  return { ...rest, phone: { dial: phone.dial, example: phone.example } };
}
