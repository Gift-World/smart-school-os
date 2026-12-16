import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { clsx } from 'clsx';
import { CalendarCheck, DeviceMobile, HourglassMedium, MagnifyingGlass, SealCheck, Student, XCircle } from '@phosphor-icons/react';
import { ArrowLeft, CheckCircle2, RefreshCw } from '../icons';
import { Alert, EmptyState, Field, Input, Skeleton } from '../ui';
import { useApi } from '../../lib/hooks';
import { api, fieldError } from '../../lib/api';
import { fmtDate, fmtLongDate, fmtMoney, fmtTime } from '../../lib/format';
import type { Key } from '../../lib/i18n';
import { PublicShell, SchoolButton, useSchoolT, type PublicSchool } from './PublicShell';

/** /apply/:slug/status: how far an application is, and where the deposit is paid. Number and phone, no sign in. */
interface Result {
  reference: string; learner: string; level: string; programme: string | null; intakeYear: number;
  status: 'submitted' | 'reviewing' | 'interview_scheduled' | 'offered' | 'accepted' | 'enrolled' | 'waitlisted' | 'rejected' | 'withdrawn';
  interview: { at: string; location: string | null } | null;
  offer: { replyBy: string | null; expired: boolean } | null;
  deposit: { due: number; paid: number; waiting: boolean; byPhone: boolean; note: string | null; paybill: string | null; account: string } | null;
}
const LOOK: Record<string, { icon: JSX.Element; tone: string }> = {
  submitted: { icon: <HourglassMedium />, tone: 'bg-sky-soft text-brand' },
  reviewing: { icon: <MagnifyingGlass />, tone: 'bg-sky-soft text-brand' },
  interview_scheduled: { icon: <CalendarCheck />, tone: 'bg-amber-50 text-amber-700' },
  waitlisted: { icon: <HourglassMedium />, tone: 'bg-amber-50 text-amber-700' },
  offered: { icon: <SealCheck />, tone: 'bg-growth-soft text-growth' },
  ended: { icon: <HourglassMedium />, tone: 'bg-amber-50 text-amber-700' },
  accepted: { icon: <SealCheck />, tone: 'bg-growth-soft text-growth' },
  enrolled: { icon: <Student />, tone: 'bg-growth-soft text-growth' },
  rejected: { icon: <XCircle />, tone: 'bg-navy/5 text-ink-soft' },
  withdrawn: { icon: <XCircle />, tone: 'bg-navy/5 text-ink-soft' },
};

export function ApplyStatusPage() {
  const { slug = '' } = useParams();
  const enc = encodeURIComponent(slug);
  const from = useLocation().state as { reference?: string; phone?: string } | null;
  const info = useApi<{ school: PublicSchool }>(`/public/admissions/${enc}`);
  const school = info.data?.school;
  const t = useSchoolT(school?.type);
  const [who, setWho] = useState({ reference: from?.reference ?? new URLSearchParams(location.search).get('ref') ?? '', phone: from?.phone ?? '' });
  const [r, setR] = useState<Result | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const look = useCallback(async (w: { reference: string; phone: string }) => {
    setBusy(true);
    setErr(null);
    try {
      setR(await api.post<Result>(`/public/admissions/${enc}/status`, w));
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  }, [enc]);
  const started = useRef(false);
  useEffect(() => {
    if (started.current || !from?.reference || !from.phone) return; // straight from the finish screen
    started.current = true;
    void look({ reference: from.reference, phone: from.phone });
  }, [from, look]);

  if (info.error) return <PublicShell><div className="card"><EmptyState title={t('apply.cannotOpen')} description={info.error.message} /></div></PublicShell>;
  if (!school) return <PublicShell><div className="card space-y-3 p-5"><Skeleton className="h-8 w-2/3" /><Skeleton className="h-12" /><Skeleton className="h-12" /></div></PublicShell>;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void look(who);
  };

  if (!r)
    return (
      <PublicShell school={school} title={t('ast.title')} intro={t('ast.intro')}>
        <form onSubmit={submit} noValidate className="card space-y-4 p-4 sm:p-6">
          {err instanceof Error && <Alert tone="bad">{err.message}</Alert>}
          <Field label={t('ast.ref')}><Input className="min-h-12 font-mono text-base uppercase" placeholder="APP-2027-00001" autoCapitalize="characters" autoComplete="off" value={who.reference} onChange={(e) => setWho({ ...who, reference: e.target.value })} /></Field>
          <Field label={t('ast.phone')} error={fieldError(err, 'phone')}><Input className="min-h-12 text-base" type="tel" inputMode="tel" autoComplete="tel" placeholder="0712 345 678" value={who.phone} onChange={(e) => setWho({ ...who, phone: e.target.value })} /></Field>
          <SchoolButton type="submit" busy={busy} disabled={who.reference.trim().length < 4 || who.phone.replace(/\D/g, '').length < 9}>{t(busy ? 'ast.looking' : 'ast.look')}</SchoolButton>
          <Link to={`/apply/${slug}`} className="flex min-h-11 items-center justify-center gap-2 text-sm font-semibold text-ink-soft"><ArrowLeft className="h-4 w-4" /> {t('ast.toForm')}</Link>
        </form>
      </PublicShell>
    );

  const key = r.status === 'offered' && r.offer?.expired ? 'ended' : r.status;
  const d = r.deposit;
  const vars = { name: r.learner, grade: r.programme ?? r.level, year: r.intakeYear, school: school.name };
  return (
    <PublicShell school={school}>
      <div className="card p-5 sm:p-6">
        {err instanceof Error && <div className="mb-4"><Alert tone="bad">{err.message}</Alert></div>}
        <div className="flex items-start gap-4">
          <span className={clsx('inline-flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl [&>svg]:h-7 [&>svg]:w-7', LOOK[key].tone)}>{LOOK[key].icon}</span>
          <div className="min-w-0">
            <p className="caption-4 text-ink-soft">{r.learner} · {r.programme ?? r.level}, {r.intakeYear}</p>
            <h1 className="heading-6 mt-0.5">{t(`ast.${key}` as Key, vars)}</h1>
          </div>
        </div>
        <p className="body-6 mt-4 text-ink-soft">{t(`ast.${key}.body` as Key, vars)}</p>
        {r.interview && <p className="mt-3 rounded-xl bg-amber-50 p-3 text-sm font-semibold text-amber-900">{fmtDate(r.interview.at, { weekday: 'long', day: 'numeric', month: 'long' })}, {fmtTime(r.interview.at)}{r.interview.location ? ` · ${r.interview.location}` : ''}</p>}
        {r.offer?.replyBy && !r.offer.expired && !(d && d.paid > 0 && !d.due) && <p className="mt-3 rounded-xl bg-surface-sunken p-3 text-sm font-semibold">{t('ast.replyBy', { date: fmtLongDate(r.offer.replyBy) })}</p>}
        {d && d.paid > 0 && <p className="mt-3 flex items-center gap-2 rounded-xl bg-growth-soft p-3 text-sm font-semibold text-navy"><CheckCircle2 weight="fill" className="h-5 w-5 shrink-0 text-growth" /> {t(d.due ? 'ast.paidPart' : 'ast.paid', { amount: fmtMoney(d.paid) })}</p>}
        {d && d.due > 0 && <Deposit enc={enc} d={d} who={{ reference: r.reference, phone: who.phone }} t={t} onPaid={() => look({ reference: r.reference, phone: who.phone })} />}
        <div className="mt-5 flex items-center justify-between border-t border-surface-line pt-3">
          <span className="font-mono text-xs text-ink-faint">{r.reference}</span>
          <button onClick={() => look({ reference: r.reference, phone: who.phone })} disabled={busy} className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-brand disabled:opacity-60"><RefreshCw className={clsx('h-4 w-4', busy && 'animate-spin')} /> {t('ast.refresh')}</button>
        </div>
      </div>
      <button onClick={() => { setR(null); setErr(null); setWho({ reference: '', phone: '' }); }} className="mt-3 flex min-h-11 w-full items-center justify-center gap-2 text-sm font-semibold text-ink-soft"><ArrowLeft className="h-4 w-4" /> {t('ast.other')}</button>
    </PublicShell>
  );
}

