/** Makes a phone photo small enough to send on a slow connection: at most 1600 px and about 1.1 MB. */
const MAX_SIDE = 1600;
const MAX_URL = 1_500_000;

export class PhotoError extends Error {}

export function shrinkPhoto(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    const fail = () => {
      URL.revokeObjectURL(url);
      reject(new PhotoError('bad'));
    };
    img.onerror = fail;
    img.onload = () => {
      const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) return fail();
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      let q = 0.82;
      let out = canvas.toDataURL('image/jpeg', q);
      while (out.length > MAX_URL && q > 0.35) out = canvas.toDataURL('image/jpeg', (q -= 0.12));
      out.length > MAX_URL ? reject(new PhotoError('big')) : resolve(out);
    };
    img.src = url;
  });
}
