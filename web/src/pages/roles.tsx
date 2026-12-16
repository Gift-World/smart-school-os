import { say } from '../lib/say';
import { useEffect, useMemo, useState } from 'react';
import { clsx } from 'clsx';
import { Trash } from '@phosphor-icons/react';
import { useApi } from '../lib/hooks';
import { api, ApiError, fieldError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Lock, Plus, Search, ShieldCheck, Users, X } from '../components/icons';
import { Alert, Avatar, Badge, Button, Card, Checkbox, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Select, Spinner, useToast } from '../components/ui';

/** The shared api client has no DELETE helper; same JSON + same-origin rules. */
async function del(path: string) {
  const res = await fetch(`/api${path}`, { method: 'DELETE', credentials: 'same-origin', headers: { 'content-type': 'application/json' } });
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  if (!res.ok) throw new ApiError(res.status, data?.error ?? `Request failed (${res.status})`, data?.fields);
  return data;
}

export function RolesPage() {
  const { data, error, loading, reload } = useApi<any>('/roles');
  const people = useApi<any[]>('/roles/people');
  const [tab, setTab] = useState<'roles' | 'people'>('roles');
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  useEffect(() => { if (data && !selected) setSelected(data.roles.find((r: any) => r.key === 'principal')?.id ?? data.roles[0]?.id); }, [data, selected]);
  if (error) return <div><PageHeader title="Roles & permissions" /><ErrorState error={error} onRetry={reload} /></div>;
  if (loading && !data) return <Spinner />;
  const role = data.roles.find((r: any) => r.id === selected);
  const reloadAll = () => { reload(); people.reload(); };

  return (
    <div>
      <PageHeader
        eyebrow="Settings"
        title="Roles & permissions"
        description={say('Decide what each role can see and do. A person can hold several roles, for example a teacher who is also the registrar.')}
        actions={<Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> New role</Button>}
      />
      <div className="mb-6 inline-flex rounded-xl bg-navy/5 p-1 text-sm" role="tablist">
        {(['roles', 'people'] as const).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={clsx('rounded-lg px-4 py-2 font-semibold transition duration-300 ease-out', tab === t ? 'bg-white text-ink shadow-card' : 'text-ink-soft hover:text-ink')}>
            {t === 'roles' ? 'Roles' : 'People and their roles'}
          </button>
        ))}
      </div>
      {tab === 'roles' ? (
        <div className="grid gap-4 lg:grid-cols-[300px_1fr]">
          <Card>
            <ul className="divide-y divide-surface-line">
              {data.roles.map((r: any) => (
                <li key={r.id}>
                  <button onClick={() => setSelected(r.id)} className={clsx('flex w-full items-center justify-between gap-2 px-4 py-3 text-left transition duration-300 ease-out', r.id === selected ? 'bg-brand-soft' : 'hover:bg-surface-sunken')}>
                    <span className="min-w-0">
                      <span className="body-5 flex items-center gap-1.5 font-semibold">{r.locked && <Lock className="h-3.5 w-3.5 text-ink-faint" />}{r.name}</span>
                      <span className="caption-5 block text-ink-soft">{say(r.dashboardName)}</span>
                    </span>
                    <span className="flex shrink-0 flex-col items-end gap-1">
                      <Badge>{r.memberCount} {r.memberCount === 1 ? 'person' : 'people'}</Badge>
                      {!r.isSystem && <span className="caption-5 text-brand">Custom</span>}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </Card>
          {role ? <RoleEditor key={role.id + role.permissions.join()} role={role} meta={data} people={people.data ?? []} onChange={reloadAll} onDeleted={() => { setSelected(null); reloadAll(); }} /> : <Card><EmptyState title="Choose a role" /></Card>}
        </div>
      ) : (
        <PeopleTab roles={data.roles} people={people} onChange={reloadAll} />
      )}
      {creating && <CreateRole meta={data} onClose={() => setCreating(false)} onCreated={(id) => { setCreating(false); setSelected(id); setTab('roles'); reloadAll(); }} />}
    </div>
  );
}

function RoleEditor({ role, meta, people, onChange, onDeleted }: { role: any; meta: any; people: any[]; onChange: () => void; onDeleted: () => void }) {
  const toast = useToast();
  const { refresh } = useAuth();
  const [perms, setPerms] = useState<string[]>(role.permissions);
  const [name, setName] = useState(role.name);
  const [dashboard, setDashboard] = useState(role.dashboard);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const dirty = name !== role.name || dashboard !== role.dashboard || perms.slice().sort().join() !== role.permissions.slice().sort().join();
  const members = people.filter((p) => p.roles.some((r: any) => r.roleId === role.id));
  const toggle = (k: string, on: boolean) => setPerms((p) => (on ? [...new Set([...p, k])] : p.filter((x) => x !== k)));

  const save = async () => {
    setBusy(true); setErr(null);
    try {
      const r: any = await api.patch(`/roles/${role.id}`, { name, dashboard, permissions: perms });
      toast(`${name} saved${r.added.length || r.removed.length ? `: ${r.added.length} added, ${r.removed.length} removed` : ''}`);
      await refresh();
      onChange();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const remove = async () => {
    setBusy(true); setErr(null);
    try { await del(`/roles/${role.id}`); toast(`${role.name} deleted`); onDeleted(); } catch (e) { setErr(e); setConfirmDelete(false); } finally { setBusy(false); }
  };

  return (
    <div className="space-y-4">
      <Card>
        <div className="space-y-4 p-5">
          {role.locked && <Alert tone="brand" title="The Owner role is locked">It always keeps every permission so the school can never lose full access. Give someone a different role to limit what they can do.</Alert>}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Role name" error={fieldError(err, 'name')}><Input value={name} disabled={role.locked} onChange={(e) => setName(e.target.value)} /></Field>
            <Field label="Lands on" hint="The home screen people with this role see first">
              <Select value={dashboard} disabled={role.locked} onChange={(e) => setDashboard(e.target.value)}>
                {meta.dashboards.map((d: any) => <option key={d.key} value={d.key}>{say(d.name)}</option>)}
              </Select>
            </Field>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm text-ink-soft">
            <Users className="h-4 w-4" />
            {members.length ? members.slice(0, 6).map((m) => m.fullName).join(', ') + (members.length > 6 ? ` and ${members.length - 6} more` : '') : 'Nobody has this role yet'}
            {role.pendingInvites > 0 && <Badge tone="warn">{role.pendingInvites} invitation{role.pendingInvites === 1 ? '' : 's'} pending</Badge>}
          </div>
        </div>
      </Card>

      <div className="grid gap-4 xl:grid-cols-2">
        {meta.areas.map((a: any) => {
          const on = a.permissions.filter((p: any) => perms.includes(p.key)).length;
          return (
            <Card key={a.key} title={<span className="flex items-center gap-2">{say(a.label)} <Badge tone={on ? 'brand' : 'neutral'}>{on}/{a.permissions.length}</Badge></span>} subtitle={say(a.description)}
              action={!role.locked && <button className="caption-4 text-brand hover:underline" onClick={() => a.permissions.forEach((p: any) => toggle(p.key, on < a.permissions.length))}>{on < a.permissions.length ? 'Allow all' : 'Clear'}</button>}>
              <div className="p-2">
                {a.permissions.map((p: any) => (
                  <Checkbox key={p.key} label={say(p.description)} description={p.key === 'roles.manage' ? 'At least one role with members must keep this, so the school cannot lock itself out' : undefined} checked={perms.includes(p.key)} disabled={role.locked} onChange={(v) => toggle(p.key, v)} />
                ))}
              </div>
            </Card>
          );
        })}
      </div>

      {err instanceof Error && <Alert tone="bad">{err.message}</Alert>}
      {!role.locked && (
        <div className="sticky bottom-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-surface-line bg-white/95 p-3 shadow-pop backdrop-blur">
          <div>
            {!role.isSystem && (
              <Button variant="ghost" onClick={() => setConfirmDelete(true)} disabled={role.memberCount > 0} title={role.memberCount > 0 ? 'Remove everyone from this role first' : undefined}>
                <Trash className="h-4 w-4" /> Delete role
              </Button>
            )}
          </div>
          <div className="flex gap-2">
            <Button variant="ghost" disabled={!dirty} onClick={() => { setPerms(role.permissions); setName(role.name); setDashboard(role.dashboard); setErr(null); }}>Discard</Button>
            <Button loading={busy} disabled={!dirty} onClick={save}>Save changes</Button>
          </div>
        </div>
      )}
      <Modal open={confirmDelete} onClose={() => setConfirmDelete(false)} title={`Delete ${role.name}?`}>
        <p className="body-6 text-ink-soft">The role is removed for good. Nobody holds it, so nobody loses access.</p>
        <div className="mt-4 flex justify-end gap-2"><Button variant="ghost" onClick={() => setConfirmDelete(false)}>Cancel</Button><Button variant="danger" loading={busy} onClick={remove}>Delete role</Button></div>
      </Modal>
    </div>
  );
}

function CreateRole({ meta, onClose, onCreated }: { meta: any; onClose: () => void; onCreated: (id: string) => void }) {
  const toast = useToast();
  const [name, setName] = useState('');
  const [source, setSource] = useState('template:registrar');
  const [dashboard, setDashboard] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true); setErr(null);
    const [kind, id] = source.split(':');
    try {
      const r: any = await api.post('/roles', { name, ...(kind === 'template' ? { fromTemplate: id } : kind === 'role' ? { fromRoleId: id } : { permissions: [] }), ...(dashboard ? { dashboard } : {}) });
      toast(`${name} created. Adjust its permissions, then assign people.`);
      onCreated(r.id);
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title="New role">
      <div className="space-y-4">
        <Field label="Name" error={fieldError(err, 'name')} hint={say('For example Exams Officer, Librarian or Head of Department')}><Input value={name} onChange={(e) => setName(e.target.value)} autoFocus /></Field>
        <Field label="Start from">
          <Select value={source} onChange={(e) => setSource(e.target.value)}>
            <optgroup label="Owlbrain templates">{meta.templates.map((t: any) => <option key={t.key} value={`template:${t.key}`}>{t.name} template</option>)}</optgroup>
            <optgroup label="Copy one of your roles">{meta.roles.map((r: any) => <option key={r.id} value={`role:${r.id}`}>Copy of {r.name}</option>)}</optgroup>
            <option value="blank:">No permissions (start empty)</option>
          </Select>
        </Field>
        <Field label="Lands on" hint="Leave as is to use the starting role’s home screen">
          <Select value={dashboard} onChange={(e) => setDashboard(e.target.value)}>
            <option value="">Same as the starting role</option>
            {meta.dashboards.map((d: any) => <option key={d.key} value={d.key}>{say(d.name)}</option>)}
          </Select>
        </Field>
        {err instanceof Error && !fieldError(err, 'name') && <Alert tone="bad">{err.message}</Alert>}
        <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={name.trim().length < 3} onClick={save}>Create role</Button></div>
      </div>
    </Modal>
  );
}

function PeopleTab({ roles, people, onChange }: { roles: any[]; people: { data: any[] | null; error: Error | null; loading: boolean; reload: () => void }; onChange: () => void }) {
  const toast = useToast();
  const { refresh } = useAuth();
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState<{ userId: string; roleId: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const rows = useMemo(() => (people.data ?? []).filter((p) => !q || `${p.fullName} ${p.email} ${p.jobTitle ?? ''}`.toLowerCase().includes(q.toLowerCase())), [people.data, q]);
  if (people.error) return <ErrorState error={people.error} onRetry={people.reload} />;
  if (people.loading && !people.data) return <Spinner />;
  const act = async (key: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(key);
    try { await fn(); toast(ok); await refresh(); onChange(); } catch (e) { toast((e as Error).message, 'bad'); } finally { setBusy(null); }
  };
  return (
    <Card subtitle="Only people who have signed in to Owlbrain appear here. Invite staff from the Staff page first.">
      <div className="border-b border-surface-line p-3">
        <div className="relative max-w-xs"><Search className="absolute left-3 top-2.5 h-4 w-4 text-ink-faint" /><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search people" className="pl-9" /></div>
      </div>
      {rows.length === 0 ? <EmptyState icon={<ShieldCheck className="h-5 w-5" />} title="No people match" /> : (
        <ul className="divide-y divide-surface-line">
          {rows.map((p) => {
            const held = new Set(p.roles.map((r: any) => r.roleId));
            const available = roles.filter((r) => !held.has(r.id));
            return (
              <li key={p.userId} className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:px-5">
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <Avatar name={p.fullName} />
                  <div className="min-w-0"><p className="truncate font-medium">{p.fullName}</p><p className="truncate text-xs text-ink-soft">{p.jobTitle ? `${p.jobTitle} · ` : ''}{p.email}</p></div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {p.roles.map((r: any) => (
                    <span key={r.roleId} className="inline-flex items-center gap-1 rounded-full bg-navy/5 px-2.5 py-1 text-xs font-semibold text-ink-soft">
                      {r.name}{r.status !== 'active' && ' (disabled)'}
                      {p.roles.length > 1 && (
                        <button aria-label={`Remove ${r.name} from ${p.fullName}`} disabled={busy !== null} className="rounded-full hover:text-bad" onClick={() => act(`${p.userId}:${r.roleId}`, () => del(`/roles/${r.roleId}/members/${p.userId}`), `${r.name} removed from ${p.fullName}`)}>
                          <X className="h-3 w-3" />
                        </button>
                      )}
                    </span>
                  ))}
                  {adding && adding.userId === p.userId ? (
                    <span className="flex items-center gap-1">
                      <Select className="h-8 py-0 text-xs" value={adding.roleId} onChange={(e) => setAdding({ userId: p.userId, roleId: e.target.value })} aria-label="Role to add">
                        {available.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                      </Select>
                      <Button size="sm" loading={busy === `add:${p.userId}`} onClick={() => act(`add:${p.userId}`, () => api.post(`/roles/${adding.roleId}/members`, { userId: p.userId }), `Role added for ${p.fullName}`).then(() => setAdding(null))}>Add</Button>
                      <Button size="sm" variant="ghost" onClick={() => setAdding(null)}>Cancel</Button>
                    </span>
                  ) : available.length > 0 && (
                    <Button size="sm" variant="ghost" onClick={() => setAdding({ userId: p.userId, roleId: available[0].id })}><Plus className="h-3.5 w-3.5" /> Add role</Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
