// Generates the Owlbrain app icons (PNG) from the logo mark: a navy tile, three light-blue
// timetable lines and one green dot. No image libraries: a tiny supersampled rasteriser
// and a hand-rolled PNG encoder. Run: node web/src/pwa/make-icons.mjs
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const OUT = fileURLToPath(new URL('../../public/icons/', import.meta.url));
mkdirSync(OUT, { recursive: true });

const NAVY = [0x10, 0x1b, 0x2d];
const SKY = [0x60, 0xa5, 0xfa];
const GREEN = [0x16, 0xa3, 0x4a];

/** Signed distance helpers in the 32×32 logo space. */
const roundRect = (x, y, w, h, r) => (px, py) => {
  const qx = Math.abs(px - (x + w / 2)) - (w / 2 - r);
  const qy = Math.abs(py - (y + h / 2)) - (h / 2 - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
};
const capsule = (x1, x2, y, r) => (px, py) => {
  const cx = Math.max(x1, Math.min(x2, px));
  return Math.hypot(px - cx, py - y) - r;
};
const circle = (cx, cy, r) => (px, py) => Math.hypot(px - cx, py - cy) - r;

/**
 * @param size output pixels
 * @param maskable full-bleed navy background with the mark inside the 80% safe zone
 */
function render(size, { maskable = false } = {}) {
  const tile = maskable ? () => -1 : roundRect(0, 0, 32, 32, 9);
  // Maskable: shrink the artwork so it sits inside the safe circle.
  const k = maskable ? 0.72 : 1;
  const off = (32 - 32 * k) / 2;
  const tx = (v) => (v - off) / k;
  const lines = [capsule(9, 23, 11, 1.3), capsule(9, 18, 16, 1.3), capsule(9, 23, 21, 1.3)];
  const dot = circle(23, 16, 2.4);
  const S = 4; // 4×4 supersampling
  const px = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < S; sy++)
        for (let sx = 0; sx < S; sx++) {
          const u = ((x + (sx + 0.5) / S) / size) * 32;
          const v = ((y + (sy + 0.5) / S) / size) * 32;
          if (tile(u, v) > 0) continue;
          let c = NAVY;
          const lu = tx(u), lv = tx(v);
          if (lines.some((f) => f(lu, lv) <= 0)) c = SKY;
          if (dot(lu, lv) <= 0) c = GREEN;
          r += c[0]; g += c[1]; b += c[2]; a += 255;
        }
      const n = S * S;
      const i = (y * size + x) * 4;
      const cov = a / 255;
      px[i] = cov ? Math.round(r / cov) : 0;
      px[i + 1] = cov ? Math.round(g / cov) : 0;
      px[i + 2] = cov ? Math.round(b / cov) : 0;
      px[i + 3] = Math.round(a / n);
    }
  return png(size, size, px);
}

const CRC = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(buf) {
  let c = -1;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(w, h, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const files = {
  'icon-192.png': render(192),
  'icon-512.png': render(512),
  'maskable-512.png': render(512, { maskable: true }),
  'apple-touch-icon.png': render(180, { maskable: true }),
  'favicon-32.png': render(32),
};
for (const [name, buf] of Object.entries(files)) writeFileSync(OUT + name, buf);
writeFileSync(
  OUT + 'icon.svg',
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="9" fill="#101B2D"/><path d="M9 11h14M9 16h9M9 21h14" stroke="#60A5FA" stroke-width="2.6" stroke-linecap="round"/><circle cx="23" cy="16" r="2.4" fill="#16A34A"/></svg>\n`,
);
console.log('icons written to', OUT, Object.keys(files).join(', '), 'icon.svg');
