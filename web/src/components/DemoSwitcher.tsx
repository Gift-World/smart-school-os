import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { clsx } from 'clsx';
import { api } from '../lib/api';
import { useAuth, type Dashboard } from '../lib/auth';
import { Avatar, Badge, Button, Select } from './ui';
import { ChevronDown, ShieldCheck, ArrowRight, Check, Eye } from './icons';
import { TYPE_NAME, TYPE_ORDER, type InstitutionType } from '../lib/terms';
import { useT, type Key } from '../lib/i18n';

/**
 * Demo "explore as anyone" switcher. Only rendered when the API reports demoMode
 * (local development database), where no password is needed.
 */
interface Person { userId: string; fullName: string; email: string; roleId: string; roleKey: string; roleName: string; dashboard: Dashboard; title: string | null; className: string | null }
interface Inst { id: string; name: string; type: string; region: string | null; people: Person[] }
interface Accounts { institutions: Inst[]; platformAdmins: { userId: string; fullName: string; email: string }[] }

let cache: Promise<Accounts> | null = null;
function loadAccounts() {
  cache ??= api.get<Accounts>('/auth/demo/accounts').catch((e) => {
    cache = null;
    throw e;
  });
  return cache;
}

function useAccounts(enabled: boolean) {
  const [data, setData] = useState<Accounts | null>(null);
  const [error, setError] = useState<Error | null>(null);
  useEffect(() => {
    if (enabled) loadAccounts().then(setData, setError);
  }, [enabled]);
  return { data, error };
}

const ROLE_HINT: Record<string, string> = {
  owner: 'Everything, including billing',
  principal: 'Command center, insights, every module',
  deputy: 'Runs the school day, approvals',
  teacher: 'My classes, registers, assessments',
  finance: 'Fees, M-Pesa, expenses',
  hr: 'Staff and leave',
  registrar: 'Admissions and learner records',
  parent: 'Children, fees, report cards',
  student: 'My day, results, attendance',
};

const DASH_TONE: Record<Dashboard, 'brand' | 'ok' | 'warn' | 'neutral'> = { principal: 'brand', teacher: 'ok', staff: 'neutral', parent: 'warn', student: 'neutral' };

export function useSwitchTo() {
  const { refresh } = useAuth();
  const navigate = useNavigate();
  return async (p: { userId: string; institutionId?: string; roleId?: string; platform?: boolean }) => {
    await api.post('/auth/demo/login', { userId: p.userId, institutionId: p.institutionId, roleId: p.roleId });
    try { sessionStorage.removeItem('eduos.signedOut'); } catch { /* storage unavailable */ }
    await refresh();
    navigate(p.platform ? '/platform' : '/app', { replace: true });
  };
}

/** Job title only when it adds something beyond the role name. */
const extraTitle = (p: Person) => (p.title && !p.roleName.toLowerCase().includes(p.title.toLowerCase()) ? p.title : null);

function personLabel(p: Person) {
  const detail = p.className ? `${p.roleName}, ${p.className}` : extraTitle(p) ? `${p.roleName} · ${extraTitle(p)}` : p.roleName;
  return `${p.fullName} — ${detail}`;
}

/** Institution types present in the demo, in a sensible order. */
function typesOf(data: Accounts | null) {
  const present = new Set((data?.institutions ?? []).filter((i) => i.people.length).map((i) => i.type));
  return TYPE_ORDER.filter((t) => present.has(t));
}
const schoolsOfType = (data: Accounts | null, type: string) => (data?.institutions ?? []).filter((i) => i.type === type && i.people.length);

function TypeSelect({ data, value, onChange }: { data: Accounts | null; value: string; onChange: (t: string) => void }) {
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)} aria-label="Institution type">
      {typesOf(data).map((t) => (
        <option key={t} value={t}>{TYPE_NAME[t as InstitutionType] ?? t} ({schoolsOfType(data, t).length})</option>
      ))}
    </Select>
  );
}

