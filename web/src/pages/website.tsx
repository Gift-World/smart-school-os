import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import QRCode from 'qrcode';
import { clsx } from 'clsx';
import { ArrowSquareOut, CaretDown, Copy, DownloadSimple, ImageSquare, Trash, WhatsappLogo } from '@phosphor-icons/react';
import { ArrowLeft, Check } from '../components/icons';
import { Alert, Badge, Button, Card, Checkbox, CopyField, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Skeleton, Spinner, Toggle, useToast } from '../components/ui';
import { shrinkPhoto } from '../components/admissions/photo';
import { LogoUpload } from '../components/website/LogoUpload';
import { HOW, messageForWebPerson, pieces, type Piece } from '../components/website/pieces';
import { SchoolPageView } from '../components/website/SchoolPage';
import { WebsiteFill } from '../components/website/WebsiteFill';
import type { SchoolPageData, WebsiteState } from '../components/website/types';
import { api, fieldError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDate } from '../lib/format';
import { useApi } from '../lib/hooks';
import { useTerms } from '../lib/terms';

type Tab = 'read' | 'put' | 'news' | 'page';
const TABS: { key: Tab; label: string }[] = [
  { key: 'read', label: 'Read our website' },
  { key: 'put', label: 'Add to our website' },
  { key: 'page', label: 'Free page' },
  { key: 'news', label: 'Public news' },
];

/** Settings → Your website: use the one you have, or turn on a free page. */
export function WebsiteSettingsPage() {
  const { data, error, loading, reload } = useApi<WebsiteState>('/website');
  const [params, setParams] = useSearchParams();
  const asked = params.get('tab') as Tab | null;
  const tab = TABS.some((t) => t.key === asked) ? asked! : data && !data.website ? 'page' : 'read';
  return (
    <div className={tab === 'page' ? 'max-w-6xl' : 'max-w-3xl'}>
      <Link to="/app/settings" className="mb-3 inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-ink-soft hover:text-ink"><ArrowLeft className="h-4 w-4" /> Settings</Link>
      <PageHeader title="Your website" description="Save typing with the website you have, or use a free page if you have none." />
      {error ? <ErrorState error={error} onRetry={reload} /> : loading && !data ? <Spinner /> : !data?.available ? (
        <Alert tone="brand" title="Not switched on yet">This needs database update 0038. Everything else keeps working.</Alert>
      ) : (
        <>
          <div className="-mx-4 mb-6 flex gap-1 overflow-x-auto border-b border-surface-line px-4 sm:mx-0 sm:px-0" role="tablist">
            {TABS.map((t) => (
              <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} onClick={() => setParams({ tab: t.key }, { replace: true })} className={clsx('min-h-11 shrink-0 border-b-2 px-3 text-sm font-semibold transition-colors duration-200', tab === t.key ? 'border-brand text-ink' : 'border-transparent text-ink-soft hover:text-ink')}>
                {t.label}
              </button>
            ))}
          </div>
          {tab === 'read' && <ReadTab data={data} reload={reload} />}
          {tab === 'put' && <PutTab data={data} />}
          {tab === 'news' && <NewsTab data={data} reload={reload} />}
          {tab === 'page' && <PageTab key={data.slug} data={data} reload={reload} />}
        </>
      )}
    </div>
  );
}

// ═════════════ Read
function ReadTab({ data, reload }: { data: WebsiteState; reload: () => void }) {
  const { refresh } = useAuth();
  const left = data.readsLeft ?? 0;
  return (
    <div className="space-y-4">
      <Card title={data.website ? 'Read our website again and compare' : 'Save typing'} subtitle={data.website ? 'See what your website says differently from Owlbrain, and choose what to keep.' : 'Your logo, contacts, motto and dates may already be on your website.'}>
        <div className="p-5"><WebsiteFill mode="settings" initialUrl={data.website} onApplied={() => { void refresh(); reload(); }} /></div>
      </Card>
      {left < 3 && <p className="caption-5 text-ink-soft">{left ? `You can read it ${left} more ${left === 1 ? 'time' : 'times'} this hour.` : 'You can read it again in an hour.'}</p>}
      {!data.website && <p className="body-6 text-ink-soft">No website? <Link to="?tab=page" className="font-semibold text-brand hover:underline">Turn on a free page</Link> instead.</p>}
    </div>
  );
}

