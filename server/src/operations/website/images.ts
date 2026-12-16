import { HttpError } from '../../core/lib/http.js';

/** Pictures are judged by their first bytes, never by their name or what the sender says they are. SVG is never accepted: it can carry scripts. */
export type ImageMime = 'image/png' | 'image/jpeg' | 'image/webp';

export function sniffImage(b: Buffer): ImageMime | null {
  if (b.length < 24) return null;
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    const w = b.readUInt32BE(16), h = b.readUInt32BE(20);
    return w > 0 && h > 0 && w <= 6000 && h <= 6000 ? 'image/png' : null;
  }
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

const DATA_URL = /^data:image\/[a-z+.-]{2,12};base64,([A-Za-z0-9+/]+={0,2})$/;

/** A data URL the browser already resized → checked bytes. */
export function readImage(dataUrl: string, maxBytes: number, field = 'image'): { mime: ImageMime; base64: string } {
  const m = DATA_URL.exec(dataUrl);
  const bytes = m ? Buffer.from(m[1], 'base64') : null;
  const mime = bytes && sniffImage(bytes);
  if (!bytes || !mime) throw new HttpError(422, 'Use a PNG, JPG or WebP picture', { [field]: ['Use a PNG, JPG or WebP picture'] });
  if (bytes.length > maxBytes) throw new HttpError(422, 'That picture is too large. Try a smaller one.', { [field]: ['Too large'] });
  return { mime, base64: bytes.toString('base64') };
}
