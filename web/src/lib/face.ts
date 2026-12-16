/**
 * Drawn placeholder pictures for people without a photo. Plain shapes, no made-up real faces,
 * and nothing in them says man or woman: the name never decides that.
 */
const BACK = [['#DBEAFE', '#93C5FD'], ['#DCFCE7', '#86EFAC'], ['#FEF3C7', '#FCD34D'], ['#FFE4E6', '#FDA4AF'], ['#EDE9FE', '#C4B5FD'], ['#CFFAFE', '#67E8F9'], ['#FFEDD5', '#FDBA74'], ['#E2E8F0', '#A5B4CB']];
const SKIN = ['#5B3A29', '#6F4732', '#83563C', '#99684A'];
const CLOTH = ['#1D4ED8', '#166534', '#9A3412', '#6D28D9', '#0F766E', '#9F1239', '#1E293B', '#A16207'];
// Each style: what sits behind the head, and the hairline in front of it.
const FRONT = '<path d="M34 42c-1-12 6-18 16-18s17 6 16 18c-3-7-8-9-16-9s-13 2-16 9z"/>';
const HAIR: [string, string][] = [
  ['', '<path d="M33.5 42c-2-14 6-21 16.5-21s18.5 7 16.5 21c-2-8-6-11-16.5-11s-14.5 3-16.5 11z"/>'], // close crop
  ['<circle cx="50" cy="36" r="20"/>', FRONT], // round
  ['', '<path d="M33 42V24c0-7 8-10 17-10s17 3 17 10v18c-2-8-7-10-17-10s-15 2-17 10z"/>'], // high top
  ['<path d="M31 46c-4-10-1-17 4-20 1-6 8-9 15-8 7-1 14 2 15 8 5 3 8 10 4 20z"/>', FRONT], // curls
];
const WEAR = [
  '<path d="M41 69l9 10 9-10 4 3-9 12-4-5-4 5-9-12z" fill="#fff"/>', // collar
  '<path d="M41 69l9 9 9-9 4 3-9 10h-8l-9-10z" fill="#fff"/><path d="M47 80h6l2 20H45z" fill="#FBBF24"/>', // collar and tie
  '<path d="M39 70c3 7 19 7 22 0l3 3c-5 10-23 10-28 0z" fill="#fff" opacity=".85"/>', // jumper
  '<path d="M39 71l10 20M61 71L51 91" stroke="#fff" stroke-width="2.4" fill="none"/><rect x="43" y="88" width="14" height="12" rx="2" fill="#fff"/>', // school badge
];
const GLASSES = '<g fill="none" stroke="#0F172A" stroke-width="2"><circle cx="43" cy="47" r="5.5"/><circle cx="57" cy="47" r="5.5"/><path d="M48.5 46.500h3"/></g>';

export function faceSvg(seed: string, size = 100): string {
  let h = 2166136261;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  const pick = <T,>(list: T[]): T => {
    h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
    return list[(h >>> 8) % list.length];
  };
  const [a, b] = pick(BACK);
  const skin = pick(SKIN);
  const cloth = pick(CLOTH);
  const [behind, front] = pick(HAIR);
  const wear = pick(WEAR);
  const glasses = pick([GLASSES, '', '']);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100">` +
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs>` +
    `<rect width="100" height="100" fill="url(#g)"/><g fill="#1C1512">${behind}</g>` +
    `<path d="M14 104c0-22 15-34 36-34s36 12 36 34z" fill="${cloth}"/>` +
    `<path d="M42 58h16v13c0 9-16 9-16 0z" fill="${skin}"/><path d="M42 62c4 4 12 4 16 0v4c-4 4-12 4-16 0z" fill="#000" opacity=".14"/>` +
    `<ellipse cx="50" cy="46" rx="15.5" ry="18" fill="${skin}"/><g fill="#1C1512">${front}</g>` +
    `<g fill="#140D0A"><circle cx="43" cy="47" r="1.9"/><circle cx="57" cy="47" r="1.9"/></g>` +
    `<path d="M44.5 55c3 3.4 8 3.4 11 0" stroke="#fff" stroke-width="2" stroke-linecap="round" fill="none"/>${glasses}${wear}</svg>`
  );
}

const made = new Map<string, string>();
export function faceUrl(seed: string): string {
  let u = made.get(seed);
  if (!u) made.set(seed, (u = `data:image/svg+xml,${encodeURIComponent(faceSvg(seed))}`));
  return u;
}