/** Full picker for the sign-in page: choose an institution type, a school, then a person. */
export function DemoPicker() {
  const { data, error } = useAccounts(true);
  const switchTo = useSwitchTo();
  const [type, setType] = useState('');
  const [instId, setInstId] = useState('');
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (data && !instId) {
      setType(data.institutions[0]?.type ?? '');
      setInstId(data.institutions[0]?.id ?? '');
    }
  }, [data, instId]);
  const pickType = (t: string) => {
    setType(t);
    setInstId(schoolsOfType(data, t)[0]?.id ?? '');
  };
  const inst = data?.institutions.find((i) => i.id === instId);
  useEffect(() => setKey(inst?.people[0] ? `${inst.people[0].userId}|${inst.people[0].roleId}` : ''), [instId]); // eslint-disable-line react-hooks/exhaustive-deps

  const go = async (k: string, p: Parameters<typeof switchTo>[0]) => {
    setBusy(k);
    setErr(null);
    try {
      await switchTo(p);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(null);
    }
  };

  const t = useT();
  if (error) return <p className="caption-5 text-bad">Couldn’t load demo accounts: {error.message}</p>;
  if (!data) return <div className="h-40 animate-pulse rounded-2xl bg-surface-sunken" />;

  // One quick card per role so every dashboard is a single click away.
  const quick = inst ? Object.values(Object.fromEntries([...inst.people].reverse().map((p) => [p.roleKey, p]))).reverse() : [];
  const selected = inst?.people.find((p) => `${p.userId}|${p.roleId}` === key);

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block sm:col-span-2">
          <span className="label">{t('demo.instType')}</span>
          <TypeSelect data={data} value={type} onChange={pickType} />
        </label>
        <label className="block">
          <span className="label">{t('demo.school')}</span>
          <Select value={instId} onChange={(e) => setInstId(e.target.value)}>
            {schoolsOfType(data, type).map((i) => (
              <option key={i.id} value={i.id}>{i.name} ({t('demo.people', { count: i.people.length })})</option>
            ))}
          </Select>
        </label>
        <label className="block">
          <span className="label">{t('demo.person')}</span>
          <Select value={key} onChange={(e) => setKey(e.target.value)}>
            {inst?.people.map((p) => (
              <option key={p.userId + p.roleId} value={`${p.userId}|${p.roleId}`}>{personLabel(p)}</option>
            ))}
          </Select>
        </label>
      </div>
      {err && <p className="caption-4 text-bad">{err}</p>}
      <Button size="lg" className="w-full" disabled={!selected} loading={busy === 'main'} onClick={() => selected && go('main', { userId: selected.userId, institutionId: instId, roleId: selected.roleId })}>
        {t('demo.enterAs', { name: selected?.fullName.split(' ')[0] ?? '…' })} <ArrowRight className="h-4 w-4" />
      </Button>

      {quick.length > 1 && (
        <div>
          <p className="eyebrow mb-2 text-ink-faint">{t('demo.jump')}</p>
          <div className="grid gap-2">
            {quick.map((p) => (
              <button
                key={p.roleKey}
                onClick={() => go(p.roleKey, { userId: p.userId, institutionId: instId, roleId: p.roleId })}
                className="group flex items-center gap-3 rounded-2xl border border-surface-line bg-white p-3 text-left transition duration-300 ease-out hover:-translate-y-0.5 hover:border-brand/40 hover:shadow-lift"
              >
                <Avatar name={p.fullName} size={36} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2"><span className="truncate text-sm font-semibold">{p.roleName}</span></span>
                  <span className="block truncate text-xs text-ink-soft">{ROLE_HINT[p.roleKey] ? t(`demo.hint.${p.roleKey}` as Key) : p.fullName}</span>
                </span>
                {busy === p.roleKey ? <span className="h-4 w-4 animate-spin rounded-full border-2 border-brand border-t-transparent" /> : <ArrowRight className="h-4 w-4 text-ink-faint transition group-hover:translate-x-0.5 group-hover:text-brand" />}
              </button>
            ))}
          </div>
        </div>
      )}

      {data.platformAdmins.length > 0 && (
        <button onClick={() => go('admin', { userId: data.platformAdmins[0].userId, platform: true })} className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-sm text-ink-soft hover:bg-surface-sunken hover:text-ink">
          <ShieldCheck className="h-4 w-4" /> Open the Owlbrain platform console (no learner data)
        </button>
      )}
    </div>
  );
}

