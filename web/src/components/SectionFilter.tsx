import { clsx } from 'clsx';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../lib/auth';
import { useT, type Key } from '../lib/i18n';

/** In a school with more than one section: the whole school, or one part of it. Kept in the address, so it can be shared. */
export function useSection() {
  const { me } = useAuth();
  const [params, setParams] = useSearchParams();
  const all = me?.institution?.sections ?? [];
  const value = all.includes(params.get('section') ?? '') ? params.get('section')! : '';
  // A class chosen in one section would hide everything in another, so it is cleared on a change.
  const set = (v: string) => setParams(Object.fromEntries([...params].filter(([k]) => k !== 'section' && k !== 'classId').concat(v ? [['section', v]] : [])), { replace: true });
  return { all, value, set };
}

export function SectionFilter({ s }: { s: ReturnType<typeof useSection> }) {
  const t = useT();
  if (s.all.length < 2) return null;
  return (
    <div className="mb-4 flex gap-2 overflow-x-auto pb-1" role="group" aria-label={t('sec.all')}>
      {['', ...s.all].map((k) => (
        <button key={k} type="button" aria-pressed={s.value === k} onClick={() => s.set(k)} className={clsx('body-5 h-9 shrink-0 rounded-full px-4 transition duration-300 ease-out', s.value === k ? 'bg-brand text-white' : 'bg-white text-ink-soft shadow-card hover:text-ink')}>
          {k ? t(`sec.${k}` as Key) : t('sec.all')}
        </button>
      ))}
    </div>
  );
}
