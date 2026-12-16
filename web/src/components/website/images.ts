/** Makes a logo small in the browser before it is sent: at most 512 px, see-through background kept. */
const SIDE = 512;
const MAX_URL = 520_000; // about 390 KB

function load(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('We could not open that picture. Try a PNG or JPG.'));
    img.src = src;
  });
}

function draw(img: HTMLImageElement, side: number, white: boolean) {
  // An SVG may not say how big it is. Drawing it here turns it into plain dots, so nothing inside it can run.
  const w = img.naturalWidth || side, h = img.naturalHeight || side;
  const scale = Math.min(img.naturalWidth ? 1 : Infinity, side / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * scale));
  c.height = Math.max(1, Math.round(h * scale));
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('We could not open that picture. Try another one.');
  if (white) {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
  }
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return c;
}

/** `src` is a data: or blob: link. Returns a PNG, WebP or JPG data URL the server accepts. */
export async function shrinkLogo(src: string): Promise<string> {
  const img = await load(src);
  for (const side of [SIDE, 384, 256]) {
    const c = draw(img, side, false);
    for (const out of [c.toDataURL('image/png'), c.toDataURL('image/webp', 0.9)]) if (out.length <= MAX_URL) return out;
  }
  return draw(img, SIDE, true).toDataURL('image/jpeg', 0.85);
}

export async function shrinkLogoFile(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    return await shrinkLogo(url);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** The strongest colour in a logo that still works behind white words, or null for a black-and-white one. */
export async function colourOf(src: string): Promise<string | null> {
  try {
    const c = draw(await load(src), 64, false);
    const px = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    const bins = new Map<number, { n: number; r: number; g: number; b: number }>();
    for (let i = 0; i < px.length; i += 4) {
      const [r, g, b, a] = [px[i], px[i + 1], px[i + 2], px[i + 3]];
      if (a < 200 || Math.max(r, g, b) - Math.min(r, g, b) < 50) continue;
      const lin = [r, g, b].map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      if (1.05 / (0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2] + 0.05) < 3.5) continue;
      const key = ((r >> 5) << 10) | ((g >> 5) << 5) | (b >> 5);
      const x = bins.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
      bins.set(key, { n: x.n + 1, r: x.r + r, g: x.g + g, b: x.b + b });
    }
    const top = [...bins.values()].sort((a, b) => b.n - a.n)[0];
    if (!top || top.n < 40) return null;
    return `#${[top.r, top.g, top.b].map((v) => Math.round(v / top.n).toString(16).padStart(2, '0')).join('')}`;
  } catch {
    return null;
  }
}