// ═════════════ Pieces to copy
async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function CopyButton({ text, children, primary }: { text: string; children: ReactNode; primary?: boolean }) {
  const toast = useToast();
  const [done, setDone] = useState(false);
  return (
    <Button
      type="button"
      variant={primary ? 'primary' : 'secondary'}
      className="!h-11"
      onClick={async () => {
        if (!(await copy(text))) return toast('We could not copy. Press and hold the text to copy it.', 'bad');
        setDone(true);
        setTimeout(() => setDone(false), 1800);
      }}
    >
      {done ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />} {done ? 'Copied' : children}
    </Button>
  );
}

function PutTab({ data }: { data: WebsiteState }) {
  const { me } = useAuth();
  const t = useTerms();
  const inst = me!.institution!;
  const list = pieces({
    origin: data.origin, slug: data.slug, name: inst.name, color: inst.primaryColor, year: data.preview?.apply.year, guardians: t.guardians, learners: t.learners,
    higher: ['tvet', 'college', 'university'].includes(inst.type),
  });
  const marked = (data.news ?? []).some((n) => n.isPublic) || (data.events ?? []).some((e) => e.isPublic);
  return (
    <div className="space-y-4">
      <Card title="Someone else looks after your website?">
        <div className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
          <p className="body-6 text-ink-soft">Copy one message with everything in it, and send it to them.</p>
          <CopyButton primary text={messageForWebPerson(inst.name, list)}>Copy message</CopyButton>
        </div>
      </Card>
      <HowTo />
      {list.map((p) => (
        <PieceCard key={p.key} p={p} color={inst.primaryColor} slug={data.slug}>
          {p.key === 'apply' && !data.applyOpen && <p className="caption-4 mt-3 text-warn">Online applications are closed now. <Link to="/app/admissions" className="font-semibold underline">Open them</Link> first.</p>}
          {p.key === 'news' && !marked && <p className="caption-4 mt-3 text-warn">It is empty now. <Link to="?tab=news" className="font-semibold underline">Choose what the public may see</Link>.</p>}
        </PieceCard>
      ))}
    </div>
  );
}

function HowTo() {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Card title="How to add a piece">
      <div className="divide-y divide-surface-line">
        {HOW.map((h) => (
          <div key={h.name}>
            <button type="button" aria-expanded={open === h.name} onClick={() => setOpen(open === h.name ? null : h.name)} className="flex min-h-12 w-full items-center justify-between px-5 text-left text-sm font-semibold hover:bg-surface-sunken">
              {h.name} <CaretDown className={clsx('h-4 w-4 text-ink-faint transition-transform duration-200', open === h.name && 'rotate-180')} aria-hidden />
            </button>
            {open === h.name && <ol className="list-decimal space-y-1 px-5 pb-4 pl-10 text-sm text-ink-soft">{h.steps.map((s) => <li key={s}>{s}</li>)}</ol>}
          </div>
        ))}
      </div>
    </Card>
  );
}

function PieceCard({ p, color, slug, children }: { p: Piece; color: string; slug: string; children?: ReactNode }) {
  const [code, setCode] = useState(false);
  return (
    <Card title={p.title} subtitle={p.what}>
      <div className="p-5">
        {p.key === 'news' ? (
          <iframe src={`/api/public/embed/${encodeURIComponent(slug)}/news`} title="Preview of the news box" sandbox="" loading="lazy" className="h-64 w-full rounded-xl border border-surface-line bg-white" />
        ) : (
          <div className="flex items-center justify-center rounded-xl bg-surface-sunken p-6"><span className="inline-block rounded-xl px-[22px] py-[14px] text-base font-semibold leading-tight text-white" style={{ background: color }}>{p.button}</span></div>
        )}
        {children}
        <div className="mt-4 flex flex-wrap gap-2">
          <CopyButton primary text={p.code}>Copy code</CopyButton>
          {p.key !== 'news' && <CopyButton text={p.url}>Copy link</CopyButton>}
          <Button type="button" variant="ghost" className="!h-11" aria-expanded={code} onClick={() => setCode(!code)}>{code ? 'Hide code' : 'See code'}</Button>
        </div>
        {code && <pre className="mt-3 overflow-x-auto whitespace-pre-wrap break-all rounded-xl bg-navy p-4 font-mono text-xs text-white">{p.code}</pre>}
      </div>
    </Card>
  );
}

