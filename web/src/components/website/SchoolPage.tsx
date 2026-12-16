import { useEffect, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { clsx } from 'clsx';
import { Briefcase, CalendarDots, EnvelopeSimple, FacebookLogo, FilePdf, GraduationCap, HandHeart, InstagramLogo, LinkedinLogo, MapPin, Newspaper, Student, TiktokLogo, WhatsappLogo, XLogo, YoutubeLogo } from '@phosphor-icons/react';
import { ArrowRight, Lock, Phone } from '../icons';
import { EmptyState, Logo, Skeleton } from '../ui';
import { LanguageSwitch } from '../LanguageSwitch';
import { useSchoolT } from '../admissions/PublicShell';
import { useApi } from '../../lib/hooks';
import { fmtDate } from '../../lib/format';
import type { Key } from '../../lib/i18n';
import type { Opportunities, SchoolPageData } from './types';

/** /school/:slug — a free page for a school that has no website. Off until a leader turns it on. */
export function SchoolSitePage() {
  const { slug = '' } = useParams();
  const { data, loading, error } = useApi<SchoolPageData>(`/public/school/${encodeURIComponent(slug)}`);
  const t = useSchoolT(data?.school.type);
  useSeo(data, data ? describe(data, t) : '');
  if (loading && !data)
    return (
      <div className="mx-auto max-w-5xl space-y-4 p-4"><Skeleton className="h-48" /><Skeleton className="h-24" /><Skeleton className="h-40" /></div>
    );
  if (!data)
    return (
      <main className="flex min-h-screen flex-col items-center justify-center gap-6 bg-surface-sunken p-4">
        <div className="card w-full max-w-md"><EmptyState icon={<Lock />} title={t('site.missing')} description={error && /offline/i.test(error.message) ? error.message : t('site.missingBody')} /></div>
        <LanguageSwitch />
      </main>
    );
  return <SchoolPageView data={data} />;
}

type T = ReturnType<typeof useSchoolT>;
const facts = (d: SchoolPageData, t: T) =>
  [...d.school.sections.map((s) => t(`site.s.${s}` as Key)), d.school.dayBoarding && t(`site.${d.school.dayBoarding}`), d.school.learnerMix && t(`site.${d.school.learnerMix}`), d.school.ownership && t(`site.${d.school.ownership}`)].filter((x): x is string => !!x);
const describe = (d: SchoolPageData, t: T) => (d.page.about?.replace(/\s+/g, ' ').slice(0, 155) || [d.school.motto, d.school.region, ...facts(d, t)].filter(Boolean).join(' · ')).trim();

/** Title, description and sharing tags. Set after the page loads, so search engines that run scripts see them. */
function useSeo(data: SchoolPageData | null, description: string) {
  useEffect(() => {
    if (!data) return;
    const title = [data.school.name, data.school.region].filter(Boolean).join(', ');
    const was = document.title;
    document.title = title;
    const undo: (() => void)[] = [];
    const put = (tag: 'meta' | 'link', key: string, name: string, attr: string, value: string | null) => {
      if (!value) return;
      let el = document.head.querySelector(`${tag}[${key}="${name}"]`);
      const old = el?.getAttribute(attr) ?? null;
      if (!el) {
        el = document.createElement(tag);
        el.setAttribute(key, name);
        document.head.appendChild(el);
        undo.push(() => el!.remove());
      } else undo.push(() => old != null && el!.setAttribute(attr, old));
      el.setAttribute(attr, value);
    };
    const image = data.photos[0]?.url ?? data.school.logoUrl;
    put('meta', 'name', 'description', 'content', description);
    put('meta', 'name', 'theme-color', 'content', data.school.primaryColor);
    put('meta', 'property', 'og:title', 'content', title);
    put('meta', 'property', 'og:description', 'content', description);
    put('meta', 'property', 'og:type', 'content', 'website');
    put('meta', 'property', 'og:url', 'content', window.location.origin + window.location.pathname);
    put('meta', 'property', 'og:image', 'content', image ? new URL(image, window.location.origin).href : null);
    put('link', 'rel', 'canonical', 'href', window.location.origin + window.location.pathname);
    return () => {
      document.title = was;
      undo.forEach((f) => f());
    };
  }, [data, description]);
}

/** Also the live preview in settings: `preview` stops its links from leaving the editor. */
export function SchoolPageView({ data, preview }: { data: SchoolPageData; preview?: boolean }) {
  const { school, page } = data;
  const t = useSchoolT(school.type);
  const color = /^#[0-9a-f]{6}$/i.test(school.primaryColor) ? school.primaryColor : '#2563eb';
  // Built by another part of the app. If it is empty or does not answer, those boxes are simply not there.
  const more = useApi<Opportunities>(`/public/opportunities?school=${encodeURIComponent(school.slug)}`).data;
  const map = page.mapUrl ?? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([school.name, school.region, 'Kenya'].filter(Boolean).join(', '))}`;
  const phones = [school.phone, ...page.otherPhones].filter((x): x is string => !!x);
  const higher = ['tvet', 'college', 'university'].includes(school.type);
  const day = (a: string, b: string) => (a === b ? fmtDate(a, { weekday: 'short', day: 'numeric', month: 'short' }) : `${fmtDate(a)} – ${fmtDate(b, { day: 'numeric', month: 'short', year: 'numeric' })}`);
  const action = 'inline-flex min-h-12 items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold transition duration-300 ease-out active:scale-[0.99]';

  return (
    <div
      className={clsx('bg-surface-sunken text-ink', !preview && 'min-h-screen')}
      style={{ ['--school' as string]: color }}
      onClickCapture={preview ? (e) => (e.target as HTMLElement).closest('a') && e.preventDefault() : undefined}
    >
      <header className="text-white" style={{ background: color }}>
        <div className="mx-auto max-w-5xl px-4 pb-8 pt-8 sm:px-6 sm:pb-12 sm:pt-12">
          <div className="flex items-center gap-4">
            {school.logoUrl ? (
              <img src={school.logoUrl} alt="" width={80} height={80} className="h-16 w-16 shrink-0 rounded-2xl bg-white object-contain p-1.5 sm:h-20 sm:w-20" />
            ) : (
              <span className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl bg-white/15 sm:h-20 sm:w-20"><Student weight="fill" className="h-8 w-8" aria-hidden /></span>
            )}
            <div className="min-w-0">
              <h1 className="text-2xl font-semibold leading-tight tracking-tight text-white sm:text-3xl">{school.name}</h1>
              {school.motto && <p className="mt-1 text-sm text-white/90 sm:text-base">{school.motto}</p>}
            </div>
          </div>
          {(facts(data, t).length > 0 || school.region) && (
            <ul className="mt-5 flex flex-wrap gap-2 text-xs font-semibold">
              {[school.region, ...facts(data, t)].filter(Boolean).map((x) => <li key={x} className="rounded-full bg-white/15 px-3 py-1.5">{x}</li>)}
            </ul>
          )}
          <div className="mt-6 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
            {data.apply.open && (
              <Link to={`/apply/${school.slug}`} className={clsx(action, 'col-span-2 bg-white text-navy')}>
                {t('site.apply', { year: data.apply.year })} <ArrowRight className="h-4 w-4" />
              </Link>
            )}
            {school.phone && <a href={`tel:${school.phone}`} className={clsx(action, 'bg-white/15 text-white')}><Phone className="h-5 w-5" /> {t('site.call')}</a>}
            {page.whatsapp && <a href={`https://wa.me/${page.whatsapp.replace(/\D/g, '')}`} target="_blank" rel="noopener noreferrer" className={clsx(action, 'bg-white/15 text-white')}><WhatsappLogo className="h-5 w-5" /> {t('site.whatsapp')}</a>}
            <a href={map} target="_blank" rel="noopener noreferrer" className={clsx(action, 'bg-white/15 text-white')}><MapPin className="h-5 w-5" /> {t('site.map')}</a>
          </div>
          {data.apply.open && data.apply.closesOn && <p className="mt-2 text-xs text-white/90">{t('site.applyBy', { date: fmtDate(data.apply.closesOn, { day: 'numeric', month: 'long', year: 'numeric' }) })}</p>}
        </div>
      </header>

      <main id={preview ? undefined : 'main'} className="mx-auto grid max-w-5xl gap-4 px-4 py-5 sm:px-6 sm:py-8 lg:grid-cols-3 lg:items-start lg:gap-6">
        <div className="space-y-4 lg:col-span-2 lg:space-y-6">
          {data.photos.length > 0 && (
            <section aria-label={t('site.photos')} className="-mx-4 flex snap-x gap-3 overflow-x-auto px-4 pb-1 sm:mx-0 sm:px-0">
              {data.photos.map((p, i) => (
                <figure key={p.id} className={clsx('shrink-0 snap-center', data.photos.length === 1 ? 'w-full' : 'w-[82%] sm:w-[60%]')}>
                  <img src={p.url} alt={p.caption ?? ''} loading={i ? 'lazy' : undefined} className="aspect-[3/2] w-full rounded-2xl bg-navy/5 object-cover" />
                  {p.caption && <figcaption className="caption-5 mt-1.5 text-ink-soft">{p.caption}</figcaption>}
                </figure>
              ))}
            </section>
          )}
          {page.about && <Box title={t('site.about')}><p className="whitespace-pre-line break-words text-[15px] leading-relaxed text-ink-soft">{page.about}</p></Box>}
          {(page.mission || page.vision) && (
            <div className="grid gap-4 sm:grid-cols-2">
              {page.mission && <Box title={t('site.mission')}><p className="body-6 break-words text-ink-soft">{page.mission}</p></Box>}
              {page.vision && <Box title={t('site.vision')}><p className="body-6 break-words text-ink-soft">{page.vision}</p></Box>}
            </div>
          )}
          {data.news.length > 0 && (
            <Box title={t('site.news')} icon={<Newspaper />}>
              <div className="divide-y divide-surface-line">{data.news.map((n, i) => <News key={i} n={n} t={t} />)}</div>
            </Box>
          )}
          {!!more?.needs?.length && (
            <Box title={t('site.needs')} icon={<HandHeart />}>
              <ul className="divide-y divide-surface-line">
                {more.needs.slice(0, 5).map((n) => {
                  const left = Math.max(0, n.needed - n.received);
                  return <Line key={n.id} to={n.url} title={n.title} sub={[left > 0 && t('site.still', { n: left.toLocaleString(), unit: n.unit ?? '' }).replace(/\s+/g, ' '), n.deadline && t('site.by', { date: fmtDate(n.deadline) })].filter(Boolean).join(' · ')} />;
                })}
              </ul>
            </Box>
          )}
          {!!more?.jobs?.length && (
            <Box title={t('site.jobs')} icon={<Briefcase />}>
              <ul className="divide-y divide-surface-line">{more.jobs.slice(0, 5).map((j) => <Line key={j.id} to={j.url} title={j.title} sub={j.deadline ? t('site.by', { date: fmtDate(j.deadline) }) : ''} />)}</ul>
            </Box>
          )}
          {!!more?.offers?.length && (
            <Box title={t('site.offers')} icon={<GraduationCap />}>
              <ul className="divide-y divide-surface-line">{more.offers.slice(0, 5).map((o) => <Line key={o.id} to={o.url} title={o.title} sub={o.deadline ? t('site.by', { date: fmtDate(o.deadline) }) : ''} />)}</ul>
            </Box>
          )}
        </div>

        <div className="space-y-4 lg:space-y-6">
          {data.terms.length > 0 && (
            <Box title={t('site.terms')} icon={<CalendarDots />}>
              <ul className="divide-y divide-surface-line">{data.terms.map((x) => <When key={x.startsOn + x.name} title={x.name} date={day(x.startsOn, x.endsOn)} />)}</ul>
            </Box>
          )}
          {data.events.length > 0 && (
            <Box title={t('site.events')} icon={<CalendarDots />}>
              <ul className="divide-y divide-surface-line">{data.events.map((x, i) => <When key={i} title={x.title} date={[day(x.startsOn, x.endsOn), x.startsAt, x.location].filter(Boolean).join(', ')} />)}</ul>
            </Box>
          )}
          {page.feeLinks.length > 0 && (
            <Box title={t('site.fees')} icon={<FilePdf />}>
              <ul className="space-y-1">{page.feeLinks.map((f) => <li key={f.url}><a href={f.url} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex min-h-11 max-w-full items-center gap-2 break-words text-sm font-semibold hover:underline" style={{ color }}>{f.title}</a></li>)}</ul>
            </Box>
          )}
          {page.clubs.length > 0 && (
            <Box title={t('site.clubs')}><ul className="flex flex-wrap gap-1.5">{page.clubs.map((c) => <li key={c} className="rounded-full bg-navy/5 px-3 py-1.5 text-xs font-medium">{c}</li>)}</ul></Box>
          )}
          <Box title={t('site.contacts')}>
            <ul className="space-y-1 text-sm">
              {phones.map((p) => <li key={p}><a href={`tel:${p.replace(/[^\d+]/g, '')}`} className="inline-flex min-h-11 items-center gap-3 font-medium hover:underline"><Phone className="h-5 w-5 text-ink-faint" /> {p}</a></li>)}
              {school.email && <li><a href={`mailto:${school.email}`} className="inline-flex min-h-11 max-w-full items-center gap-3 font-medium hover:underline"><EnvelopeSimple className="h-5 w-5 shrink-0 text-ink-faint" /> <span className="min-w-0 break-all">{school.email}</span></a></li>}
              {page.postalAddress && <li className="flex min-h-11 items-center gap-3 text-ink-soft"><MapPin className="h-5 w-5 shrink-0 text-ink-faint" /> {page.postalAddress}</li>}
            </ul>
            <Socials links={page.socials} />
          </Box>
        </div>
      </main>
      <footer className="flex flex-col items-center gap-4 px-4 pb-10 text-xs text-ink-faint">
        <Link to="/login" className="inline-flex min-h-11 items-center text-sm font-semibold text-ink-soft hover:text-ink">{t(higher ? 'site.signInHigher' : 'site.signIn')}</Link>
        {!preview && <LanguageSwitch />}
        <Logo className="scale-75" />
      </footer>
    </div>
  );
}

function Box({ title, icon, children }: { title: string; icon?: ReactNode; children: ReactNode }) {
  return (
    <section className="card p-5">
      <h2 className="mb-3 flex items-center gap-2 text-base font-semibold">{icon && <span className="[&>svg]:h-5 [&>svg]:w-5" style={{ color: 'var(--school)' }} aria-hidden>{icon}</span>}{title}</h2>
      {children}
    </section>
  );
}
const When = ({ title, date }: { title: string; date: string }) => (
  <li className="py-2.5 first:pt-0 last:pb-0"><p className="body-5 break-words">{title}</p><p className="caption-5 mt-0.5 text-ink-soft">{date}</p></li>
);
function Line({ to, title, sub }: { to?: string; title: string; sub: string }) {
  const inside = (
    <>
      <span className="min-w-0 flex-1"><span className="body-5 block break-words">{title}</span>{sub && <span className="caption-5 mt-0.5 block text-ink-soft">{sub}</span>}</span>
      {to && <ArrowRight className="h-4 w-4 shrink-0 text-ink-faint" />}
    </>
  );
  // Only our own pages: anything else in the list is shown without a link.
  return <li>{to && /^\/(?!\/)/.test(to) ? <Link to={to} className="flex min-h-12 items-center gap-3 py-2 hover:underline">{inside}</Link> : <div className="flex min-h-12 items-center gap-3 py-2">{inside}</div>}</li>;
}
function News({ n, t }: { n: SchoolPageData['news'][number]; t: T }) {
  const [open, setOpen] = useState(false);
  const long = n.body.length > 220;
  return (
    <article className="py-3 first:pt-0 last:pb-0">
      <h3 className="body-4 break-words">{n.title}</h3>
      <p className="caption-5 text-ink-soft">{fmtDate(n.publishedAt, { day: 'numeric', month: 'long', year: 'numeric' })}</p>
      <p className="body-6 mt-1.5 whitespace-pre-line break-words text-ink-soft">{long && !open ? `${n.body.slice(0, 200).replace(/\s+\S*$/, '')}…` : n.body}</p>
      {long && <button type="button" onClick={() => setOpen(!open)} className="min-h-11 text-sm font-semibold" style={{ color: 'var(--school)' }}>{t(open ? 'site.less' : 'site.more')}</button>}
    </article>
  );
}
const ICONS: Record<string, [string, typeof FacebookLogo]> = { facebook: ['Facebook', FacebookLogo], instagram: ['Instagram', InstagramLogo], x: ['X', XLogo], youtube: ['YouTube', YoutubeLogo], tiktok: ['TikTok', TiktokLogo], linkedin: ['LinkedIn', LinkedinLogo] };
function Socials({ links }: { links: Record<string, string> }) {
  const list = Object.entries(links).filter(([k, url]) => ICONS[k] && /^https:\/\//.test(url));
  if (!list.length) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-1">
      {list.map(([k, url]) => {
        const [label, Icon] = ICONS[k];
        return <a key={k} href={url} target="_blank" rel="noopener noreferrer" aria-label={label} className="flex h-11 w-11 items-center justify-center rounded-xl text-ink-soft hover:bg-navy/5 hover:text-ink"><Icon className="h-6 w-6" /></a>;
      })}
    </div>
  );
}
