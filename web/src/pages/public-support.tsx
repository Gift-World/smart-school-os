import { useEffect, useState, type FormEvent } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { clsx } from 'clsx';
import { CheckCircle, EyeSlash, GraduationCap, HandHeart, MapPin } from '@phosphor-icons/react';
import { Alert, Button, Checkbox, EmptyState, Field, Input, Select, Skeleton } from '../components/ui';
import { PublicShell, SchoolButton, useSchoolT } from '../components/admissions/PublicShell';
import { amountText, Bad, DemoNote, Fact, Filters, KindIcon, KINDS, longDay, NeedProgress, OpenShell, pageUrl, PaySafely, ReportLink, shortDay, ShareButton, whoLine, type OpenSchool, type PublicNeed, type PublicOffer, type T } from '../components/opportunities/shared';
import { useApi } from '../lib/hooks';
import { api, ApiError, fieldError } from '../lib/api';
import { useT, type Key } from '../lib/i18n';

const enc = encodeURIComponent;
const useTitle = (title: string | undefined) => useEffect(() => { if (title) document.title = `${title} · Owlbrain`; }, [title]);
/** Waits for a pause in typing before asking the server. */
export function usePaused(v: string, ms = 350) {
  const [out, setOut] = useState(v);
  useEffect(() => { const t = setTimeout(() => setOut(v), ms); return () => clearTimeout(t); }, [v, ms]);
  return out;
}

// ═════════════ The list: /support
interface List { available: boolean; counties: string[]; needs: PublicNeed[]; offers: PublicOffer[] }
export function SupportListPage() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState('');
  const asked = usePaused(q.trim());
  const county = params.get('county') ?? '';
  const kind = params.get('kind') ?? '';
  const school = params.get('school') ?? '';
  const tab = params.get('show') === 'scholarships' ? 'offers' : 'needs';
  const set = (k: string, v: string) => setParams((p) => { v ? p.set(k, v) : p.delete(k); return p; }, { replace: true });
  const query = new URLSearchParams({ ...(county && { county }), ...(kind && tab === 'needs' && { kind }), ...(school && { school }), ...(asked && { q: asked }) });
  const { data, error, loading, reload } = useApi<List>(`/public/support?${query}`);
  useTitle(t('opp.s.title'));
  const rows = data ? (tab === 'needs' ? data.needs : data.offers) : [];
  const filtered = !!(county || (kind && tab === 'needs') || asked || school);
  const clear = () => { setQ(''); setParams(tab === 'offers' ? { show: 'scholarships' } : {}, { replace: true }); };
  return (
    <OpenShell title={t('opp.s.title')} intro={t('opp.s.intro')}>
      <Filters q={q} onQ={setQ} county={county} onCounty={(v) => set('county', v)} counties={data?.counties ?? []}>
        {tab === 'needs' && (
          <Select value={kind} onChange={(e) => set('kind', e.target.value)} aria-label={t('opp.kind')} className="min-h-11 sm:w-44">
            <option value="">{t('opp.allKinds')}</option>
            {KINDS.map((k) => <option key={k} value={k}>{t(`opp.k.${k}`)}</option>)}
          </Select>
        )}
      </Filters>
      <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl bg-navy/5 p-1 text-sm" role="tablist">
          {(['needs', 'offers'] as const).map((k) => (
            <button key={k} role="tab" aria-selected={tab === k} onClick={() => set('show', k === 'offers' ? 'scholarships' : '')} className={clsx('min-h-10 rounded-lg px-4 font-semibold transition duration-300 ease-out', tab === k ? 'bg-white text-ink shadow-card' : 'text-ink-soft hover:text-ink')}>{t(k === 'needs' ? 'opp.s.needs' : 'opp.s.offers')}</button>
          ))}
        </div>
        <Link to={`/support/give${school ? `?school=${enc(school)}` : ''}`} className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-brand hover:underline"><GraduationCap className="h-5 w-5" /> {t('opp.s.give')}</Link>
      </div>
      <div className="mt-4">
        {error ? (
          <div className="card"><EmptyState title={t('opp.cannotOpen')} description={error.message} action={<Button variant="secondary" onClick={reload}>{t('common.tryAgain')}</Button>} /></div>
        ) : loading && !data ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-56" />)}</div>
        ) : !data?.available ? (
          <div className="card"><EmptyState icon={<HandHeart />} title={t('opp.notReady')} description={t('opp.notReadyBody')} /></div>
        ) : !rows.length ? (
          <div className="card"><EmptyState icon={<HandHeart />} title={t('opp.s.empty')} description={t(filtered ? 'opp.s.noMatch' : 'opp.s.emptyBody')} action={filtered && <Button variant="secondary" onClick={clear}>{t('opp.showAll')}</Button>} /></div>
        ) : tab === 'needs' ? (
          <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{data.needs.map((n) => <li key={n.id}><NeedCard n={n} /></li>)}</ul>
        ) : (
          <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{data.offers.map((o) => <li key={o.id}><OfferCard o={o} /></li>)}</ul>
        )}
      </div>
    </OpenShell>
  );
}

