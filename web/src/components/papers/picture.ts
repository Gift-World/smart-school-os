const MAX_SIDE = 1400;
const MAX_URL = 1_550_000; // letters in the data URL, a little under the server's limit

/** Makes a photo or drawing small enough to send and print: at most 1400 px, JPEG on white. */
export async function shrinkPicture(file: File): Promise<{ image: string; ratio: number }> {
  if (!file.type.startsWith('image/')) throw new Error('That file is not a picture. Choose a photo or a drawing.');
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('This picture could not be opened. Try another one.'));
      i.src = url;
    });
    const w0 = img.naturalWidth || 800; // some drawings (SVG) have no size of their own
    const h0 = img.naturalHeight || 600;
    const scale = Math.min(1, MAX_SIDE / Math.max(w0, h0));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w0 * scale));
    canvas.height = Math.max(1, Math.round(h0 * scale));
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    let quality = 0.85;
    let image = canvas.toDataURL('image/jpeg', quality);
    while (image.length > MAX_URL && quality > 0.4) image = canvas.toDataURL('image/jpeg', (quality -= 0.15));
    if (image.length > MAX_URL) throw new Error('That picture is too large. Try a smaller one.');
    return { image, ratio: Math.min(20, Math.max(0.05, Number((canvas.width / canvas.height).toFixed(3)))) };
  } finally {
    URL.revokeObjectURL(url);
  }
}
