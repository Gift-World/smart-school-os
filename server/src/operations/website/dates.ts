/** Finds a day or a range of days in a line such as "Term 1: 4th January – 2nd April 2027". Kenyan order: day first. */
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MON = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
const D = '(\\d{1,2})(?:st|nd|rd|th)?';
const Y = '(20\\d{2})';
const TO = '\\s*(?:-|–|—|to|until|till)\\s*(?:(?:mon|tues?|wed(?:nes)?|thur?s?|fri|sat(?:ur)?|sun)(?:day)?,?\\s*)?';

const RANGE = new RegExp(`\\b${D}(?:\\s*(?:of\\s+)?${MON})?(?:,?\\s*${Y})?${TO}${D}\\s*(?:of\\s+)?${MON},?\\s*${Y}\\b`, 'i');
const RANGE_US = new RegExp(`\\b${MON}\\s+${D}(?:,?\\s*${Y})?${TO}(?:${MON}\\s+)?${D},?\\s*${Y}\\b`, 'i');
const ONE = new RegExp(`\\b${D}\\s*(?:of\\s+)?${MON},?\\s*${Y}\\b`, 'i');
const ONE_US = new RegExp(`\\b${MON}\\s+${D},?\\s*${Y}\\b`, 'i');
const NUM = '(\\d{1,2})[/.](\\d{1,2})[/.](20\\d{2})';
const RANGE_NUM = new RegExp(`\\b${NUM}${TO}${NUM}\\b`, 'i');
const ONE_NUM = new RegExp(`\\b${NUM}\\b`);

const month = (s: string | undefined) => (s ? MONTHS.indexOf(s.slice(0, 3).toLowerCase()) + 1 : 0);
function iso(y: number, m: number, d: number): string | null {
  const t = new Date(Date.UTC(y, m - 1, d));
  return m >= 1 && m <= 12 && t.getUTCDate() === d && t.getUTCMonth() === m - 1 ? t.toISOString().slice(0, 10) : null;
}

export function findDates(line: string): { startsOn: string; endsOn: string; rest: string } | null {
  let m: RegExpExecArray | null;
  let from: string | null = null, to: string | null = null;
  if ((m = RANGE.exec(line))) {
    const endY = Number(m[6]), endM = month(m[5]);
    const startM = month(m[2]) || endM;
    to = iso(endY, endM, Number(m[4]));
    from = iso(m[3] ? Number(m[3]) : startM > endM ? endY - 1 : endY, startM, Number(m[1]));
  } else if ((m = RANGE_US.exec(line))) {
    const endY = Number(m[6]), startM = month(m[1]), endM = month(m[4]) || startM;
    to = iso(endY, endM, Number(m[5]));
    from = iso(m[3] ? Number(m[3]) : startM > endM ? endY - 1 : endY, startM, Number(m[2]));
  } else if ((m = RANGE_NUM.exec(line))) {
    from = iso(Number(m[3]), Number(m[2]), Number(m[1]));
    to = iso(Number(m[6]), Number(m[5]), Number(m[4]));
  } else if ((m = ONE.exec(line))) from = to = iso(Number(m[3]), month(m[2]), Number(m[1]));
  else if ((m = ONE_US.exec(line))) from = to = iso(Number(m[3]), month(m[1]), Number(m[2]));
  else if ((m = ONE_NUM.exec(line))) from = to = iso(Number(m[3]), Number(m[2]), Number(m[1]));
  if (!m || !from || !to || to < from || Date.parse(to) - Date.parse(from) > 366 * 86_400_000) return null;
  const rest = `${line.slice(0, m.index)} ${line.slice(m.index + m[0].length)}`
    .replace(/\b(mon|tues?|wed(nes)?|thurs?|fri|sat(ur)?|sun)(day)?\b,?/gi, ' ')
    .replace(/\(\s*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s:,;|–—-]+|[\s:,;|–—-]+$/g, '')
    .replace(/\s+(on|from|is|begins?|starts?)$/i, '');
  return { startsOn: from, endsOn: to, rest };
}