const Where = ({ name, county }: { name?: string; county?: string | null }) => (
  <p className="caption-5 flex items-start gap-1 text-ink-soft"><MapPin className="mt-px h-3.5 w-3.5 shrink-0" /> <span>{name}{county && `, ${county}`}</span></p>
);
function NeedCard({ n }: { n: PublicNeed }) {
  const t = useSchoolT(n.schoolType) as T;
  return (
    <Link to={`/support/${n.id}`} className="card flex h-full flex-col p-5 transition duration-300 ease-out hover:-translate-y-0.5 hover:shadow-pop">
      <div className="flex items-start gap-3">
        <KindIcon kind={n.kind} />
        <div className="min-w-0">
          <p className="caption-4 text-brand">{t(`opp.k.${n.kind}` as Key)}</p>
          <h2 className="title-3 font-semibold leading-snug">{n.title}</h2>
        </div>
      </div>
      <p className="body-6 mt-3 text-ink-soft">{whoLine(t, n, n.schoolType)}</p>
      <div className="mt-auto pt-4"><NeedProgress {...n} t={t} compact /></div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-surface-line pt-3"><Where name={n.schoolName} county={n.county} />{n.deadline && <span className="caption-4 text-ink-soft">{t('opp.until', { date: shortDay(n.deadline) })}</span>}</div>
    </Link>
  );
}
function OfferCard({ o }: { o: PublicOffer }) {
  const t = useT();
  return (
    <Link to={`/support/offers/${o.id}`} className="card flex h-full flex-col p-5 transition duration-300 ease-out hover:-translate-y-0.5 hover:shadow-pop">
      <div className="flex items-start gap-3">
        <KindIcon kind="offer" />
        <div className="min-w-0"><h2 className="title-3 font-semibold leading-snug">{o.title}</h2><p className="caption-5 mt-0.5 text-ink-soft">{t('opp.o.by', { name: o.sponsorName })}</p></div>
      </div>
      <p className="body-5 mt-3">{o.value}</p>
      <p className="body-6 mt-1 line-clamp-3 text-ink-soft">{o.whoCanGet}</p>
      <div className="mt-auto flex flex-wrap items-center justify-between gap-x-3 gap-y-1 pt-4"><Where name={o.schoolName} county={o.county} />{o.deadline && <span className="caption-4 text-ink-soft">{t('opp.until', { date: shortDay(o.deadline) })}</span>}</div>
    </Link>
  );
}