// ═════════════ What the public may see
function NewsTab({ data, reload }: { data: WebsiteState; reload: () => void }) {
  const toast = useToast();
  const [on, setOn] = useState<Record<string, boolean>>({});
  const set = async (kind: 'news' | 'event', id: string, value: boolean) => {
    setOn((o) => ({ ...o, [id]: value }));
    try {
      await api.put('/website/public', { kind, id, on: value });
      toast(value ? 'The public can see this now' : 'Taken off the public pages');
      reload();
    } catch (e) {
      setOn((o) => ({ ...o, [id]: !value }));
      toast((e as Error).message, 'bad');
    }
  };
  const news = data.news ?? [], events = data.events ?? [];
  const row = (kind: 'news' | 'event', id: string, title: string, sub: string, isPublic: boolean) => (
    <li key={id} className="px-5 py-4"><Toggle label={title} description={sub} checked={on[id] ?? isPublic} onChange={(v) => void set(kind, id, v)} /></li>
  );
  return (
    <div className="space-y-4">
      <Alert tone="brand">Everything starts private. What you turn on shows in your news box and on your free page, so leave out anything about a child.</Alert>
      <Card title="Announcements">
        {news.length ? <ul className="divide-y divide-surface-line">{news.map((n) => row('news', n.id, n.title, `${fmtDate(n.publishedAt, { day: 'numeric', month: 'short', year: 'numeric' })} · ${n.body}${n.body.length >= 160 ? '…' : ''}`, n.isPublic))}</ul>
          : <EmptyState title="No announcements yet" action={<Link to="/app/announcements" className="text-sm font-semibold text-brand hover:underline">Write one</Link>} />}
      </Card>
      <Card title="Coming events">
        {events.length ? <ul className="divide-y divide-surface-line">{events.map((e) => row('event', e.id, e.title, e.startsOn === e.endsOn ? fmtDate(e.startsOn, { day: 'numeric', month: 'long', year: 'numeric' }) : `${fmtDate(e.startsOn)} to ${fmtDate(e.endsOn, { day: 'numeric', month: 'short', year: 'numeric' })}`, e.isPublic))}</ul>
          : <EmptyState title="No coming events" action={<Link to="/app/calendar" className="text-sm font-semibold text-brand hover:underline">Open the calendar</Link>} />}
      </Card>
    </div>
  );
}

// ═════════════ Free page
interface Form { about: string; mission: string; vision: string; postalAddress: string; mapUrl: string; whatsapp: string; clubs: string; socials: Record<string, string>; showTerms: boolean }
const SOCIALS = [['facebook', 'Facebook'], ['instagram', 'Instagram'], ['tiktok', 'TikTok'], ['youtube', 'YouTube'], ['x', 'X']] as const;
const formOf = (p: SchoolPageData['page']): Form => ({
  about: p.about ?? '', mission: p.mission ?? '', vision: p.vision ?? '', postalAddress: p.postalAddress ?? '', mapUrl: p.mapUrl ?? '', whatsapp: p.whatsapp ?? '', clubs: p.clubs.join(', '), socials: p.socials, showTerms: p.showTerms,
});
const clubList = (s: string) => [...new Set(s.split(/[,\n]/).map((x) => x.trim()).filter((x) => x.length > 1))].slice(0, 30);

