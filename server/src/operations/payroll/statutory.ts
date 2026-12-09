/**
 * Kenyan statutory payroll calculator. Every rate lives in a `StatutoryRates` object that
 * schools can edit per effective date (table payroll_rates); the defaults below are the
 * rules as checked in December 2026 (NSSF year 5 limits from February 2026) and must be checked against KRA,
 * NSSF and SHA notices before each run. Pure functions, no database access.
 */

export interface TaxBand {
  /** Upper bound of the band in monthly taxable pay; null = no upper bound. */
  upTo: number | null;
  rate: number; // 0.10 = 10%
}

export interface StatutoryRates {
  paye: { bands: TaxBand[]; personalRelief: number };
  nssf: { tier1Limit: number; tier2Limit: number; employeeRate: number; employerRate: number };
  shif: { rate: number; minimum: number };
  housingLevy: { employeeRate: number; employerRate: number };
  /** NITA industrial training levy, paid by the employer per employee per month. */
  nitaPerEmployee: number;
  /** Which contributions reduce taxable pay before PAYE (Tax Laws (Amendment) Act 2024). */
  deductible: { nssf: boolean; shif: boolean; housingLevy: boolean };
}

/** Defaults as understood at build time. Shown with a "verify current KRA/NSSF/SHA rates" notice. */
export const DEFAULT_RATES: StatutoryRates = {
  // PAYE monthly bands (Finance Act 2023) and personal relief KES 2,400 a month.
  paye: {
    bands: [
      { upTo: 24_000, rate: 0.1 },
      { upTo: 32_333, rate: 0.25 },
      { upTo: 500_000, rate: 0.3 },
      { upTo: 800_000, rate: 0.325 },
      { upTo: null, rate: 0.35 },
    ],
    personalRelief: 2_400,
  },
  // NSSF Act 2013, year 5 (from February 2026): 6% + 6%, lower earnings limit 9,000, upper 108,000
  // (maximum KES 6,480 a month each). Year 4 (Feb 2025 – Jan 2026) was 8,000 / 72,000: see NSSF_YEAR4.
  nssf: { tier1Limit: 9_000, tier2Limit: 108_000, employeeRate: 0.06, employerRate: 0.06 },
  // Social Health Insurance Fund: 2.75% of gross pay, minimum KES 300.
  shif: { rate: 0.0275, minimum: 300 },
  // Affordable Housing Levy: 1.5% employee + 1.5% employer on gross pay.
  housingLevy: { employeeRate: 0.015, employerRate: 0.015 },
  nitaPerEmployee: 50,
  // From 27 December 2024 SHIF and the housing levy are allowable deductions, like NSSF.
  deductible: { nssf: true, shif: true, housingLevy: true },
};

export const RATES_NOTICE =
  'Rates last checked December 2026 (NSSF year 5 limits 9,000 / 108,000 from February 2026). Confirm current KRA (PAYE), NSSF, SHA (SHIF) and Housing Levy notices before approving a payroll.';

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export interface PayInput {
  basic: number;
  allowances?: { label: string; amount: number }[];
  /** Post-tax deductions: loans, SACCO, advances, welfare… */
  deductions?: { label: string; amount: number }[];
}

export interface PayResult {
  basic: number;
  allowances: { label: string; amount: number }[];
  gross: number;
  nssf: number;
  nssfTier1: number;
  nssfTier2: number;
  shif: number;
  housingLevy: number;
  taxable: number;
  taxBeforeRelief: number;
  personalRelief: number;
  paye: number;
  otherDeductions: { label: string; amount: number }[];
  statutoryTotal: number;
  totalDeductions: number;
  net: number;
  employer: { nssf: number; housingLevy: number; nita: number; total: number };
  /** Gross plus employer contributions: what the payroll costs the school. */
  cost: number;
  /** Set when deductions exceed pay; the payroll officer must fix this before approval. */
  warnings: string[];
}

export function nssfFor(gross: number, r: StatutoryRates['nssf']) {
  const tier1 = r2(Math.min(gross, r.tier1Limit) * r.employeeRate);
  const tier2 = r2(Math.max(0, Math.min(gross, r.tier2Limit) - r.tier1Limit) * r.employeeRate);
  const employer = r2((Math.min(gross, r.tier1Limit) + Math.max(0, Math.min(gross, r.tier2Limit) - r.tier1Limit)) * r.employerRate);
  return { tier1, tier2, employee: r2(tier1 + tier2), employer };
}

