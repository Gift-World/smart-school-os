import type { ReactNode } from 'react';
import { Student } from '@phosphor-icons/react';
import { Phone } from '../icons';
import { Logo } from '../ui';
import { LanguageSwitch } from '../LanguageSwitch';
import { useLang, useT, type Key, type Vars } from '../../lib/i18n';
import { termsFor } from '../../lib/terms';

export interface PublicSchool {
  name: string;
  slug: string;
  type: string;
  logoUrl: string | null;
  primaryColor: string;
  phone: string | null;
  motto?: string | null;
  email?: string | null;
}

/** Nobody is signed in here, so the words ("learner", "student", "grade") come from the school on the page. */
export function useSchoolT(type: string | undefined) {
  const t = useT();
  const { lang } = useLang();
  const words = termsFor(type, lang) as unknown as Vars;
  return (key: Key, vars?: Vars) => t(key, { ...words, ...vars });
}

/** The school's own header, for pages families open without signing in. */
export function PublicShell({ school, title, intro, chips, children }: { school?: PublicSchool; title?: ReactNode; intro?: ReactNode; chips?: ReactNode; children: ReactNode }) {
  const color = school?.primaryColor ?? '#2563eb';
  return (
    <div className="min-h-screen bg-surface-sunken" style={{ ['--school' as string]: color }}>
      <header className="text-white" style={{ background: color }}>
        <div className="mx-auto max-w-xl px-4 pb-16 pt-5">
          <div className="flex items-center gap-3">
            {school?.logoUrl ? (
              <img src={school.logoUrl} alt="" className="h-11 w-11 shrink-0 rounded-xl bg-white object-contain p-1" />
            ) : (
              <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-white/15"><Student weight="fill" className="h-6 w-6" /></span>
            )}
            <div className="min-w-0">
              <p className="text-base font-semibold leading-snug">{school?.name ?? ' '}</p>
              {school?.motto && <p className="truncate text-xs text-white/80">{school.motto}</p>}
            </div>
          </div>
          {title && (
            <div className="mt-6">
              <h1 className="heading-5 text-white">{title}</h1>
              {intro && <p className="body-6 mt-2 text-white/90">{intro}</p>}
              {chips && <div className="mt-3 flex flex-wrap gap-2 text-xs font-semibold">{chips}</div>}
            </div>
          )}
        </div>
      </header>
      <main id="main" className="mx-auto -mt-10 max-w-xl px-4 pb-10">{children}</main>
      <footer className="flex flex-col items-center gap-4 pb-10 text-xs text-ink-faint">
        {school?.phone && <a href={`tel:${school.phone}`} className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-ink-soft hover:text-ink"><Phone className="h-4 w-4" /> {school.phone}</a>}
        <LanguageSwitch />
        <Logo className="scale-75" />
      </footer>
    </div>
  );
}

/** Full-width button in the school's colour, easy to hit with a thumb. */
export function SchoolButton({ children, busy, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { busy?: boolean }) {
  return (
    <button {...rest} disabled={rest.disabled || busy} className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl px-4 text-base font-semibold text-white shadow-sm transition duration-300 ease-out active:scale-[0.99] disabled:opacity-60" style={{ background: 'var(--school)' }}>
      {children}
    </button>
  );
}