function PageTab({ data, reload }: { data: WebsiteState; reload: () => void }) {
  const toast = useToast();
  const start = data.preview!;
  const [f, setF] = useState<Form>(() => formOf(start.page));
  const [saved, setSaved] = useState(() => JSON.stringify(formOf(start.page)));
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState<'save' | 'live' | null>(null);
  const [view, setView] = useState<'edit' | 'look'>('edit');
  const [sharing, setSharing] = useState(false);
  const dirty = JSON.stringify(f) !== saved;
  const url = `${data.origin}/school/${encodeURIComponent(data.slug)}`;
  const set = (x: Partial<Form>) => setF((o) => ({ ...o, ...x }));

  useEffect(() => {
    if (!dirty) return;
    const stay = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', stay);
    return () => window.removeEventListener('beforeunload', stay);
  }, [dirty]);

  const save = async () => {
    setBusy('save');
    setErr(null);
    try {
      await api.put('/website/page', { ...f, clubs: clubList(f.clubs) });
      setSaved(JSON.stringify(f));
      toast('Page saved');
      reload();
      return true;
    } catch (e) {
      setErr(e);
      setView('edit');
      return false;
    } finally {
      setBusy(null);
    }
  };
  const live = async (on: boolean) => {
    if (on && dirty && !(await save())) return;
    setBusy('live');
    try {
      await api.put('/website/published', { on });
      toast(on ? 'Your page is open to everyone' : 'Your page is closed');
      reload();
      if (on) setSharing(true);
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(null);
    }
  };
  const shown = useMemo<SchoolPageData>(
    () => ({
      ...start,
      page: { ...start.page, about: f.about || null, mission: f.mission || null, vision: f.vision || null, postalAddress: f.postalAddress || null, mapUrl: /^https:\/\//.test(f.mapUrl) ? f.mapUrl : null, whatsapp: f.whatsapp || null, clubs: clubList(f.clubs), socials: Object.fromEntries(Object.entries(f.socials).filter(([, v]) => v).map(([k, v]) => [k, /^https?:/i.test(v) ? v : `https://${v}`])), showTerms: f.showTerms },
      terms: f.showTerms ? start.terms : [],
    }),
    [start, f],
  );

  return (
    <div className="space-y-4">
      <div className="card flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2"><p className="body-4">{start.published ? 'Your page is open' : 'Your page is closed'}</p><Badge tone={start.published ? 'ok' : 'neutral'}>{start.published ? 'On' : 'Off'}</Badge></div>
          <p className="caption-5 mt-1 break-all text-ink-soft">{start.published ? url : 'Nobody can see it until you turn it on.'}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {start.published && <Button variant="secondary" className="!h-11" onClick={() => setSharing(true)}>Share</Button>}
          {start.published && <a href={`/school/${encodeURIComponent(data.slug)}`} target="_blank" rel="noopener noreferrer" className="inline-flex h-11 items-center gap-2 rounded-xl border border-surface-line bg-white px-4 text-sm font-semibold hover:bg-surface-sunken"><ArrowSquareOut className="h-4 w-4" /> Open</a>}
          <Button variant={start.published ? 'ghost' : 'primary'} className="!h-11" loading={busy === 'live'} disabled={!!busy} onClick={() => void live(!start.published)}>{start.published ? 'Turn off' : 'Turn on our page'}</Button>
        </div>
      </div>

      <div className="flex rounded-xl bg-navy/5 p-1 text-sm lg:hidden" role="group" aria-label="Edit or see the page">
        {(['edit', 'look'] as const).map((v) => <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)} className={clsx('min-h-11 flex-1 rounded-lg font-semibold', view === v ? 'bg-white text-ink shadow-card' : 'text-ink-soft')}>{v === 'edit' ? 'Edit' : 'See the page'}</button>)}
      </div>

      <div className="grid gap-6 lg:grid-cols-2 lg:items-start">
        <div className={clsx('space-y-4', view === 'look' && 'hidden lg:block')}>
          {err instanceof Error && <Alert tone="bad">{err.message}</Alert>}
          <Card title="Logo and photos">
            <div className="space-y-5 p-5">
              <LogoUpload value={start.school.logoUrl} name={start.school.name} onChange={reload} />
              <Photos photos={start.photos} reload={reload} />
            </div>
          </Card>
          <Card title="About your school">
            <div className="space-y-4 p-5">
              <Field label="About us" error={fieldError(err, 'about')} hint="Two or three sentences. What would you tell a visiting parent?"><textarea className="input min-h-32" rows={5} maxLength={1500} value={f.about} onChange={(e) => set({ about: e.target.value })} /></Field>
              <Field label="Mission" error={fieldError(err, 'mission')}><textarea className="input" rows={2} maxLength={600} value={f.mission} onChange={(e) => set({ mission: e.target.value })} /></Field>
              <Field label="Vision" error={fieldError(err, 'vision')}><textarea className="input" rows={2} maxLength={600} value={f.vision} onChange={(e) => set({ vision: e.target.value })} /></Field>
              <Field label="Clubs" error={fieldError(err, 'clubs')} hint="Put a comma between them"><Input value={f.clubs} onChange={(e) => set({ clubs: e.target.value })} placeholder="Drama, Scouts, Chess" /></Field>
              <Toggle label="Show term dates" description="Taken from your school calendar." checked={f.showTerms} onChange={(showTerms) => set({ showTerms })} />
            </div>
          </Card>
          <Card title="How to reach you" subtitle={<>Name, motto, colour, phone and email come from <Link to="/app/settings" className="font-semibold text-brand hover:underline">Settings</Link>.</>}>
            <div className="space-y-4 p-5">
              <Field label="WhatsApp number" error={fieldError(err, 'whatsapp')}><Input type="tel" inputMode="tel" value={f.whatsapp} onChange={(e) => set({ whatsapp: e.target.value })} placeholder="0712 345 678" /></Field>
              <Field label="Google Maps link" error={fieldError(err, 'mapUrl')} hint="In Google Maps find your school, tap Share, then Copy link"><Input type="url" inputMode="url" value={f.mapUrl} onChange={(e) => set({ mapUrl: e.target.value })} placeholder="https://maps.app.goo.gl/…" /></Field>
              <Field label="Postal address" error={fieldError(err, 'postalAddress')}><Input value={f.postalAddress} onChange={(e) => set({ postalAddress: e.target.value })} placeholder="P.O. Box 123-00100, Nairobi" /></Field>
              <details>
                <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold text-brand">Facebook and other pages</summary>
                <div className="mt-2 space-y-3">
                  {fieldError(err, 'socials') && <p className="caption-4 text-bad">{fieldError(err, 'socials')}</p>}
                  {SOCIALS.map(([k, label]) => <Field key={k} label={label}><Input inputMode="url" autoCapitalize="none" value={f.socials[k] ?? ''} onChange={(e) => set({ socials: { ...f.socials, [k]: e.target.value } })} placeholder={`Link to your ${label} page`} /></Field>)}
                </div>
              </details>
            </div>
          </Card>
          <p className="body-6 text-ink-soft">News and events come from <Link to="?tab=news" className="font-semibold text-brand hover:underline">Public news</Link>. The Apply button shows when applications are open.</p>
          <div className={clsx('z-10 flex justify-end', dirty && 'sticky bottom-20 lg:bottom-4')}>
            <Button className={clsx('!h-12 w-full sm:w-auto', dirty && 'shadow-pop')} loading={busy === 'save'} disabled={!dirty || !!busy} onClick={() => void save()}>{dirty ? 'Save page' : 'Saved'}</Button>
          </div>
        </div>
        <div className={clsx('lg:sticky lg:top-4', view === 'edit' && 'hidden lg:block')}>
          <p className="caption-4 mb-2 hidden text-ink-soft lg:block">How it will look</p>
          <PhoneFrame><SchoolPageView data={shown} preview /></PhoneFrame>
        </div>
      </div>
      {sharing && <SharePage url={url} name={start.school.name} slug={data.slug} onClose={() => setSharing(false)} />}
    </div>
  );
}