const Loading = () => <PublicShell><div className="card space-y-3 p-5"><Skeleton className="h-8 w-2/3" /><Skeleton className="h-24" /><Skeleton className="h-12" /></div></PublicShell>;
export function Gone({ title, body, to, label }: { title: string; body?: string; to: string; label: string }) {
  return <PublicShell><div className="card"><EmptyState icon={<HandHeart />} title={title} description={body} action={<Link to={to}><Button variant="secondary">{label}</Button></Link>} /></div></PublicShell>;
}

// ═════════════ One need: /support/:id
interface NeedPage { need: PublicNeed & { open: boolean; met: boolean; thankYou: string | null }; school: OpenSchool; sponsors: { names: string[]; unnamed: number }; pay: { number: string; type: 'paybill' | 'till' } | null }
interface Pledged { reference: string; amount: number; unit: string; pay: { number: string; type: 'paybill' | 'till'; account: string | null } | null; name: string }
export function SupportNeedPage() {
  const { id = '' } = useParams();
  const { data, error, reload } = useApi<NeedPage>(`/public/support/${enc(id)}`);
  const t = useSchoolT(data?.school.type) as T;
  const [step, setStep] = useState<'read' | 'form'>('read');
  const [done, setDone] = useState<Pledged | null>(null);
  useTitle(data?.need.title);
  if (error) return <Gone title={t('opp.cannotOpen')} body={error.message} to="/support" label={t('opp.s.others')} />;
  if (!data) return <Loading />;
  const { need: n, school, sponsors } = data;
  const phone = school.phone;
  if (done) return <PledgeDone d={done} school={school} need={n} t={t} />;
  return (
    <PublicShell school={school} title={n.title} intro={`${t(`opp.k.${n.kind}` as Key)} · ${whoLine(t, n, school.type)}`}>
      <DemoNote show={school.demo} t={t} />
      <div className="space-y-4">
        <section className="card p-5">
          {step === 'read' ? (
            <>
              {n.story && <p className="body-3 whitespace-pre-line leading-relaxed">{n.story}</p>}
              <div className="mt-5"><NeedProgress {...n} t={t} /></div>
              {n.open && n.deadline && <p className="body-6 mt-4 text-ink-soft">{t('opp.until', { date: longDay(n.deadline) })}</p>}
              {n.met ? <div className="mt-5"><Alert tone="ok">{t('opp.met')}</Alert></div> : !n.open && <div className="mt-5"><Alert tone="warn">{t('opp.closed')}</Alert></div>}
              <div className="mt-5 grid gap-2">
                {n.open && <SchoolButton onClick={() => { setStep('form'); window.scrollTo({ top: 0, behavior: 'smooth' }); }}><HandHeart weight="fill" className="h-5 w-5" /> {t('opp.help')}</SchoolButton>}
                <ShareButton t={t} text={t('opp.shareText', { title: n.title, school: school.name, url: pageUrl(`/support/${n.id}`) })} />
              </div>
              {n.scope === 'learner' && <p className="caption-5 mt-4 flex items-start gap-2 text-ink-soft"><EyeSlash className="mt-px h-4 w-4 shrink-0" /> {t('opp.privacy')}</p>}
            </>
          ) : (
            <PledgeForm need={n} t={t} onBack={() => setStep('read')} onDone={setDone} onClosed={() => { setStep('read'); reload(); }} />
          )}
        </section>
        <PaySafely t={t} phone={phone} />
        {step === 'read' && (n.thankYou || sponsors.names.length > 0 || sponsors.unnamed > 0) && (
          <section className="card p-5">
            {n.thankYou && <><h2 className="title-3 font-semibold">{t('opp.thanks')}</h2><p className="body-3 mt-1 whitespace-pre-line text-ink-soft">{n.thankYou}</p></>}
            {(sponsors.names.length > 0 || sponsors.unnamed > 0) && (
              <div className={clsx(n.thankYou && 'mt-4 border-t border-surface-line pt-4')}>
                <h2 className="title-3 font-semibold">{t('opp.sponsors')}</h2>
                <p className="body-6 mt-1 text-ink-soft">{[sponsors.names.join(', '), sponsors.unnamed ? t('opp.unnamed', { count: sponsors.unnamed }) : ''].filter(Boolean).join('. ')}</p>
              </div>
            )}
          </section>
        )}
        <div className="text-center"><Link to="/support" className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:underline">{t('opp.s.others')}</Link><ReportLink kind="need" id={n.id} t={t} /></div>
      </div>
    </PublicShell>
  );
}

