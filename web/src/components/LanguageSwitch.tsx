import { clsx } from 'clsx';
import { Globe } from '@phosphor-icons/react';
import { useLang, useT, type Lang } from '../lib/i18n';

const OPTIONS: { value: Lang; label: string }[] = [
  { value: 'en', label: 'English' },
  { value: 'sw', label: 'Kiswahili' },
];

/**
 * "English / Kiswahili". Each name is written in its own language, so it is findable whichever
 * language the page is in. `menu` sits inside the account menu; `pill` on the sign-in pages.
 */
export function LanguageSwitch({ variant = 'pill', className }: { variant?: 'menu' | 'pill'; className?: string }) {
  const { lang, setLang } = useLang();
  const t = useT();
  return (
    <div
      role="radiogroup"
      aria-label={`${t('lang.label')}: English / Kiswahili`}
      className={clsx(
        'flex items-center gap-1',
        variant === 'menu' ? 'px-3 py-2' : 'w-fit rounded-full bg-surface-sunken p-1 ring-1 ring-surface-line',
        className,
      )}
    >
      <Globe className={clsx('shrink-0 text-ink-soft', variant === 'menu' ? 'mr-1 h-4 w-4' : 'ml-1.5 mr-0.5 h-4 w-4')} aria-hidden />
      <div className={clsx('flex flex-1 gap-1', variant === 'menu' && 'rounded-lg bg-surface-sunken p-0.5')}>
        {OPTIONS.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={lang === o.value}
            lang={o.value}
            onClick={() => lang !== o.value && setLang(o.value)}
            className={clsx(
              'min-h-[32px] flex-1 rounded-full px-3 text-xs font-semibold transition duration-300 ease-out',
              variant === 'menu' && 'rounded-md',
              lang === o.value ? 'bg-white text-ink shadow-card' : 'text-ink-soft hover:text-ink',
            )}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}