/** Screen-size rules follow the window, so inside the frame the two-column layout is undone by hand. */
const PhoneFrame = ({ children }: { children: ReactNode }) => (
  <div className="mx-auto w-full max-w-md overflow-hidden rounded-3xl border border-surface-line shadow-card">
    <div className="max-h-[75vh] overflow-y-auto overscroll-contain [&_main>div]:!col-span-full [&_main]:!grid-cols-1">{children}</div>
  </div>
);

function Photos({ photos, reload }: { photos: SchoolPageData['photos']; reload: () => void }) {
  const toast = useToast();
  const file = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [caption, setCaption] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const pick = async (f?: File) => {
    if (!f) return;
    try {
      setDraft(await shrinkPhoto(f));
      setCaption('');
      setAgreed(false);
    } catch {
      toast('We could not open that photo. Try another one.', 'bad');
    }
  };
  const add = async () => {
    setBusy(true);
    try {
      await api.post('/website/photos', { image: draft, caption: caption.trim() || undefined, permission: agreed });
      setDraft(null);
      toast('Photo added');
      reload();
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  const remove = async (id: string) => {
    try {
      await api.del(`/website/photos/${id}`);
      toast('Photo removed');
      reload();
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
  };
  return (
    <div>
      <p className="label">Photos of your school</p>
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
        {photos.map((p) => (
          <div key={p.id} className="relative">
            <img src={p.url} alt={p.caption ?? 'School photo'} className="aspect-square w-full rounded-xl object-cover" />
            <button type="button" onClick={() => void remove(p.id)} aria-label={`Remove photo${p.caption ? `: ${p.caption}` : ''}`} className="absolute right-1 top-1 flex h-9 w-9 items-center justify-center rounded-lg bg-white/90 text-ink-soft shadow-card hover:text-bad"><Trash className="h-4 w-4" /></button>
          </div>
        ))}
        {photos.length < 8 && (
          <button type="button" onClick={() => file.current?.click()} className="flex aspect-square flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-ink/20 text-xs font-semibold text-ink-soft hover:border-brand hover:text-brand"><ImageSquare className="h-6 w-6" /> Add photo</button>
        )}
      </div>
      <input ref={file} type="file" accept="image/*" aria-label="Choose a photo" className="hidden" onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
      <Modal open={!!draft} onClose={() => setDraft(null)} title="Add this photo?">
        <div className="space-y-4">
          {draft && <img src={draft} alt="The photo you chose" className="max-h-64 w-full rounded-2xl bg-navy/5 object-contain" />}
          <Field label="Short caption (optional)" hint="Please do not name a child"><Input value={caption} maxLength={120} onChange={(e) => setCaption(e.target.value)} placeholder="Our new library" /></Field>
          <Checkbox checked={agreed} onChange={setAgreed} label="Everyone in this photo has agreed to be on a public page" description="For children, a parent or guardian has agreed. Photos with nobody in them are fine." />
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end"><Button variant="ghost" className="!h-11" onClick={() => setDraft(null)}>Cancel</Button><Button className="!h-11" loading={busy} disabled={!agreed} onClick={() => void add()}>Add photo</Button></div>
        </div>
      </Modal>
    </div>
  );
}

/** Link, WhatsApp and QR code, the same three as the admissions Share window. */
function SharePage({ url, name, slug, onClose }: { url: string; name: string; slug: string; onClose: () => void }) {
  const [png, setPng] = useState<string | null>(null);
  useEffect(() => {
    QRCode.toDataURL(url, { margin: 2, width: 1000, errorCorrectionLevel: 'M', color: { dark: '#101B2D', light: '#FFFFFF' } }).then(setPng).catch(() => setPng(null));
  }, [url]);
  const link = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-surface-line bg-white px-3 text-sm font-semibold hover:bg-surface-sunken';
  return (
    <Modal open onClose={onClose} title="Share your page">
      <div className="space-y-5">
        <div className="flex flex-col items-center">
          {png ? <img src={png} alt="QR code that opens your school’s page" className="h-48 w-48 rounded-2xl border border-surface-line" /> : <Skeleton className="h-48 w-48" />}
          <p className="body-6 mt-2 text-ink-soft">Scan to open the page</p>
        </div>
        <CopyField value={url} />
        <div className="grid gap-2 sm:grid-cols-2">
          <a href={`https://wa.me/?text=${encodeURIComponent(`${name}: ${url}`)}`} target="_blank" rel="noopener noreferrer" className={link}><WhatsappLogo className="h-5 w-5 text-growth" /> WhatsApp</a>
          <a href={png ?? undefined} download={`${slug}.png`} aria-disabled={!png} className={link}><DownloadSimple className="h-5 w-5" /> QR code</a>
        </div>
      </div>
    </Modal>
  );
}
