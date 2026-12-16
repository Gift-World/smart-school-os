import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { clsx } from 'clsx';
import { Briefcase, Confetti, FilePdf, FilePlus, Image as ImageIcon, MapPin, ShieldWarning, Trash } from '@phosphor-icons/react';
import { Alert, Button, Checkbox, EmptyState, Field, Input, Skeleton } from '../components/ui';
import { PublicShell, SchoolButton, useSchoolT } from '../components/admissions/PublicShell';
import { shrinkPhoto, PhotoError } from '../components/admissions/photo';
import { Bad, DemoNote, Fact, Filters, KindIcon, longDay, OpenShell, pageUrl, ReportLink, ShareButton, shortDay, type OpenSchool, type PublicJob, type T } from '../components/opportunities/shared';
import { Checks, Gone, usePaused } from './public-support';
import { useApi } from '../lib/hooks';
import { api, ApiError, fieldError } from '../lib/api';
import { useT, type Key } from '../lib/i18n';

const enc = encodeURIComponent;
const typeKey = (x: string) => `opp.j.t.${x}` as Key;

const NeverPay = ({ t }: { t: T }) => (
  <div className="flex gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900"><ShieldWarning weight="fill" className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" /><p>{t('opp.j.never')}</p></div>
);

// ═════════════ The list: /jobs
export function JobsListPage() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState('');
  const asked = usePaused(q.trim());
  const county = params.get('county') ?? '';
  const kind = params.get('kind') ?? '';
  const school = params.get('school') ?? '';
  const set = (k: string, v: string) => setParams((p) => { v ? p.set(k, v) : p.delete(k); return p; }, { replace: true });
  const { data, error, loading, reload } = useApi<{ available: boolean; counties: string[]; jobs: PublicJob[] }>(`/public/jobs?${new URLSearchParams({ ...(county && { county }), ...(kind && { kind }), ...(school && { school }), ...(asked && { q: asked }) })}`);
  useEffect(() => { document.title = `${t('opp.j.title')} · Owlbrain`; }, [t]);
  const filtered = !!(county || kind || asked || school);
  return (
    <OpenShell title={t('opp.j.title')} intro={t('opp.j.intro')}>
      <Filters q={q} onQ={setQ} county={county} onCounty={(v) => set('county', v)} counties={data?.counties ?? []} />
      <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl bg-navy/5 p-1 text-sm" role="tablist">
          {([['', 'opp.j.all'], ['teaching', 'opp.j.teaching'], ['other', 'opp.j.other']] as [string, Key][]).map(([k, label]) => (
            <button key={k} role="tab" aria-selected={kind === k} onClick={() => set('kind', k)} className={clsx('min-h-10 rounded-lg px-3 font-semibold transition duration-300 ease-out sm:px-4', kind === k ? 'bg-white text-ink shadow-card' : 'text-ink-soft hover:text-ink')}>{t(label)}</button>
          ))}
        </div>
        <Link to="/jobs/status" className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:underline">{t('opp.j.check')}</Link>
      </div>
      <div className="mt-4 space-y-4">
        {error ? (
          <div className="card"><EmptyState title={t('opp.cannotOpen')} description={error.message} action={<Button variant="secondary" onClick={reload}>{t('common.tryAgain')}</Button>} /></div>
        ) : loading && !data ? (
          <div className="grid gap-4 md:grid-cols-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-32" />)}</div>
        ) : !data?.available ? (
          <div className="card"><EmptyState icon={<Briefcase />} title={t('opp.notReady')} description={t('opp.notReadyBody')} /></div>
        ) : !data.jobs.length ? (
          <div className="card"><EmptyState icon={<Briefcase />} title={t('opp.j.empty')} description={t(filtered ? 'opp.s.noMatch' : 'opp.j.emptyBody')} action={filtered && <Button variant="secondary" onClick={() => { setQ(''); setParams({}, { replace: true }); }}>{t('opp.showAll')}</Button>} /></div>
        ) : (
          <ul className="grid gap-4 md:grid-cols-2">
            {data.jobs.map((j) => (
              <li key={j.id}>
                <Link to={`/jobs/${j.id}`} className="card flex h-full gap-3 p-5 transition duration-300 ease-out hover:-translate-y-0.5 hover:shadow-pop">
                  <KindIcon kind="job" />
                  <div className="min-w-0 flex-1">
                    <h2 className="title-3 font-semibold leading-snug">{j.title}</h2>
                    <p className="body-6 mt-1 text-ink-soft">{t(typeKey(j.employmentType))}{j.pay && ` · ${j.pay}`}</p>
                    <p className="caption-5 mt-2 flex items-start gap-1 text-ink-soft"><MapPin className="mt-px h-3.5 w-3.5 shrink-0" /> <span>{j.schoolName}{j.county && `, ${j.county}`}</span></p>
                    {j.deadline && <p className="caption-4 mt-1 text-ink-soft">{t('opp.until', { date: shortDay(j.deadline) })}</p>}
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
        <NeverPay t={t} />
      </div>
    </OpenShell>
  );
}

// ═════════════ One job: /jobs/:id
interface JobData { job: PublicJob & { about: string; requirements: string[]; askTsc: boolean; open: boolean }; school: OpenSchool; keepMonths: number }
export function JobPage() {
  const { id = '' } = useParams();
  const { data, error } = useApi<JobData>(`/public/jobs/${enc(id)}`);
  const t = useSchoolT(data?.school.type) as T;
  const [applying, setApplying] = useState(false);
  const [sent, setSent] = useState<{ reference: string; phone: string } | null>(null);
  useEffect(() => { if (data) document.title = `${data.job.title} · ${data.school.name}`; }, [data]);
  if (error) return <Gone title={t('opp.cannotOpen')} body={error.message} to="/jobs" label={t('opp.j.others')} />;
  if (!data) return <PublicShell><div className="card space-y-3 p-5"><Skeleton className="h-8 w-2/3" /><Skeleton className="h-24" /><Skeleton className="h-12" /></div></PublicShell>;
  const { job: j, school } = data;
  const share = <ShareButton t={t} text={t('opp.j.shareText', { title: j.title, school: school.name, url: pageUrl(`/jobs/${j.id}`) })} />;
  if (sent)
    return (
      <PublicShell school={school}>
        <DemoNote show={school.demo} t={t} />
        <div className="card animate-rise p-6 text-center">
          <div className="mx-auto mb-4 inline-flex rounded-full bg-growth-soft p-4 text-growth"><Confetti weight="duotone" className="h-9 w-9" /></div>
          <h1 className="heading-5">{t('opp.a.done')}</h1>
          <p className="body-6 mt-2 text-ink-soft">{t('opp.a.doneBody', { school: school.name })}</p>
          <div className="mt-5 rounded-2xl border border-dashed border-surface-line bg-surface-sunken p-4"><p className="caption-3 text-ink-soft">{t('opp.p.ref')}</p><p className="mt-1 font-mono text-2xl font-bold tracking-wide">{sent.reference}</p></div>
          <div className="mt-5 grid gap-2">
            <Link to="/jobs/status" state={sent} className="inline-flex min-h-12 items-center justify-center rounded-xl px-4 text-sm font-semibold text-white" style={{ background: 'var(--school)' }}>{t('opp.j.check')}</Link>
            <Link to="/jobs" className="inline-flex min-h-12 items-center justify-center rounded-xl border border-surface-line bg-white px-4 text-sm font-semibold">{t('opp.j.others')}</Link>
          </div>
        </div>
        <div className="mt-4"><NeverPay t={t} /></div>
      </PublicShell>
    );
  return (
    <PublicShell
      school={school}
      title={j.title}
      intro={[t(typeKey(j.employmentType)), j.subjects.join(', '), school.region].filter(Boolean).join(' · ')}
      chips={j.open && j.deadline && !applying ? <span className="rounded-full bg-white/15 px-3 py-1">{t('opp.until', { date: longDay(j.deadline) })}</span> : undefined}
    >
      <DemoNote show={school.demo} t={t} />
      {applying ? (
        <ApplyForm data={data} t={t} onBack={() => setApplying(false)} onSent={setSent} />
      ) : (
        <div className="space-y-4">
          <section className="card p-5">
            {!j.open && <div className="mb-4"><Alert tone="warn" title={t('opp.j.closed')}>{t('opp.j.closedBody')}</Alert></div>}
            <dl className="space-y-4">
              {j.about && <Fact label={t('opp.j.about')}>{j.about}</Fact>}
              {(j.pay || j.startsOn || j.deadline) && (
                <div className="grid grid-cols-2 gap-4">
                  {j.pay && <Fact label={t('opp.j.pay')}>{j.pay}</Fact>}
                  {j.startsOn && <Fact label={t('opp.j.start')}>{longDay(j.startsOn)}</Fact>}
                  {j.deadline && <Fact label={t('opp.j.last')}>{longDay(j.deadline)}</Fact>}
                </div>
              )}
            </dl>
            {j.places > 1 && <p className="body-5 mt-4">{t('opp.j.places', { count: j.places })}</p>}
            {j.requirements.length > 0 && <Checks title={t('opp.j.req')} items={j.requirements} />}
            <div className="mt-6 grid gap-2">
              {j.open && <SchoolButton onClick={() => { setApplying(true); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>{t('opp.j.apply')}</SchoolButton>}
              {share}
            </div>
          </section>
          <NeverPay t={t} />
          <div className="text-center"><Link to="/jobs" className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:underline">{t('opp.j.others')}</Link><ReportLink kind="job" id={j.id} t={t} /></div>
        </div>
      )}
    </PublicShell>
  );
}

const secret = () => Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, '0')).join('');
const readFile = (f: File) => new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => no(new PhotoError('bad')); r.readAsDataURL(f); });
const MAX_FILES = 4;

