import { useRef, useState } from 'react';
import { ImageSquare, Trash, UploadSimple } from '@phosphor-icons/react';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { initials } from '../../lib/format';
import { Button } from '../ui';
import { shrinkLogoFile } from './images';

/**
 * The school's logo: see it, change it, remove it. It saves by itself (PUT /institution/logo), then
 * tells the page the new link, so there is no second Save to forget. Needs a signed-in school leader.
 */
export function LogoUpload({ value, name, onChange }: { value: string | null | undefined; name: string; onChange: (url: string | null) => void }) {
  const { refresh } = useAuth();
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<'save' | 'remove' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [broken, setBroken] = useState<string | null>(null);

  const run = async (kind: 'save' | 'remove', work: () => Promise<{ logoUrl: string | null }>) => {
    setBusy(kind);
    setError(null);
    try {
      const r = await work();
      onChange(r.logoUrl);
      void refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'We could not save the logo. Please try again.');
    } finally {
      setBusy(null);
    }
  };
  const pick = (f?: File) => {
    if (!f) return;
    if (f.size > 15_000_000) return setError('That picture is too large. Choose one under 15 MB.');
    void run('save', async () => api.put<{ logoUrl: string }>('/institution/logo', { image: await shrinkLogoFile(f) }));
  };
  const shown = value && broken !== value;
  return (
    <div>
      <div className="flex items-center gap-4">
        <div className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-surface-line bg-white">
          {shown ? (
            <img src={value} alt={`${name} logo`} className="h-full w-full object-contain p-1.5" onError={() => setBroken(value)} />
          ) : name.trim() ? (
            <span className="text-xl font-semibold text-ink-faint" aria-hidden>{initials(name)}</span>
          ) : (
            <ImageSquare className="h-7 w-7 text-ink-faint" aria-hidden />
          )}
        </div>
        <div className="min-w-0">
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" className="!h-11" loading={busy === 'save'} disabled={!!busy} onClick={() => file.current?.click()}>
              {busy !== 'save' && <UploadSimple className="h-4 w-4" />} {value ? 'Change logo' : 'Add logo'}
            </Button>
            {value && (
              <Button type="button" variant="ghost" className="!h-11" loading={busy === 'remove'} disabled={!!busy} onClick={() => void run('remove', () => api.del('/institution/logo'))}>
                {busy !== 'remove' && <Trash className="h-4 w-4" />} Remove
              </Button>
            )}
          </div>
          <p className="caption-5 mt-2 text-ink-soft">A clear photo of the badge also works.</p>
        </div>
      </div>
      {value && broken === value && <p className="caption-4 mt-2 text-warn">This logo is not opening. Please add it again.</p>}
      {error && <p role="alert" className="caption-4 mt-2 text-bad">{error}</p>}
      <input ref={file} type="file" accept="image/*" aria-label="Choose a logo" className="hidden" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
    </div>
  );
}
