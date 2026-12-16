import { useEffect, useRef, useState } from 'react';
import { Camera, UploadSimple, Trash } from '@phosphor-icons/react';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { tr, useT } from '../lib/i18n';
import { faceSvg, faceUrl } from '../lib/face';
import { Avatar, Button, Modal, useToast } from './ui';

const SIZE = 320;

/** Square-crop and shrink any image to a small JPEG data URL (about 20–40 KB). */
function toDataUrl(source: CanvasImageSource, w: number, h: number, mirror = false): string {
  const side = Math.min(w, h);
  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext('2d')!;
  if (mirror) {
    ctx.translate(SIZE, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(source, (w - side) / 2, (h - side) / 2, side, side, 0, 0, SIZE, SIZE);
  return canvas.toDataURL('image/jpeg', 0.85);
}

function loadFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      resolve(toDataUrl(img, img.naturalWidth, img.naturalHeight));
      URL.revokeObjectURL(url);
    };
    img.onerror = () => reject(new Error(tr('photo.badFile')));
    img.src = url;
  });
}

/** A drawn picture as a JPEG, so it is saved and shown exactly like a photo. */
function drawn(seed: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(toDataUrl(img, SIZE, SIZE));
    img.onerror = () => reject(new Error(tr('photo.badFile')));
    img.src = `data:image/svg+xml,${encodeURIComponent(faceSvg(seed, SIZE))}`;
  });
}
const DRAWN = ['owl-1', 'owl-2', 'owl-3', 'owl-5', 'owl-6', 'owl-8', 'owl-9', 'owl-11', 'owl-12', 'owl-14'];

/** The signed-in person's photo with a "Change photo" action: take one with the camera or upload. */
export function ProfilePhoto({ size = 64 }: { size?: number }) {
  const { me, refresh } = useAuth();
  const toast = useToast();
  const t = useT();
  const [open, setOpen] = useState(false);
  if (!me?.user) return null;
  const photoUrl = me.user.photoUrl;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="group relative shrink-0 self-start rounded-full" aria-label={t('photo.change')}>
        <Avatar art name={me.user.fullName} src={photoUrl} size={size} />
        <span className="absolute -bottom-0.5 -right-0.5 flex h-7 w-7 items-center justify-center rounded-full border-2 border-white bg-brand text-white shadow-card transition duration-300 ease-out group-hover:scale-105">
          <Camera className="h-3.5 w-3.5" weight="bold" aria-hidden />
        </span>
      </button>
      <PhotoModal
        open={open}
        hasPhoto={!!photoUrl}
        onClose={() => setOpen(false)}
        onSaved={async (msg) => {
          await refresh();
          setOpen(false);
          toast(t(msg === 'removed' ? 'photo.removed' : 'photo.updated'), 'ok');
        }}
      />
    </>
  );
}

function PhotoModal({ open, hasPhoto, onClose, onSaved }: { open: boolean; hasPhoto: boolean; onClose: () => void; onSaved: (msg: string) => Promise<void> }) {
  const t = useT();
  const [mode, setMode] = useState<'choose' | 'camera'>('choose');
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const stopCamera = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  };
  useEffect(() => {
    if (!open) {
      stopCamera();
      setMode('choose');
      setPreview(null);
      setError(null);
    }
    return stopCamera;
  }, [open]);

  const startCamera = async () => {
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      fileRef.current?.click(); // phones without camera access in the browser: the picker offers the camera
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 720 }, height: { ideal: 720 } }, audio: false });
      streamRef.current = stream;
      setMode('camera');
      setPreview(null);
      requestAnimationFrame(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => undefined);
        }
      });
    } catch {
      setError(t('photo.noCamera'));
    }
  };

  const capture = () => {
    const v = videoRef.current;
    if (!v || !v.videoWidth) return;
    setPreview(toDataUrl(v, v.videoWidth, v.videoHeight, true));
    stopCamera();
    setMode('choose');
  };

  const onFile = async (file?: File) => {
    if (!file) return;
    setError(null);
    try {
      setPreview(await loadFile(file));
    } catch (e: any) {
      setError(e.message);
    }
  };

  const save = async () => {
    if (!preview) return;
    setBusy(true);
    try {
      await api.put('/me/photo', { photo: preview });
      await onSaved('updated');
    } catch (e: any) {
      setError(e.message ?? 'Could not save the photo');
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await api.del('/me/photo');
      await onSaved('removed');
    } catch (e: any) {
      setError(e.message ?? 'Could not remove the photo');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title={t('photo.title')}>
      <div className="space-y-4">
        <div className="mx-auto aspect-square w-full max-w-[16rem] overflow-hidden rounded-full bg-surface-sunken">
          {mode === 'camera' ? (
            <video ref={videoRef} playsInline muted className="h-full w-full -scale-x-100 object-cover" />
          ) : preview ? (
            <img src={preview} alt="New profile photo" className="h-full w-full object-cover" />
          ) : (
            <div className="flex h-full items-center justify-center text-ink-faint">
              <Camera className="h-12 w-12" aria-hidden />
            </div>
          )}
        </div>
        {error && <p className="caption-4 text-center text-bad">{error}</p>}
        <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ''; }} />
        {mode === 'camera' ? (
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button className="sm:flex-1" onClick={capture}><Camera className="h-4 w-4" /> {t('photo.capture')}</Button>
            <Button className="sm:flex-1" variant="secondary" onClick={() => { stopCamera(); setMode('choose'); }}>{t('photo.cancel')}</Button>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {preview && <Button onClick={save} disabled={busy}>{busy ? t('photo.saving') : t('photo.use')}</Button>}
            <div className="flex flex-col gap-2 sm:flex-row">
              <Button className="sm:flex-1" variant="secondary" onClick={startCamera}><Camera className="h-4 w-4" /> {preview ? t('photo.retake') : t('photo.take')}</Button>
              <Button className="sm:flex-1" variant="secondary" onClick={() => fileRef.current?.click()}><UploadSimple className="h-4 w-4" /> {t('photo.upload')}</Button>
            </div>
            <p className="caption-4 pt-2 text-center text-ink-soft">{t('photo.orPick')}</p>
            <div className="mx-auto grid grid-cols-5 gap-2">
              {DRAWN.map((s, i) => (
                <button key={s} type="button" aria-label={`${t('photo.orPick')} ${i + 1}`} onClick={() => { setError(null); drawn(s).then(setPreview, (e) => setError(e.message)); }} className="rounded-full transition duration-200 hover:scale-105">
                  <img src={faceUrl(s)} alt="" width={48} height={48} className="h-12 w-12 rounded-full" />
                </button>
              ))}
            </div>
            {hasPhoto && !preview && (
              <button type="button" onClick={remove} disabled={busy} className="caption-4 mx-auto inline-flex items-center gap-1 text-ink-soft hover:text-bad">
                <Trash className="h-3.5 w-3.5" /> {t('photo.remove')}
              </button>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