/** Compact header control: shows who you are viewing as and switches instantly. */
export function ViewAsMenu({ dark }: { dark?: boolean }) {
  const { me } = useAuth();
  const enabled = !!me?.demoMode;
  const { data } = useAccounts(enabled);
  const switchTo = useSwitchTo();
  const [open, setOpen] = useState(false);
  const [instId, setInstId] = useState<string>('');
  const [type, setType] = useState<string>('');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) {
      const id = me?.institution?.id ?? data?.institutions[0]?.id ?? '';
      setInstId(id);
      setType(data?.institutions.find((i) => i.id === id)?.type ?? me?.institution?.type ?? '');
      setQ('');
    }
  }, [open, data]); // eslint-disable-line react-hooks/exhaustive-deps

  const inst = data?.institutions.find((i) => i.id === instId);
  const groups = useMemo(() => {
    const people = (inst?.people ?? []).filter((p) => !q || `${p.fullName} ${p.roleName} ${p.className ?? ''}`.toLowerCase().includes(q.toLowerCase()));
    const order: [string, (p: Person) => boolean][] = [
      ['Leadership', (p) => p.dashboard === 'principal'],
      ['Teachers', (p) => p.dashboard === 'teacher'],
      ['Office & support staff', (p) => p.dashboard === 'staff'],
      ['Parents', (p) => p.dashboard === 'parent'],
      ['Learners', (p) => p.dashboard === 'student'],
    ];
    return order.map(([label, f]) => ({ label, people: people.filter(f) })).filter((g) => g.people.length);
  }, [inst, q]);

  if (!enabled || !me?.user) return null;

  const pick = async (p: Person) => {
    setBusy(p.userId + p.roleId);
    try {
      await switchTo({ userId: p.userId, institutionId: instId, roleId: p.roleId });
      setOpen(false);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className={clsx(
          'flex h-10 items-center gap-2 rounded-xl border px-2.5 text-left text-sm transition duration-300 ease-out',
          dark ? 'border-white/10 bg-white/5 text-white hover:bg-white/10' : 'border-amber-200 bg-amber-50 text-amber-900 hover:bg-amber-100',
        )}
        title="Demo mode: switch to any person without a password"
      >
        <Eye className="h-4 w-4 shrink-0" />
        <span className="hidden min-w-0 sm:block">
          <span className="block max-w-[180px] truncate text-xs font-semibold leading-tight">{me.user.fullName}</span>
          <span className="block max-w-[180px] truncate text-[11px] leading-tight opacity-75">{me.activeRole?.name ?? (me.user.isPlatformAdmin ? 'Platform admin' : '')}</span>
        </span>
        <span className="text-xs font-semibold sm:hidden">View as</span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-70" />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div className="absolute right-0 z-40 mt-2 w-[min(92vw,380px)] animate-rise overflow-hidden rounded-2xl border border-surface-line bg-white text-ink shadow-pop">
            <div className="space-y-2 border-b border-surface-line bg-surface-sunken/60 p-3">
              <p className="eyebrow text-amber-700">Demo mode · switch person</p>
              <div className="grid grid-cols-2 gap-2">
                <TypeSelect data={data} value={type} onChange={(t) => { setType(t); setInstId(schoolsOfType(data, t)[0]?.id ?? ''); }} />
                <Select value={instId} onChange={(e) => setInstId(e.target.value)} aria-label="School">
                  {schoolsOfType(data, type).map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
                </Select>
              </div>
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a person or role…" className="input h-9" autoFocus />
            </div>
            <div className="max-h-[60vh] overflow-y-auto p-1.5">
              {!data && <p className="p-4 text-center text-sm text-ink-soft">Loading people…</p>}
              {groups.map((g) => (
                <div key={g.label} className="mb-1">
                  <p className="caption-4 px-2.5 pb-1 pt-2 text-ink-faint">{g.label}</p>
                  {g.people.map((p) => {
                    const active = p.userId === me.user!.id && p.roleId === me.activeRole?.id && instId === me.institution?.id;
                    return (
                      <button key={p.userId + p.roleId} onClick={() => pick(p)} disabled={!!busy} className={clsx('flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left hover:bg-surface-sunken', active && 'bg-brand-soft')}>
                        <Avatar name={p.fullName} size={28} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium">{p.fullName}</span>
                          <span className="block truncate text-xs text-ink-soft">{p.roleName}{p.className ? ` · ${p.className}` : extraTitle(p) ? ` · ${extraTitle(p)}` : ''}</span>
                        </span>
                        {busy === p.userId + p.roleId ? <span className="h-4 w-4 animate-spin rounded-full border-2 border-brand border-t-transparent" /> : active ? <Check className="h-4 w-4 text-brand" /> : <Badge tone={DASH_TONE[p.dashboard]}>{p.dashboard === 'principal' ? 'Leader' : p.dashboard === 'staff' ? 'Office' : p.dashboard[0].toUpperCase() + p.dashboard.slice(1)}</Badge>}
                      </button>
                    );
                  })}
                </div>
              ))}
              {data && groups.length === 0 && <p className="p-4 text-center text-sm text-ink-soft">No one matches “{q}”.</p>}
              {data?.platformAdmins[0] && (
                <button onClick={() => switchTo({ userId: data.platformAdmins[0].userId, platform: true }).then(() => setOpen(false))} className="mt-1 flex w-full items-center gap-2 rounded-xl border-t border-surface-line px-2.5 py-2.5 text-left text-sm text-ink-soft hover:bg-surface-sunken hover:text-ink">
                  <ShieldCheck className="h-4 w-4" /> Platform console
                </button>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