function PledgeForm({ need: n, t, onBack, onDone, onClosed }: { need: NeedPage['need']; t: T; onBack: () => void; onDone: (d: Pledged) => void; onClosed: () => void }) {
  const left = Math.max(0, n.needed - n.received);
  const [f, setF] = useState({ amount: '', name: '', phone: '', email: '', message: '', hideName: false, website: '' });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  const fe = (k: string) => fieldError(err, k);
  const money = n.unit === 'KES';
  const quick = [...new Set((money ? [500, 1000, 5000] : [1, 5, 10]).filter((x) => x < left))];
  const send = async (e: FormEvent) => {
    e.preventDefault();
    const m: Record<string, string[]> = {};
    const amount = Number(f.amount.replace(/,/g, ''));
    if (!amount || amount < 0) m.amount = [t('opp.e.amount')];
    if (f.name.trim().length < 2) m.name = [t('opp.e.name')];
    if (!f.phone.trim() && !f.email.trim()) m.phone = [t('opp.e.contact')];
    if (Object.keys(m).length) return setErr(new ApiError(422, t('opp.e.check'), m));
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post<Omit<Pledged, 'name'>>(`/public/support/${n.id}/pledge`, { ...f, amount });
      onDone({ ...r, name: f.name.trim() });
      window.scrollTo({ top: 0 });
    } catch (e2) {
      if (e2 instanceof ApiError && e2.status === 409) return onClosed();
      setErr(e2);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={send} noValidate className="space-y-5">
      <div className="flex items-center justify-between gap-3"><h2 className="heading-6">{t('opp.p.title')}</h2><button type="button" onClick={onBack} className="min-h-11 text-sm font-semibold text-ink-soft hover:text-ink">{t('common.back')}</button></div>
      {err instanceof Error && <Alert tone="bad">{err.message}</Alert>}
      <div>
        <Field label={money ? t('opp.p.amount') : t('opp.p.count', { unit: n.unit })} error={fe('amount')}><Input className="min-h-12 text-lg font-semibold" inputMode="numeric" autoComplete="off" value={f.amount} onChange={(e) => set({ amount: e.target.value.replace(/[^\d.,]/g, '') })} error={fe('amount')} /></Field>
        <div className="mt-2 flex flex-wrap gap-2">
          {quick.map((x) => <button key={x} type="button" onClick={() => set({ amount: String(x) })} className={clsx('min-h-11 rounded-full border px-4 text-sm font-semibold', f.amount === String(x) ? 'border-brand bg-brand-soft text-brand' : 'border-surface-line bg-white')}>{amountText(x, money ? 'KES' : '').trim()}</button>)}
          {left > 0 && <button type="button" onClick={() => set({ amount: String(left) })} className={clsx('min-h-11 rounded-full border px-4 text-sm font-semibold', f.amount === String(left) ? 'border-brand bg-brand-soft text-brand' : 'border-surface-line bg-white')}>{t('opp.p.all', { n: amountText(left, n.unit) })}</button>}
        </div>
      </div>
      <Field label={t('opp.p.name')} error={fe('name')} hint={t('opp.p.nameHint')}><Input className="min-h-12 text-base" autoComplete="name" maxLength={120} value={f.name} onChange={(e) => set({ name: e.target.value })} error={fe('name')} /></Field>
      <Field label={t('opp.p.phone')} error={fe('phone')}><Input className="min-h-12 text-base" type="tel" inputMode="tel" autoComplete="tel" placeholder="0712 345 678" value={f.phone} onChange={(e) => set({ phone: e.target.value })} error={fe('phone')} /></Field>
      <Field label={t('opp.p.email')} error={fe('email')}><Input className="min-h-12 text-base" type="email" autoComplete="email" value={f.email} onChange={(e) => set({ email: e.target.value })} error={fe('email')} /></Field>
      <Field label={t('opp.p.message')}><textarea className="input min-h-[4.5rem] py-2 text-base" maxLength={500} value={f.message} onChange={(e) => set({ message: e.target.value })} /></Field>
      <input type="text" tabIndex={-1} autoComplete="off" aria-hidden className="hidden" value={f.website} onChange={(e) => set({ website: e.target.value })} />
      <Checkbox label={t('opp.p.hide')} description={t('opp.p.private')} checked={f.hideName} onChange={(v) => set({ hideName: v })} />
      <SchoolButton type="submit" busy={busy}>{busy ? t('opp.p.sending') : t('opp.p.send')}</SchoolButton>
    </form>
  );
}

