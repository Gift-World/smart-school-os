import type { AssistantContext } from './types.js';

export function money(ctx: Pick<AssistantContext, 'auth'>, n: number | null | undefined) {
  const { locale, currency } = ctx.auth.locale;
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency, maximumFractionDigits: 0 }).format(Number(n ?? 0));
  } catch {
    return `${currency} ${Math.round(Number(n ?? 0)).toLocaleString()}`;
  }
}

export const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;

export const list = (items: string[], max = 8) => {
  const shown = items.slice(0, max).map((i) => `- ${i}`);
  if (items.length > max) shown.push(`- …and ${items.length - max} more`);
  return shown.join('\n');
};

/** Markdown-light link the web panel renders as an in-app button. */
export const link = (label: string, path: string) => `[${label}](${path})`;