function ApplyForm({ data, t, onBack, onSent }: { data: JobData; t: T; onBack: () => void; onSent: (s: { reference: string; phone: string }) => void }) {
  const { job: j } = data;
  const [f, setF] = useState({ name: '', phone: '', email: '', tscNo: '', note: '', meets: [] as string[], agree: false, website: '' });
  const [files, setFiles] = useState<{ id: string; name: string; pdf: boolean }[]>([]);
  const [adding, setAdding] = useState(false);
  const [fileErr, setFileErr] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const draft = useRef(secret());
  const pick = useRef<HTMLInputElement>(null);
  const top = useRef<HTMLFormElement>(null);
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  const fe = (k: string) => fieldError(err, k);

  const add = async (list: FileList | null) => {
    if (!list?.length) return;
    setAdding(true);
    setFileErr('');
    try {
      for (const file of Array.from(list).slice(0, MAX_FILES - files.length)) {
        const pdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
        if (pdf && file.size > 3_000_000) throw new PhotoError('big');
        const body = pdf ? (await readFile(file)).replace(/^data:[^;,]*/, 'data:application/pdf') : await shrinkPhoto(file);
        const name = file.name.slice(-120);
        const r = await api.post<{ id: string }>(`/public/jobs/${j.id}/files`, { draft: draft.current, name, file: body });
        setFiles((x) => [...x, { id: r.id, name, pdf }]);
      }
    } catch (e) {
      setFileErr(e instanceof PhotoError ? t(e.message === 'big' ? 'opp.a.tooBig' : 'opp.a.badFile') : (e as Error).message);
    } finally {
      setAdding(false);
      if (pick.current) pick.current.value = '';
    }
  };
  const remove = async (id: string) => {
    try {
      await api.post(`/public/jobs/files/${id}/remove`, { draft: draft.current });
      setFiles((x) => x.filter((y) => y.id !== id));
    } catch (e) {
      setFileErr((e as Error).message);
    }
  };
  const fail = (e: unknown) => {
    setErr(e);
    requestAnimationFrame(() => top.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };
  const send = async (e: FormEvent) => {
    e.preventDefault();
    const m: Record<string, string[]> = {};
    if (f.name.trim().length < 3) m.name = [t('opp.e.name')];
    if (f.phone.replace(/\D/g, '').length < 9) m.phone = [t('opp.e.contact')];
    if (!f.agree) m.agree = [t('opp.a.e.agree')];
    if (Object.keys(m).length) return fail(new ApiError(422, t('opp.e.check'), m));
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post<{ reference: string }>(`/public/jobs/${j.id}/apply`, { ...f, draft: files.length ? draft.current : undefined });
      onSent({ reference: r.reference, phone: f.phone });
      window.scrollTo({ top: 0 });
    } catch (e2) {
      fail(e2);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form ref={top} onSubmit={send} noValidate className="card scroll-mt-4 space-y-5 p-5">
      <div className="flex items-center justify-between gap-3"><h2 className="heading-6">{t('opp.a.title')}</h2><button type="button" onClick={onBack} className="min-h-11 shrink-0 text-sm font-semibold text-ink-soft hover:text-ink">{t('common.back')}</button></div>
      {err instanceof Error && <Alert tone="bad">{err.message}</Alert>}
      <Field label={t('opp.a.name')} error={fe('name')}><Input className="min-h-12 text-base" autoComplete="name" autoCapitalize="words" maxLength={120} value={f.name} onChange={(e) => set({ name: e.target.value })} error={fe('name')} /></Field>
      <Field label={t('opp.a.phone')} error={fe('phone')}><Input className="min-h-12 text-base" type="tel" inputMode="tel" autoComplete="tel" placeholder="0712 345 678" value={f.phone} onChange={(e) => set({ phone: e.target.value })} error={fe('phone')} /></Field>
      <Field label={t('opp.a.email')} error={fe('email')}><Input className="min-h-12 text-base" type="email" autoComplete="email" value={f.email} onChange={(e) => set({ email: e.target.value })} error={fe('email')} /></Field>
      {j.askTsc && <Field label={t('opp.a.tsc')} error={fe('tscNo')}><Input className="min-h-12 text-base" maxLength={20} value={f.tscNo} onChange={(e) => set({ tscNo: e.target.value })} /></Field>}
      {j.requirements.length > 0 && (
        <div>
          <span className="label">{t('opp.a.tick')}</span>
          <div className="rounded-xl border border-surface-line p-1">{j.requirements.map((r) => <Checkbox key={r} label={r} checked={f.meets.includes(r)} onChange={(v) => set({ meets: v ? [...f.meets, r] : f.meets.filter((x) => x !== r) })} />)}</div>
        </div>
      )}
      <Field label={t('opp.a.note')}><textarea className="input min-h-[5rem] py-2 text-base" maxLength={800} value={f.note} onChange={(e) => set({ note: e.target.value })} /></Field>
      <div>
        <span className="label">{t('opp.a.papers')}</span>
        {files.length > 0 && (
          <ul className="mb-2 space-y-2">
            {files.map((x) => (
              <li key={x.id} className="flex items-center gap-3 rounded-xl border border-surface-line py-1 pl-3 pr-1">
                {x.pdf ? <FilePdf className="h-5 w-5 shrink-0 text-bad" /> : <ImageIcon className="h-5 w-5 shrink-0 text-brand" />}
                <span className="min-w-0 flex-1 truncate text-sm">{x.name}</span>
                <button type="button" onClick={() => remove(x.id)} aria-label={t('opp.a.remove', { name: x.name })} className="flex h-11 w-11 items-center justify-center rounded-lg text-ink-faint hover:bg-navy/5 hover:text-ink"><Trash className="h-4 w-4" /></button>
              </li>
            ))}
          </ul>
        )}
        {files.length < MAX_FILES && (
          <button type="button" disabled={adding} onClick={() => pick.current?.click()} className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border border-dashed border-brand/40 bg-brand-soft px-4 text-sm font-semibold text-brand disabled:opacity-60"><FilePlus className="h-5 w-5" /> {t(adding ? 'opp.a.adding' : 'opp.a.add')}</button>
        )}
        <input ref={pick} type="file" multiple accept="application/pdf,image/*" className="hidden" onChange={(e) => add(e.target.files)} />
        <p className="caption-5 mt-1 text-ink-faint">{t('opp.a.papersHint')}</p>
        <Bad>{fileErr}</Bad>
      </div>
      <input type="text" tabIndex={-1} autoComplete="off" aria-hidden className="hidden" value={f.website} onChange={(e) => set({ website: e.target.value })} />
      <div><Checkbox label={t('opp.a.agree')} description={t('opp.a.keep', { n: data.keepMonths })} checked={f.agree} onChange={(v) => set({ agree: v })} /><Bad>{fe('agree')}</Bad></div>
      <SchoolButton type="submit" busy={busy || adding}>{busy ? t('opp.p.sending') : t('opp.a.send')}</SchoolButton>
      <p className="caption-5 text-ink-soft">{t('opp.j.never')}</p>
    </form>
  );
}

// ═════════════ /jobs/status
export function JobStatusPage() {
  const t = useT();
  const from = useLocation().state as { reference?: string; phone?: string } | null;
  const [f, setF] = useState({ reference: from?.reference ?? '', phone: from?.phone ?? '' });
  const [r, setR] = useState<{ stage: string; title: string; schoolName: string; schoolPhone: string | null; appliedAt: string } | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { document.title = `${t('opp.st.title')} · Owlbrain`; }, [t]);
  const check = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    setR(null);
    try {
      setR(await api.post('/public/jobs/status', f));
    } catch (e2) {
      setErr(e2);
    } finally {
      setBusy(false);
    }
  };
  return (
    <OpenShell title={t('opp.st.title')} intro={t('opp.j.never')}>
      <div className="mx-auto max-w-md space-y-4">
        <form onSubmit={check} noValidate className="card space-y-4 p-5" style={{ ['--school' as string]: '#2563eb' }}>
          {err instanceof Error && <Alert tone="bad">{err.message}</Alert>}
          <Field label={t('opp.st.ref')} error={fieldError(err, 'reference')}><Input className="min-h-12 font-mono text-base uppercase" placeholder="JB-" autoComplete="off" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field>
          <Field label={t('opp.a.phone')} error={fieldError(err, 'phone')}><Input className="min-h-12 text-base" type="tel" autoComplete="tel" placeholder="0712 345 678" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
          <SchoolButton type="submit" busy={busy}>{t('opp.st.check')}</SchoolButton>
        </form>
        {r && (
          <div className="card animate-rise p-5" aria-live="polite">
            <p className="caption-4 text-ink-soft">{r.title} · {r.schoolName}</p>
            <p className="title-2 mt-1 font-semibold">{t(`opp.st.${r.stage}` as Key)}</p>
            <p className="body-6 mt-2 text-ink-soft">{t('opp.st.on', { date: longDay(r.appliedAt) })}</p>
            {r.schoolPhone && <a href={`tel:${r.schoolPhone}`} className="mt-2 inline-flex min-h-11 items-center text-sm font-semibold text-brand">{r.schoolPhone}</a>}
          </div>
        )}
        <p className="text-center"><Link to="/jobs" className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:underline">{t('opp.j.others')}</Link></p>
      </div>
    </OpenShell>
  );
}