function Deposit({ enc, d, who, t, onPaid }: { enc: string; d: NonNullable<Result['deposit']>; who: { reference: string; phone: string }; t: ReturnType<typeof useSchoolT>; onPaid: () => void }) {
  const [phone, setPhone] = useState(who.phone);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState<{ id: string; phone: string; since: number } | null>(null);
  const done = useRef(onPaid);
  done.current = onPaid;

  useEffect(() => {
    if (!wait) return;
    let stop = false;
    const timer = setInterval(async () => {
      if (Date.now() - wait.since > 120_000) {
        setWait(null);
        setErr(new Error(t('ast.slow')));
        return;
      }
      try {
        const p = await api.get<{ status: string; reason: string | null }>(`/public/admissions/${enc}/deposit/${wait.id}`);
        if (stop || p.status === 'pending') return;
        setWait(null);
        if (p.status === 'paid') done.current();
        else setErr(new Error(p.reason ?? t('ast.failed')));
      } catch {
        /* keep waiting: the connection may come back */
      }
    }, 3000);
    return () => {
      stop = true;
      clearInterval(timer);
    };
  }, [wait, enc]); // eslint-disable-line react-hooks/exhaustive-deps

  const pay = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post<{ id: string; phone: string }>(`/public/admissions/${enc}/deposit`, { ...who, payPhone: phone });
      setWait({ id: r.id, phone: r.phone, since: Date.now() });
    } catch (e2) {
      setErr(e2);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-4 rounded-2xl border border-surface-line p-4">
      <p className="title-3 font-semibold">{t('ast.hold', { amount: fmtMoney(d.due) })}</p>
      <p className="body-6 mt-1 text-ink-soft">{t('ast.holdBody')}</p>
      {err instanceof Error && !fieldError(err, 'payPhone') && <div className="mt-3"><Alert tone="bad">{err.message}</Alert></div>}
      {wait ? (
        <div className="mt-4 rounded-xl bg-surface-sunken p-4 text-center" role="status">
          <DeviceMobile className="mx-auto h-8 w-8 animate-pulse text-growth" />
          <p className="body-5 mt-2">{t('ast.pin', { phone: wait.phone })}</p>
        </div>
      ) : d.byPhone ? (
        <form onSubmit={pay} noValidate className="mt-4 space-y-3">
          <Field label={t('ast.mpesaPhone')} error={fieldError(err, 'payPhone')}><Input className="min-h-12 text-base" type="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} error={fieldError(err, 'payPhone')} /></Field>
          <SchoolButton type="submit" busy={busy}>{busy ? t('ast.asking') : t('ast.pay', { amount: fmtMoney(d.due) })}</SchoolButton>
        </form>
      ) : (
        d.paybill && (
          <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-xl bg-surface-sunken p-3 text-sm">
            <dt className="text-ink-soft">{t('ast.paybill')}</dt><dd className="font-mono font-semibold">{d.paybill}</dd>
            <dt className="text-ink-soft">{t('ast.account')}</dt><dd className="break-all font-mono font-semibold">{d.account}</dd>
          </dl>
        )
      )}
      {(d.note || (!d.byPhone && !d.paybill)) && <p className="body-6 mt-3 whitespace-pre-line text-ink-soft">{d.note ?? t('ast.office')}</p>}
    </div>
  );
}