export function shifFor(gross: number, r: StatutoryRates['shif']) {
  if (gross <= 0) return 0;
  return r2(Math.max(r.minimum, gross * r.rate));
}

export function payeFor(taxable: number, r: StatutoryRates['paye']) {
  let tax = 0;
  let lower = 0;
  for (const b of r.bands) {
    const upper = b.upTo ?? Infinity;
    if (taxable > lower) tax += (Math.min(taxable, upper) - lower) * b.rate;
    lower = upper;
    if (taxable <= upper) break;
  }
  const before = r2(tax);
  return { before, relief: Math.min(before, r.personalRelief), paye: r2(Math.max(0, before - r.personalRelief)) };
}

export function calculatePay(input: PayInput, rates: StatutoryRates = DEFAULT_RATES): PayResult {
  const allowances = (input.allowances ?? []).filter((a) => a.amount > 0).map((a) => ({ label: a.label, amount: r2(a.amount) }));
  const basic = r2(input.basic);
  const gross = r2(basic + allowances.reduce((s, a) => s + a.amount, 0));
  const n = nssfFor(gross, rates.nssf);
  const shif = shifFor(gross, rates.shif);
  const housingLevy = r2(gross * rates.housingLevy.employeeRate);
  const taxable = r2(Math.max(0, gross - (rates.deductible.nssf ? n.employee : 0) - (rates.deductible.shif ? shif : 0) - (rates.deductible.housingLevy ? housingLevy : 0)));
  const t = payeFor(taxable, rates.paye);
  const otherDeductions = (input.deductions ?? []).filter((d) => d.amount > 0).map((d) => ({ label: d.label, amount: r2(d.amount) }));
  const statutoryTotal = r2(n.employee + shif + housingLevy + t.paye);
  const totalDeductions = r2(statutoryTotal + otherDeductions.reduce((s, d) => s + d.amount, 0));
  const net = r2(gross - totalDeductions);
  const employerHl = r2(gross * rates.housingLevy.employerRate);
  const nita = gross > 0 ? rates.nitaPerEmployee : 0;
  const employerTotal = r2(n.employer + employerHl + nita);
  const warnings: string[] = [];
  if (net < 0) warnings.push('Deductions are more than gross pay');
  else if (gross > 0 && net < gross / 3) warnings.push('Net pay is below one third of gross pay (Employment Act s.19)');
  return {
    basic, allowances, gross, nssf: n.employee, nssfTier1: n.tier1, nssfTier2: n.tier2, shif, housingLevy, taxable,
    taxBeforeRelief: t.before, personalRelief: t.relief, paye: t.paye, otherDeductions, statutoryTotal, totalDeductions, net,
    employer: { nssf: n.employer, housingLevy: employerHl, nita, total: employerTotal },
    cost: r2(gross + employerTotal),
    warnings,
  };
}

/** Merge a stored (possibly partial or older) rates object over the defaults. */
export function normaliseRates(raw: unknown): StatutoryRates {
  const x = (raw && typeof raw === 'object' ? raw : {}) as Partial<StatutoryRates>;
  return {
    paye: { ...DEFAULT_RATES.paye, ...(x.paye ?? {}) },
    nssf: { ...DEFAULT_RATES.nssf, ...(x.nssf ?? {}) },
    shif: { ...DEFAULT_RATES.shif, ...(x.shif ?? {}) },
    housingLevy: { ...DEFAULT_RATES.housingLevy, ...(x.housingLevy ?? {}) },
    nitaPerEmployee: x.nitaPerEmployee ?? DEFAULT_RATES.nitaPerEmployee,
    deductible: { ...DEFAULT_RATES.deductible, ...(x.deductible ?? {}) },
  };
}

/** NSSF year 4 limits (February 2025 – January 2026), kept so past payslips recalculate the same. */
export const NSSF_YEAR4 = { tier1Limit: 8_000, tier2Limit: 72_000, employeeRate: 0.06, employerRate: 0.06 };