function PledgeDone({ d, school, need, t }: { d: Pledged; school: OpenSchool; need: PublicNeed; t: T }) {
  return (
    <PublicShell school={school}>
      <DemoNote show={school.demo} t={t} />
      <div className="card animate-rise p-6 text-center">
        <div className="mx-auto mb-4 inline-flex rounded-full bg-growth-soft p-4 text-growth"><HandHeart weight="duotone" className="h-9 w-9" /></div>
        <h1 className="heading-5">{t('opp.p.doneTitle', { name: d.name })}</h1>
        <p className="title-3 mt-2 font-semibold">{amountText(d.amount, d.unit)} · {need.title}</p>
        <p className="body-6 mt-2 text-ink-soft">{t('opp.p.doneBody', { school: school.name })}</p>
        <div className="mt-5 rounded-2xl border border-dashed border-surface-line bg-surface-sunken p-4"><p className="caption-3 text-ink-soft">{t('opp.p.ref')}</p><p className="mt-1 font-mono text-2xl font-bold tracking-wide">{d.reference}</p></div>
        {d.pay && <div className="mt-4 text-left"><Alert tone="brand">{t(d.pay.type === 'till' ? 'opp.p.payTill' : 'opp.p.payPaybill', { number: d.pay.number })}{d.pay.account && <> <strong>{t('opp.p.account', { account: d.pay.account })}</strong></>}</Alert></div>}
        <div className="mt-5"><ShareButton t={t} text={t('opp.shareText', { title: need.title, school: school.name, url: pageUrl(`/support/${need.id}`) })} /></div>
      </div>
      <div className="mt-4"><PaySafely t={t} phone={school.phone} /></div>
      <p className="mt-2 text-center"><Link to="/support" className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:underline">{t('opp.s.others')}</Link></p>
    </PublicShell>
  );
}

// ═════════════ One scholarship: /support/offers/:id
export function SupportOfferPage() {
  const { id = '' } = useParams();
  const { data, error } = useApi<{ offer: PublicOffer; school: OpenSchool }>(`/public/support/offers/${enc(id)}`);
  const t = useSchoolT(data?.school.type) as T;
  useTitle(data?.offer.title);
  if (error) return <Gone title={t('opp.cannotOpen')} body={error.message} to="/support?show=scholarships" label={t('opp.s.offers')} />;
  if (!data) return <Loading />;
  const { offer: o, school } = data;
  return (
    <PublicShell school={school} title={o.title} intro={t('opp.o.by', { name: o.sponsorName })} chips={<>{o.places && <span className="rounded-full bg-white/15 px-3 py-1">{t('opp.o.places', { count: o.places })}</span>}{o.deadline && <span className="rounded-full bg-white/15 px-3 py-1">{t('opp.until', { date: longDay(o.deadline) })}</span>}</>}>
      <DemoNote show={school.demo} t={t} />
      <div className="card p-5">
        <dl className="space-y-4">
          <Fact label={t('opp.o.value')}>{o.value}</Fact>
          <Fact label={t('opp.o.who')}>{o.whoCanGet}</Fact>
        </dl>
        {o.requirements.length > 0 && <Checks title={t('opp.o.need')} items={o.requirements} />}
        <div className="mt-5"><Alert tone="brand" title={t('opp.o.how')}>{t('opp.o.howBody', { school: school.name })}</Alert></div>
        <div className="mt-5"><ShareButton t={t} text={t('opp.shareText', { title: o.title, school: school.name, url: pageUrl(`/support/offers/${o.id}`) })} /></div>
      </div>
      <div className="mt-3 text-center"><Link to="/support?show=scholarships" className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:underline">{t('common.seeAll')}</Link><ReportLink kind="offer" id={o.id} t={t} /></div>
    </PublicShell>
  );
}
export const Checks = ({ title, items }: { title: string; items: string[] }) => (
  <div className="mt-5">
    <h2 className="caption-4 text-ink-soft">{title}</h2>
    <ul className="mt-2 space-y-2">{items.map((r) => <li key={r} className="body-5 flex items-start gap-2"><CheckCircle weight="fill" className="mt-0.5 h-4 w-4 shrink-0 text-growth" /> <span className="min-w-0 break-words">{r}</span></li>)}</ul>
  </div>
);

// ═════════════ A sponsor offers a scholarship through a school: /support/give
const GIVERS = ['person', 'company', 'church', 'ngo', 'alumni'] as const;
export function OfferSuggestPage() {
  const t = useT();
  const [params] = useSearchParams();
  const fixed = params.get('school') ?? '';
  const schools = useApi<{ name: string; slug: string; county: string | null }[]>('/public/support/schools');
  const [f, setF] = useState({ school: fixed, title: '', sponsorKind: 'person' as (typeof GIVERS)[number], sponsorName: '', value: '', whoCanGet: '', places: '', deadline: '', contactName: '', contactPhone: '', website: '' });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<OpenSchool | null>(null);
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  const fe = (k: string) => fieldError(err, k);
  useTitle(t('opp.o.suggest'));
  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!f.school) return setErr(new ApiError(422, t('opp.e.check'), { school: [t('opp.o.pick')] }));
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post<{ school: OpenSchool }>('/public/support/offers', { ...f, places: f.places ? Number(f.places) : null });
      setDone(r.school);
      window.scrollTo({ top: 0 });
    } catch (e2) {
      setErr(e2);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } finally {
      setBusy(false);
    }
  };
  const list = schools.data ?? [];
  return (
    <OpenShell title={t('opp.o.suggest')} intro={t('opp.o.suggestBody')}>
      <div className="mx-auto max-w-xl">
        {done ? (
          <div className="card p-6 text-center">
            <div className="mx-auto mb-4 inline-flex rounded-full bg-growth-soft p-4 text-growth"><GraduationCap weight="duotone" className="h-9 w-9" /></div>
            <h2 className="heading-5">{t('opp.o.sent', { school: done.name })}</h2>
            <p className="body-6 mt-2 text-ink-soft">{t('opp.o.sentBody')}</p>
            <div className="mt-5 text-left"><PaySafely t={t} phone={done.phone} /></div>
            <p className="mt-3"><Link to="/support" className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:underline">{t('opp.s.others')}</Link></p>
          </div>
        ) : schools.loading && !schools.data ? (
          <div className="card space-y-3 p-5"><Skeleton className="h-12" /><Skeleton className="h-12" /><Skeleton className="h-12" /></div>
        ) : !list.length && !fixed ? (
          <div className="card"><EmptyState icon={<GraduationCap />} title={t('opp.s.empty')} description={t('opp.o.noSchools')} action={<Link to="/support"><Button variant="secondary">{t('opp.s.others')}</Button></Link>} /></div>
        ) : (
          <form onSubmit={send} noValidate className="card space-y-5 p-5" style={{ ['--school' as string]: '#2563eb' }}>
            {err instanceof Error && <Alert tone="bad">{err.message}</Alert>}
            <Field label={t('opp.o.school')} error={fe('school')}>
              <Select className="min-h-12 text-base" value={f.school} onChange={(e) => set({ school: e.target.value })} error={fe('school')}>
                <option value="">{t('opp.o.pick')}</option>
                {fixed && !list.some((s) => s.slug === fixed) && <option value={fixed}>{fixed}</option>}
                {list.map((s) => <option key={s.slug} value={s.slug}>{s.name}{s.county ? `, ${s.county}` : ''}</option>)}
              </Select>
            </Field>
            <div>
              <span className="label">{t('opp.o.from')}</span>
              <div className="flex flex-wrap gap-2">{GIVERS.map((g) => <button key={g} type="button" aria-pressed={f.sponsorKind === g} onClick={() => set({ sponsorKind: g })} className={clsx('min-h-11 rounded-full border px-4 text-sm font-semibold', f.sponsorKind === g ? 'border-brand bg-brand-soft text-brand' : 'border-surface-line bg-white')}>{t(`opp.o.kind.${g}`)}</button>)}</div>
            </div>
            <Field label={t('opp.o.fromName')} error={fe('sponsorName')}><Input className="min-h-12 text-base" maxLength={120} value={f.sponsorName} onChange={(e) => set({ sponsorName: e.target.value })} error={fe('sponsorName')} /></Field>
            <Field label={t('opp.o.name')} error={fe('title')} hint={t('opp.o.nameHint')}><Input className="min-h-12 text-base" maxLength={120} value={f.title} onChange={(e) => set({ title: e.target.value })} error={fe('title')} /></Field>
            <Field label={t('opp.o.value')} error={fe('value')}><Input className="min-h-12 text-base" maxLength={160} value={f.value} onChange={(e) => set({ value: e.target.value })} error={fe('value')} /></Field>
            <div><Field label={t('opp.o.who')}><textarea className="input min-h-[4.5rem] py-2 text-base" maxLength={500} value={f.whoCanGet} onChange={(e) => set({ whoCanGet: e.target.value })} /></Field><Bad>{fe('whoCanGet')}</Bad></div>
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label={t('opp.o.placesQ')} error={fe('places')}><Input className="min-h-12 text-base" inputMode="numeric" value={f.places} onChange={(e) => set({ places: e.target.value.replace(/\D/g, '') })} error={fe('places')} /></Field>
              <Field label={t('opp.o.last')} error={fe('deadline')}><Input className="min-h-12 text-base" type="date" value={f.deadline} onChange={(e) => set({ deadline: e.target.value })} error={fe('deadline')} /></Field>
              <Field label={t('opp.o.contact')} error={fe('contactName')}><Input className="min-h-12 text-base" autoComplete="name" value={f.contactName} onChange={(e) => set({ contactName: e.target.value })} error={fe('contactName')} /></Field>
              <Field label={t('opp.o.contactPhone')} error={fe('contactPhone')}><Input className="min-h-12 text-base" type="tel" autoComplete="tel" placeholder="0712 345 678" value={f.contactPhone} onChange={(e) => set({ contactPhone: e.target.value })} error={fe('contactPhone')} /></Field>
            </div>
            <input type="text" tabIndex={-1} autoComplete="off" aria-hidden className="hidden" value={f.website} onChange={(e) => set({ website: e.target.value })} />
            <p className="caption-5 text-ink-soft">{t('opp.p.private')}</p>
            <SchoolButton type="submit" busy={busy}>{busy ? t('opp.p.sending') : t('opp.p.send')}</SchoolButton>
          </form>
        )}
      </div>
    </OpenShell>
  );
}
