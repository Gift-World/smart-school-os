import { say } from '../lib/say';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { clsx } from 'clsx';
import {
  Package, Warning, Hourglass, ClipboardText, Truck, Storefront, Laptop, ChartBar, ForkKnife, Plus, MagnifyingGlass, DownloadSimple, ArrowDown, ArrowUp,
  ArrowsLeftRight, SlidersHorizontal, CheckCircle, PaperPlaneTilt, Trash, Coins, CaretRight,
} from '@phosphor-icons/react';
import { useApi } from '../lib/hooks';
import { api, fieldError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDate, fmtMoney, fmtNum, schoolToday } from '../lib/format';
import { Alert, Badge, Button, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Select, Spinner, useToast, type Tone } from '../components/ui';

/**
 * Stores & inventory: stock by store, receive / issue / adjust / transfer, batches with expiry,
 * requisitions, purchase orders, suppliers, assets, valuation and monthly consumption.
 * Written for storekeepers: plain words, big targets, lists that read well on a phone.
 */

const errText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');
const CATEGORY: Record<string, string> = { stationery: 'Stationery', lab: 'Lab', cleaning: 'Cleaning', exams: 'Exams', sports: 'Sports', food: 'Food', ict: 'ICT', maintenance: 'Maintenance', medical: 'First aid', uniform: 'Uniform', other: 'Other' };
const ASSET_CAT: Record<string, string> = { ict: 'ICT', furniture: 'Furniture', lab: 'Lab', sports: 'Sports', kitchen: 'Kitchen', vehicle: 'Vehicle', music: 'Music & PA', other: 'Other' };
const CONDITION: Record<string, Tone> = { new: 'ok', good: 'ok', fair: 'neutral', poor: 'warn', broken: 'bad', disposed: 'neutral' };
const REQ_STATUS: Record<string, [Tone, string]> = { pending: ['warn', 'Waiting'], approved: ['brand', 'Approved, to issue'], partly_issued: ['brand', 'Part issued'], issued: ['ok', 'Issued'], declined: ['neutral', 'Declined'], cancelled: ['neutral', 'Cancelled'] };
const PO_STATUS: Record<string, [Tone, string]> = { draft: ['neutral', 'Draft'], sent: ['brand', 'Sent'], partly_received: ['warn', 'Part delivered'], received: ['ok', 'Delivered'], cancelled: ['neutral', 'Cancelled'] };
const MOVE: Record<string, { label: string; icon: ReactNode; tone: string }> = {
  receive: { label: 'Received', icon: <ArrowDown />, tone: 'text-growth' },
  issue: { label: 'Issued', icon: <ArrowUp />, tone: 'text-brand' },
  adjust: { label: 'Adjusted', icon: <SlidersHorizontal />, tone: 'text-warn' },
  transfer_out: { label: 'Moved out', icon: <ArrowsLeftRight />, tone: 'text-ink-soft' },
  transfer_in: { label: 'Moved in', icon: <ArrowsLeftRight />, tone: 'text-ink-soft' },
};
const qtyText = (n: number) => fmtNum(Math.round(n * 100) / 100);

function useTabs(tabs: { key: string; label: string; count?: number; show?: boolean }[]) {
  const [params, setParams] = useSearchParams();
  const visible = tabs.filter((t) => t.show !== false);
  const tab = visible.find((t) => t.key === params.get('tab'))?.key ?? visible[0]?.key;
  const bar =
    visible.length > 1 ? (
      <div className="-mx-4 mb-5 flex gap-1 overflow-x-auto border-b border-surface-line px-4 sm:mx-0 sm:px-0" role="tablist">
        {visible.map((t) => (
          <button
            key={t.key}
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => setParams({ tab: t.key }, { replace: true })}
            className={clsx('-mb-px flex items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-semibold transition', tab === t.key ? 'border-brand text-brand' : 'border-transparent text-ink-soft hover:text-ink')}
          >
            {t.label}
            {!!t.count && <span className="rounded-full bg-amber-100 px-1.5 text-xs text-amber-800">{t.count}</span>}
          </button>
        ))}
      </div>
    ) : null;
  return { tab, bar };
}

function useDebounced(v: string, ms = 250) {
  const [d, setD] = useState(v);
  useEffect(() => {
    const t = setTimeout(() => setD(v), ms);
    return () => clearTimeout(t);
  }, [v, ms]);
  return d;
}

function useRun() {
  const toast = useToast();
  const [busy, setBusy] = useState('');
  const run = async (key: string, fn: () => Promise<unknown>, ok: string, after?: () => void) => {
    setBusy(key);
    try {
      await fn();
      toast(ok);
      after?.();
      return true;
    } catch (e) {
      toast(errText(e), 'bad');
      return false;
    } finally {
      setBusy('');
    }
  };
  return { busy, run };
}

function Section({ title, action, children, className }: { title: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={clsx('card overflow-hidden', className)}>
      <header className="flex items-center justify-between gap-2 border-b border-surface-line px-4 py-3 sm:px-5">
        <h3 className="title-3 font-semibold">{title}</h3>
        {action}
      </header>
      {children}
    </section>
  );
}

function Tile({ icon, label, value, sub, tone, onClick }: { icon: ReactNode; label: string; value: ReactNode; sub?: string; tone?: 'bad' | 'warn'; onClick?: () => void }) {
  return (
    <button onClick={onClick} disabled={!onClick} className="card p-4 text-left transition enabled:hover:-translate-y-0.5 enabled:hover:shadow-pop">
      <div className="flex items-center gap-2 text-ink-soft">
        <span className={clsx('rounded-lg p-1.5 [&>svg]:h-4 [&>svg]:w-4', tone === 'bad' ? 'bg-red-50 text-bad' : tone === 'warn' ? 'bg-amber-50 text-amber-700' : 'bg-sky-soft text-brand')}>{icon}</span>
        <span className="body-5">{label}</span>
      </div>
      <p className={clsx('mt-2 text-xl font-semibold tabular-nums tracking-tight [overflow-wrap:anywhere] sm:text-3xl', tone === 'bad' && 'text-bad', tone === 'warn' && 'text-amber-700')}>{value}</p>
      {sub && <p className="caption-5 mt-0.5 text-ink-soft">{sub}</p>}
    </button>
  );
}

// ═════════════ Page
export function InventoryPage() {
  const { can } = useAuth();
  const manager = can('inventory.manage');
  if (!manager)
    return (
      <>
        <PageHeader eyebrow="Stores" title="Ask the store" description="Request stationery, lab supplies, cleaning materials and more. You can follow each request here." />
        <RequisitionsTab manager={false} onChanged={() => {}} />
      </>
    );
  return <StoreManager />;
}

function StoreManager() {
  const { data, error, loading, reload } = useApi<any>('/inventory');
  const [, setParams] = useSearchParams();
  const go = (tab: string) => setParams({ tab }, { replace: true });
  const { tab, bar } = useTabs([
    { key: 'stock', label: 'Stock' },
    { key: 'requisitions', label: 'Requisitions', count: data?.counts.pendingRequisitions },
    { key: 'orders', label: 'Orders' },
    { key: 'suppliers', label: 'Suppliers' },
    { key: 'assets', label: 'Assets' },
    { key: 'reports', label: 'Reports' },
    { key: 'kitchen', label: 'Kitchen', show: !!data?.kitchen?.length },
  ]);
  if (loading && !data) return <Spinner />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  const c = data.counts;
  return (
    <>
      <PageHeader eyebrow="Stores" title="Stores & inventory" description={`${fmtNum(c.items)} items across ${data.stores.length} stores, worth ${fmtMoney(c.value)} at latest cost.`} />
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile icon={<Coins />} label="Stock value" value={fmtMoney(c.value)} sub="latest cost × quantity" onClick={() => go('reports')} />
        <Tile icon={<Warning />} label="Running low" value={c.lowStock} tone={c.lowStock ? 'bad' : undefined} sub="at or below reorder level" onClick={() => go('stock')} />
        <Tile icon={<Hourglass />} label="Expiring" value={c.expiring} tone={c.expiring ? 'warn' : undefined} sub="within 60 days" onClick={() => go('stock')} />
        <Tile icon={<ClipboardText />} label="Requests" value={c.pendingRequisitions + c.toIssue} tone={c.pendingRequisitions ? 'warn' : undefined} sub={`${c.pendingRequisitions} to approve · ${c.toIssue} to issue`} onClick={() => go('requisitions')} />
      </div>
      {bar}
      {tab === 'stock' && <StockTab data={data} onChanged={reload} />}
      {tab === 'requisitions' && <RequisitionsTab manager onChanged={reload} />}
      {tab === 'orders' && <OrdersTab stores={data.stores} onChanged={reload} />}
      {tab === 'suppliers' && <SuppliersTab />}
      {tab === 'assets' && <AssetsTab />}
      {tab === 'reports' && <ReportsTab />}
      {tab === 'kitchen' && <KitchenTab rows={data.kitchen} />}
    </>
  );
}

// ═════════════ Stock
function StockTab({ data, onChanged }: { data: any; onChanged: () => void }) {
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('');
  const [store, setStore] = useState('');
  const dq = useDebounced(q);
  const items = useApi<any[]>(`/inventory/items?q=${encodeURIComponent(dq)}${cat ? `&category=${cat}` : ''}${store ? `&storeId=${store}` : ''}`);
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [addStore, setAddStore] = useState(false);
  const refresh = () => (items.reload(), onChanged());
  return (
    <div className="space-y-4">
      {(data.lowStock.length > 0 || data.expiring.length > 0) && (
        <div className="grid gap-4 lg:grid-cols-2">
          {data.lowStock.length > 0 && (
            <Section title={<span className="flex items-center gap-2"><Warning weight="fill" className="h-4 w-4 text-bad" /> Running low</span>}>
              <ul className="divide-y divide-surface-line">
                {data.lowStock.slice(0, 6).map((i: any) => (
                  <li key={i.id}>
                    <button onClick={() => setOpen(i.id)} className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-surface-sunken sm:px-5">
                      <span className="body-5 min-w-0 flex-1 truncate">{i.name}</span>
                      <span className={clsx('caption-4 font-semibold', i.quantity === 0 ? 'text-bad' : 'text-warn')}>{qtyText(i.quantity)} {i.unit}</span>
                      <span className="caption-5 text-ink-soft">reorder at {qtyText(i.reorderLevel)}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {data.lowStock.length > 6 && <p className="caption-4 px-5 py-2 text-ink-soft">and {data.lowStock.length - 6} more</p>}
            </Section>
          )}
          {data.expiring.length > 0 && (
            <Section title={<span className="flex items-center gap-2"><Hourglass weight="fill" className="h-4 w-4 text-warn" /> Expiry dates</span>}>
              <ul className="divide-y divide-surface-line">
                {data.expiring.slice(0, 6).map((b: any) => (
                  <li key={b.id}>
                    <button onClick={() => setOpen(b.itemId)} className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-surface-sunken sm:px-5">
                      <span className="min-w-0 flex-1"><span className="body-5 block truncate">{b.name}</span><span className="caption-5 text-ink-soft">Batch {b.batchNo} · {qtyText(b.quantity)} {b.unit} · {b.store}</span></span>
                      <Badge tone={b.daysLeft < 0 ? 'bad' : 'warn'}>{b.daysLeft < 0 ? `Expired ${fmtDate(b.expiryDate)}` : `${b.daysLeft} days`}</Badge>
                    </button>
                  </li>
                ))}
              </ul>
            </Section>
          )}
        </div>
      )}

      <div className="flex gap-2 overflow-x-auto pb-1">
        {data.stores.map((s: any) => (
          <button key={s.id} onClick={() => setStore(store === s.id ? '' : s.id)} className={clsx('shrink-0 rounded-2xl border px-4 py-3 text-left transition', store === s.id ? 'border-brand bg-brand-soft' : 'border-surface-line bg-white hover:border-brand/40')}>
            <p className="body-5 font-semibold">{s.name}</p>
            <p className="caption-5 text-ink-soft">{s.items} items · {fmtMoney(s.value)}</p>
          </button>
        ))}
        <button onClick={() => setAddStore(true)} className="flex shrink-0 items-center gap-1 rounded-2xl border border-dashed border-surface-line px-4 text-sm font-semibold text-ink-soft hover:text-brand"><Plus className="h-4 w-4" /> Store</button>
      </div>

      <Section
        title="Items"
        action={<Button size="sm" onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> New item</Button>}
      >
        <div className="flex flex-wrap gap-2 border-b border-surface-line px-4 py-3 sm:px-5">
          <div className="relative min-w-0 flex-1 basis-48">
            <MagnifyingGlass className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" />
            <Input className="pl-9" placeholder="Search items or codes" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <Select value={cat} onChange={(e) => setCat(e.target.value)} className="w-auto" aria-label="Category">
            <option value="">All categories</option>
            {Object.entries(CATEGORY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </div>
        {!items.data ? (
          <div className="p-5"><Spinner /></div>
        ) : !items.data.length ? (
          <EmptyState icon={<Package />} title="No items match" description="Try another search, or add the item to the catalogue." />
        ) : (
          <ul className="divide-y divide-surface-line">
            {items.data.map((i) => (
              <li key={i.id}>
                <button onClick={() => setOpen(i.id)} className={clsx('flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-surface-sunken sm:px-5', !i.active && 'opacity-50')}>
                  <div className="min-w-0 flex-1">
                    <p className="body-5 truncate font-semibold">{i.name}</p>
                    <p className="caption-5 text-ink-soft">{CATEGORY[i.category]} · {i.storeName ?? 'No home store'}{i.sku ? ` · ${i.sku}` : ''}{i.nextExpiry ? ` · expires ${fmtDate(i.nextExpiry)}` : ''}</p>
                  </div>
                  <div className="text-right">
                    <p className={clsx('body-5 font-semibold tabular-nums', i.quantity === 0 ? 'text-bad' : i.low && 'text-warn')}>{qtyText(i.quantity)} <span className="caption-5 font-normal text-ink-soft">{i.unit}</span></p>
                    <p className="caption-5 text-ink-soft">{fmtMoney(i.value)}</p>
                  </div>
                  <CaretRight className="h-4 w-4 shrink-0 text-ink-faint" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Latest movements">
        <MovementList rows={data.recent} showItem />
      </Section>

      {open && <ItemSheet id={open} stores={data.stores} onClose={() => setOpen(null)} onChanged={refresh} />}
      {adding && <ItemForm stores={data.stores} onClose={() => setAdding(false)} onDone={refresh} />}
      {addStore && <StoreForm onClose={() => setAddStore(false)} onDone={refresh} />}
    </div>
  );
}

function MovementList({ rows, showItem }: { rows: any[]; showItem?: boolean }) {
  if (!rows.length) return <p className="body-5 px-5 py-4 text-ink-soft">Nothing yet.</p>;
  return (
    <ul className="divide-y divide-surface-line">
      {rows.map((m) => {
        const k = MOVE[m.kind];
        return (
          <li key={m.id} className="flex items-center gap-3 px-4 py-2.5 sm:px-5">
            <span className={clsx('rounded-lg bg-surface-sunken p-1.5 [&>svg]:h-4 [&>svg]:w-4', k.tone)}>{k.icon}</span>
            <div className="min-w-0 flex-1">
              <p className="body-5 truncate">{showItem ? <span className="font-semibold">{m.name}</span> : k.label}{showItem ? ` · ${k.label.toLowerCase()}` : ''}{m.department || m.issuedTo ? ` to ${[m.issuedTo, m.department].filter(Boolean).join(', ')}` : ''}</p>
              <p className="caption-5 text-ink-soft">{fmtDate(m.recordedAt, { day: 'numeric', month: 'short' })} · {m.store}{m.note ? ` · ${m.note}` : ''}{m.recordedBy ? ` · ${m.recordedBy}` : ''}</p>
            </div>
            <span className={clsx('body-5 font-semibold tabular-nums', m.quantity > 0 ? 'text-growth' : 'text-ink')}>{m.quantity > 0 ? '+' : ''}{qtyText(m.quantity)}{m.unit ? <span className="caption-5 font-normal text-ink-soft"> {m.unit}</span> : null}</span>
          </li>
        );
      })}
    </ul>
  );
}

function ItemSheet({ id, stores, onClose, onChanged }: { id: string; stores: any[]; onClose: () => void; onChanged: () => void }) {
  const { data, reload } = useApi<any>(`/inventory/items/${id}`);
  const [action, setAction] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const refresh = () => (reload(), onChanged());
  if (!data) return <Modal open onClose={onClose} title="Item"><Spinner /></Modal>;
  const it = data.item;
  const total = data.stock.reduce((a: number, s: any) => a + s.quantity, 0);
  return (
    <Modal open onClose={onClose} title={it.name} wide>
      <div className="space-y-5">
        <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
          <div><p className="caption-4 text-ink-soft">In stock</p><p className="heading-5 tabular-nums">{qtyText(total)} <span className="body-5 text-ink-soft">{it.unit}</span></p></div>
          <div><p className="caption-4 text-ink-soft">Latest cost</p><p className="title-2 font-semibold">{fmtMoney(it.lastCost)}</p></div>
          <div><p className="caption-4 text-ink-soft">Reorder at</p><p className="title-2 font-semibold">{qtyText(it.reorderLevel)}</p></div>
          <button className="caption-4 ml-auto font-semibold text-brand" onClick={() => setEditing(true)}>Edit item</button>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Button onClick={() => setAction('receive')}><ArrowDown className="h-4 w-4" /> Receive</Button>
          <Button variant="secondary" onClick={() => setAction('issue')} disabled={!total}><ArrowUp className="h-4 w-4" /> Issue</Button>
          <Button variant="secondary" onClick={() => setAction('transfer')} disabled={!total || stores.length < 2}><ArrowsLeftRight className="h-4 w-4" /> Move</Button>
          <Button variant="ghost" onClick={() => setAction('adjust')}><SlidersHorizontal className="h-4 w-4" /> Count</Button>
        </div>
        {data.stock.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {data.stock.map((s: any) => <Badge key={s.storeId}>{s.store}: {qtyText(s.quantity)}</Badge>)}
          </div>
        )}
        {data.batches.length > 0 && (
          <div>
            <p className="eyebrow mb-2 text-ink-soft">Batches (first to expire is issued first)</p>
            <ul className="divide-y divide-surface-line rounded-xl border border-surface-line">
              {data.batches.map((b: any) => {
                const expired = b.expiryDate && b.expiryDate < schoolToday();
                return (
                  <li key={b.id} className="flex items-center gap-3 px-3 py-2">
                    <span className="body-5 flex-1">{b.batchNo} <span className="caption-5 text-ink-soft">· {b.store}</span></span>
                    <span className="caption-4 tabular-nums">{qtyText(b.quantity)}</span>
                    {b.expiryDate && <Badge tone={expired ? 'bad' : 'neutral'}>{expired ? 'Expired' : 'Exp.'} {fmtDate(b.expiryDate, { day: 'numeric', month: 'short', year: '2-digit' })}</Badge>}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        <div>
          <p className="eyebrow mb-2 text-ink-soft">History</p>
          <div className="-mx-5 border-y border-surface-line"><MovementList rows={data.movements.map((m: any) => ({ ...m, unit: it.unit }))} /></div>
        </div>
      </div>
      {action && <MovementForm kind={action} item={it} stock={data.stock} stores={stores} onClose={() => setAction(null)} onDone={refresh} />}
      {editing && <ItemForm item={it} stores={stores} onClose={() => setEditing(false)} onDone={refresh} />}
    </Modal>
  );
}

function MovementForm({ kind, item, stock, stores, onClose, onDone }: { kind: string; item: any; stock: any[]; stores: any[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const firstStore = (kind === 'receive' ? item.storeId : stock.find((s) => s.quantity > 0)?.storeId) ?? item.storeId ?? stores[0]?.id;
  const [f, setF] = useState<any>({ storeId: firstStore, toStoreId: stores.find((s) => s.id !== firstStore)?.id, quantity: '', unitCost: item.lastCost || '', batchNo: '', expiryDate: '', department: '', note: '', direction: 'down' });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [staff, setStaff] = useState('');
  const staffList = useApi<any[]>(kind === 'issue' ? '/inventory/staff' : null);
  const have = stock.find((s) => s.storeId === f.storeId)?.quantity ?? 0;
  const titles: Record<string, string> = { receive: 'Receive stock', issue: 'Issue from the store', transfer: 'Move to another store', adjust: 'Correct the count' };
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const qn = Number(f.quantity);
      await api.post('/inventory/movements', {
        kind,
        itemId: item.id,
        storeId: f.storeId,
        toStoreId: kind === 'transfer' ? f.toStoreId : undefined,
        quantity: kind === 'adjust' && f.direction === 'down' ? -qn : qn,
        unitCost: kind === 'receive' && f.unitCost !== '' ? Number(f.unitCost) : undefined,
        batchNo: f.batchNo || undefined,
        expiryDate: f.expiryDate || undefined,
        department: f.department || undefined,
        issuedToStaffId: staff || undefined,
        note: f.note || undefined,
      });
      toast(`${titles[kind].split(' ')[0]}: ${qn} ${item.unit} of ${item.name}`);
      onDone();
      onClose();
    } catch (x) {
      setErr(x);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal open onClose={onClose} title={titles[kind]}>
      <form onSubmit={submit} className="space-y-4">
        <p className="body-5 font-semibold">{item.name}</p>
        <div className="grid grid-cols-2 gap-3">
          <Field label={kind === 'receive' ? 'Into store' : 'From store'}>
            <Select value={f.storeId} onChange={(e) => setF({ ...f, storeId: e.target.value })}>{stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>
          </Field>
          <Field label={`Quantity (${item.unit})`} error={fieldError(err, 'quantity')} hint={kind !== 'receive' ? `${qtyText(have)} here` : undefined}>
            <Input type="number" inputMode="decimal" min={0} step="any" value={f.quantity} onChange={(e) => setF({ ...f, quantity: e.target.value })} autoFocus />
          </Field>
        </div>
        {kind === 'receive' && (
          <>
            <Field label="Unit cost (latest price)"><Input type="number" min={0} step="any" value={f.unitCost} onChange={(e) => setF({ ...f, unitCost: e.target.value })} /></Field>
            {item.tracksBatches && (
              <div className="grid grid-cols-2 gap-3">
                <Field label="Batch / lot number"><Input value={f.batchNo} onChange={(e) => setF({ ...f, batchNo: e.target.value })} /></Field>
                <Field label="Expiry date"><Input type="date" value={f.expiryDate} onChange={(e) => setF({ ...f, expiryDate: e.target.value })} /></Field>
              </div>
            )}
          </>
        )}
        {kind === 'issue' && (
          <>
            <Field label={say('Department')} error={fieldError(err, 'department')}><Input value={f.department} onChange={(e) => setF({ ...f, department: e.target.value })} placeholder="e.g. Sciences, Boarding, Games" /></Field>
            <Field label="Collected by (optional)">
              <Select value={staff} onChange={(e) => setStaff(e.target.value)}><option value="">Not recorded</option>{staffList.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>
            </Field>
          </>
        )}
        {kind === 'transfer' && (
          <Field label="To store" error={fieldError(err, 'toStoreId')}>
            <Select value={f.toStoreId} onChange={(e) => setF({ ...f, toStoreId: e.target.value })}>{stores.filter((s) => s.id !== f.storeId).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>
          </Field>
        )}
        {kind === 'adjust' && (
          <div className="grid grid-cols-2 gap-2">
            {[['down', 'Fewer than recorded'], ['up', 'More than recorded']].map(([k, l]) => (
              <button type="button" key={k} onClick={() => setF({ ...f, direction: k })} className={clsx('h-11 rounded-xl border text-sm font-semibold', f.direction === k ? 'border-brand bg-brand-soft text-brand' : 'border-surface-line text-ink-soft')}>{l}</button>
            ))}
          </div>
        )}
        {(kind === 'adjust' || kind === 'transfer' || kind === 'receive') && (
          <Field label={kind === 'adjust' ? 'Why?' : 'Note (optional)'} error={fieldError(err, 'note')}><Input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder={kind === 'adjust' ? 'e.g. Stock take, breakage, expired' : 'e.g. Delivery note 4471'} /></Field>
        )}
        {err && !fieldError(err, 'department') && !fieldError(err, 'note') ? <Alert tone="bad">{errText(err)}</Alert> : null}
        <Button type="submit" size="lg" className="w-full" loading={busy} disabled={!Number(f.quantity)}>Save</Button>
      </form>
    </Modal>
  );
}

function ItemForm({ item, stores, onClose, onDone }: { item?: any; stores: any[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [f, setF] = useState<any>({ name: item?.name ?? '', sku: item?.sku ?? '', category: item?.category ?? 'stationery', unit: item?.unit ?? 'pcs', reorderLevel: item?.reorderLevel ?? 0, storeId: item?.storeId ?? stores[0]?.id ?? '', tracksBatches: item?.tracksBatches ?? false, lastCost: item?.lastCost ?? 0, active: item?.active ?? true });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const payload = { ...f, reorderLevel: Number(f.reorderLevel), lastCost: Number(f.lastCost), storeId: f.storeId || null };
      if (item) await api.patch(`/inventory/items/${item.id}`, payload);
      else await api.post('/inventory/items', payload);
      toast(item ? 'Saved' : `${f.name} added to the catalogue`);
      onDone();
      onClose();
    } catch (x) {
      setErr(x);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal open onClose={onClose} title={item ? 'Edit item' : 'New item'}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Name" error={fieldError(err, 'name')}><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. A4 printing paper (ream)" /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Category"><Select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value, tracksBatches: ['lab', 'food', 'medical'].includes(e.target.value) || f.tracksBatches })}>{Object.entries(CATEGORY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
          <Field label="Unit" error={fieldError(err, 'unit')}><Input value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })} placeholder="pcs, reams, litres" /></Field>
          <Field label="Reorder when at"><Input type="number" min={0} value={f.reorderLevel} onChange={(e) => setF({ ...f, reorderLevel: e.target.value })} /></Field>
          <Field label="Latest unit cost"><Input type="number" min={0} value={f.lastCost} onChange={(e) => setF({ ...f, lastCost: e.target.value })} /></Field>
          <Field label="Home store"><Select value={f.storeId} onChange={(e) => setF({ ...f, storeId: e.target.value })}>{stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
          <Field label="Code (optional)"><Input value={f.sku} onChange={(e) => setF({ ...f, sku: e.target.value })} /></Field>
        </div>
        <label className="flex items-start gap-3 rounded-xl border border-surface-line p-3">
          <input type="checkbox" className="mt-1" checked={f.tracksBatches} onChange={(e) => setF({ ...f, tracksBatches: e.target.checked })} />
          <span><span className="body-5 font-semibold">Track batches and expiry</span><span className="caption-4 block text-ink-soft">For lab chemicals, first aid and anything that expires. The oldest batch is issued first.</span></span>
        </label>
        {item && (
          <label className="flex items-center gap-3"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /><span className="body-5">Still stocked (untick to retire the item)</span></label>
        )}
        {err && !fieldError(err, 'name') ? <Alert tone="bad">{errText(err)}</Alert> : null}
        <Button type="submit" className="w-full" loading={busy}>Save</Button>
      </form>
    </Modal>
  );
}

function StoreForm({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { busy, run } = useRun();
  const [f, setF] = useState({ name: '', kind: 'general' });
  return (
    <Modal open onClose={onClose} title="New store">
      <div className="space-y-4">
        <Field label="Name"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Agriculture store" /></Field>
        <Field label="Holds"><Select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="general">General supplies</option><option value="lab">Lab</option><option value="sports">Sports</option><option value="exams">Exams</option><option value="ict">ICT</option><option value="cleaning">Cleaning</option><option value="other">Other</option></Select></Field>
        <Button className="w-full" disabled={f.name.trim().length < 2} loading={busy === 's'} onClick={() => run('s', () => api.post('/inventory/stores', f), 'Store added', () => (onDone(), onClose()))}>Save</Button>
      </div>
    </Modal>
  );
}

// ═════════════ Requisitions
function RequisitionsTab({ manager, onChanged }: { manager: boolean; onChanged: () => void }) {
  const { data, error, reload } = useApi<any[]>(manager ? '/inventory/requisitions' : '/inventory/requisitions?mine=1');
  const [asking, setAsking] = useState(false);
  const refresh = () => (reload(), onChanged());
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <Spinner />;
  const groups: [string, any[]][] = manager
    ? [
        ['To approve', data.filter((r) => r.status === 'pending')],
        ['To issue', data.filter((r) => ['approved', 'partly_issued'].includes(r.status))],
        ['Done', data.filter((r) => ['issued', 'declined', 'cancelled'].includes(r.status))],
      ]
    : [['My requests', data]];
  return (
    <div className="space-y-4">
      <div className="flex justify-end"><Button onClick={() => setAsking(true)}><Plus className="h-4 w-4" /> Request items</Button></div>
      {!data.length && <EmptyState icon={<ClipboardText />} title="No requisitions yet" description={say('Ask the store for what your class or department needs. The storekeeper approves and issues it.')} />}
      {groups.filter(([, l]) => l.length).map(([title, list]) => (
        <Section key={title} title={`${title} · ${list.length}`}>
          <ul className="divide-y divide-surface-line">{list.map((r) => <RequisitionRow key={r.id} r={r} manager={manager} onChanged={refresh} />)}</ul>
        </Section>
      ))}
      {asking && <RequisitionForm onClose={() => setAsking(false)} onDone={refresh} />}
    </div>
  );
}

function RequisitionRow({ r, manager, onChanged }: { r: any; manager: boolean; onChanged: () => void }) {
  const { busy, run } = useRun();
  const [mode, setMode] = useState<'approve' | 'issue' | 'decline' | null>(null);
  const [qty, setQty] = useState<Record<string, number>>({});
  const [note, setNote] = useState('');
  const [tone, label] = REQ_STATUS[r.status];
  const start = (m: 'approve' | 'issue') => {
    setMode(m);
    setQty(Object.fromEntries(r.lines.map((l: any) => [l.id, m === 'approve' ? l.qtyRequested : Math.max(0, Math.min((l.qtyApproved ?? 0) - l.qtyIssued, l.inStock))])));
  };
  return (
    <li className="px-4 py-3 sm:px-5">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
        <div className="min-w-0 flex-1 basis-48">
          <p className="body-5 font-semibold">{r.number} <span className="caption-5 font-normal text-ink-soft">· {r.requestedBy}{r.department ? `, ${r.department}` : ''}</span></p>
          {r.purpose && <p className="caption-4 text-ink-soft">{r.purpose}</p>}
          <p className="caption-5 text-ink-soft">Asked {fmtDate(r.createdAt)}{r.neededBy ? ` · needed by ${fmtDate(r.neededBy)}` : ''}</p>
        </div>
        <Badge tone={tone}>{label}</Badge>
      </div>
      <ul className="mt-2 space-y-1">
        {r.lines.map((l: any) => (
          <li key={l.id} className="flex flex-wrap items-center gap-2 rounded-lg bg-surface-sunken px-3 py-1.5">
            <span className="caption-4 min-w-0 flex-1 font-medium">{l.name}</span>
            <span className="caption-5 text-ink-soft">
              asked {qtyText(l.qtyRequested)}{l.qtyApproved != null ? ` · approved ${qtyText(l.qtyApproved)}` : ''}{l.qtyIssued ? ` · given ${qtyText(l.qtyIssued)}` : ''} {l.unit}
              {manager && ['pending', 'approved', 'partly_issued'].includes(r.status) ? ` · ${qtyText(l.inStock)} in store` : ''}
            </span>
            {mode && mode !== 'decline' && (
              <Input type="number" min={0} step="any" className="h-9 w-20" value={qty[l.id] ?? 0} onChange={(e) => setQty({ ...qty, [l.id]: Number(e.target.value) })} aria-label={`Quantity for ${l.name}`} />
            )}
          </li>
        ))}
      </ul>
      {r.decisionNote && <p className="caption-4 mt-1 text-ink-soft">Note: {r.decisionNote}</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        {manager && r.status === 'pending' && !mode && (
          <>
            <Button size="sm" onClick={() => start('approve')}><CheckCircle className="h-4 w-4" /> Approve</Button>
            <Button size="sm" variant="secondary" onClick={() => setMode('decline')}>Decline</Button>
          </>
        )}
        {manager && ['approved', 'partly_issued'].includes(r.status) && !mode && <Button size="sm" onClick={() => start('issue')}><ArrowUp className="h-4 w-4" /> Issue</Button>}
        {mode === 'approve' && <Button size="sm" loading={busy === 'a'} onClick={() => run('a', () => api.post(`/inventory/requisitions/${r.id}/decide`, { approve: true, lines: Object.entries(qty).map(([lineId, q]) => ({ lineId, qtyApproved: q })) }), 'Approved', onChanged)}>Approve these amounts</Button>}
        {mode === 'issue' && <Button size="sm" loading={busy === 'i'} onClick={() => run('i', () => api.post(`/inventory/requisitions/${r.id}/issue`, { lines: Object.entries(qty).map(([lineId, quantity]) => ({ lineId, quantity })) }), 'Issued. Stock updated.', onChanged)}>Issue now</Button>}
        {mode === 'decline' && (
          <div className="flex w-full flex-wrap gap-2">
            <Input className="min-w-0 flex-1" placeholder="Why? The requester sees this" value={note} onChange={(e) => setNote(e.target.value)} autoFocus />
            <Button size="sm" variant="danger" disabled={note.trim().length < 3} loading={busy === 'd'} onClick={() => run('d', () => api.post(`/inventory/requisitions/${r.id}/decide`, { approve: false, note }), 'Declined', onChanged)}>Decline</Button>
          </div>
        )}
        {mode && <Button size="sm" variant="ghost" onClick={() => setMode(null)}>Cancel</Button>}
        {!manager && r.status === 'pending' && <Button size="sm" variant="ghost" loading={busy === 'c'} onClick={() => run('c', () => api.post(`/inventory/requisitions/${r.id}/cancel`), 'Request withdrawn', onChanged)}>Withdraw</Button>}
      </div>
    </li>
  );
}

function RequisitionForm({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const cat = useApi<any[]>(`/inventory/catalogue?q=${encodeURIComponent(dq)}`);
  const [lines, setLines] = useState<{ item: any; quantity: number }[]>([]);
  const [f, setF] = useState({ department: '', purpose: '', neededBy: '' });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  async function submit() {
    setBusy(true);
    try {
      const r = await api.post<any>('/inventory/requisitions', { ...f, neededBy: f.neededBy || null, lines: lines.map((l) => ({ itemId: l.item.id, quantity: l.quantity })) });
      toast(`${r.number} sent to the store`);
      onDone();
      onClose();
    } catch (x) {
      setErr(x);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal open onClose={onClose} title="Request items">
      <div className="space-y-4">
        <div className="relative">
          <MagnifyingGlass className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" />
          <Input className="pl-9" placeholder="Find an item, e.g. markers" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <ul className="max-h-48 divide-y divide-surface-line overflow-y-auto rounded-xl border border-surface-line">
          {cat.data?.filter((i) => !lines.some((l) => l.item.id === i.id)).map((i) => (
            <li key={i.id}>
              <button className="flex w-full items-center gap-2 px-3 py-2.5 text-left hover:bg-surface-sunken" onClick={() => setLines([...lines, { item: i, quantity: 1 }])}>
                <span className="body-5 min-w-0 flex-1 truncate">{i.name}</span>
                {!i.inStock && <Badge tone="warn">Out of stock</Badge>}
                <Plus className="h-4 w-4 text-brand" />
              </button>
            </li>
          ))}
        </ul>
        {lines.length > 0 && (
          <ul className="space-y-2">
            {lines.map((l, idx) => (
              <li key={l.item.id} className="flex items-center gap-2">
                <span className="body-5 min-w-0 flex-1 truncate font-medium">{l.item.name}</span>
                <Input type="number" min={1} className="h-10 w-20" value={l.quantity} onChange={(e) => setLines(lines.map((x, i) => (i === idx ? { ...x, quantity: Number(e.target.value) } : x)))} aria-label="Quantity" />
                <span className="caption-5 w-14 text-ink-soft">{l.item.unit}</span>
                <button onClick={() => setLines(lines.filter((_, i) => i !== idx))} aria-label="Remove" className="text-ink-faint hover:text-bad"><Trash className="h-4 w-4" /></button>
              </li>
            ))}
          </ul>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label={say('Department')}><Input value={f.department} onChange={(e) => setF({ ...f, department: e.target.value })} placeholder="e.g. Languages" /></Field>
          <Field label="Needed by"><Input type="date" min={schoolToday()} value={f.neededBy} onChange={(e) => setF({ ...f, neededBy: e.target.value })} /></Field>
        </div>
        <Field label="What is it for?"><Input value={f.purpose} onChange={(e) => setF({ ...f, purpose: e.target.value })} placeholder="e.g. Form 3 chemistry practical" /></Field>
        {err ? <Alert tone="bad">{errText(err)}</Alert> : null}
        <Button className="w-full" size="lg" disabled={!lines.length} loading={busy} onClick={submit}>Send to the store</Button>
      </div>
    </Modal>
  );
}

// ═════════════ Purchase orders
function OrdersTab({ stores, onChanged }: { stores: any[]; onChanged: () => void }) {
  const { data, error, reload } = useApi<any[]>('/inventory/purchase-orders');
  const [creating, setCreating] = useState(false);
  const refresh = () => (reload(), onChanged());
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <Spinner />;
  return (
    <div className="space-y-4">
      <div className="flex justify-end"><Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> New order</Button></div>
      {!data.length ? (
        <EmptyState icon={<Truck />} title="No purchase orders yet" description="Draft an order, send it to the supplier, then record what arrives. Stock updates as you receive." />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">{data.map((p) => <OrderCard key={p.id} p={p} onChanged={refresh} />)}</div>
      )}
      {creating && <OrderForm stores={stores} onClose={() => setCreating(false)} onDone={refresh} />}
    </div>
  );
}

function OrderCard({ p, onChanged }: { p: any; onChanged: () => void }) {
  const { busy, run } = useRun();
  const [receiving, setReceiving] = useState(false);
  const [rx, setRx] = useState<Record<string, { quantity: number; batchNo: string; expiryDate: string }>>({});
  const [tone, label] = PO_STATUS[p.status];
  const startReceive = () => {
    setReceiving(true);
    setRx(Object.fromEntries(p.lines.map((l: any) => [l.id, { quantity: Math.max(0, l.qtyOrdered - l.qtyReceived), batchNo: '', expiryDate: '' }])));
  };
  const open = ['draft', 'sent', 'partly_received'].includes(p.status);
  return (
    <section className={clsx('card p-4 sm:p-5', !open && 'opacity-80')}>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="title-3 font-semibold">{p.number} · {p.supplier}</p>
          <p className="caption-4 text-ink-soft">{fmtMoney(p.total)} · {p.store ?? 'Home stores'}{p.expectedOn ? ` · expected ${fmtDate(p.expectedOn)}` : ''}</p>
        </div>
        <Badge tone={tone}>{label}</Badge>
      </div>
      <ul className="mt-3 space-y-1">
        {p.lines.map((l: any) => (
          <li key={l.id} className="rounded-lg bg-surface-sunken px-3 py-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="caption-4 min-w-0 flex-1 font-medium">{l.name}</span>
              <span className={clsx('caption-5 tabular-nums', l.qtyReceived >= l.qtyOrdered ? 'text-growth' : 'text-ink-soft')}>{qtyText(l.qtyReceived)} / {qtyText(l.qtyOrdered)} {l.unit} · {fmtMoney(l.unitCost)}</span>
            </div>
            {receiving && l.qtyReceived < l.qtyOrdered && (
              <div className="mt-1.5 grid grid-cols-3 gap-1.5">
                <Input type="number" min={0} step="any" className="h-9" value={rx[l.id]?.quantity ?? 0} onChange={(e) => setRx({ ...rx, [l.id]: { ...rx[l.id], quantity: Number(e.target.value) } })} aria-label="Arrived" />
                {l.tracksBatches && (
                  <>
                    <Input className="h-9" placeholder="Batch" value={rx[l.id]?.batchNo ?? ''} onChange={(e) => setRx({ ...rx, [l.id]: { ...rx[l.id], batchNo: e.target.value } })} />
                    <Input type="date" className="h-9" value={rx[l.id]?.expiryDate ?? ''} onChange={(e) => setRx({ ...rx, [l.id]: { ...rx[l.id], expiryDate: e.target.value } })} aria-label="Expiry" />
                  </>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
      <div className="mt-3 flex flex-wrap gap-2">
        {p.status === 'draft' && <Button size="sm" loading={busy === 's'} onClick={() => run('s', () => api.post(`/inventory/purchase-orders/${p.id}/send`), `Marked as sent${p.supplierPhone ? `. Call ${p.supplierPhone} to confirm.` : ''}`, onChanged)}><PaperPlaneTilt className="h-4 w-4" /> Mark as sent</Button>}
        {['sent', 'partly_received'].includes(p.status) && !receiving && <Button size="sm" onClick={startReceive}><ArrowDown className="h-4 w-4" /> Record delivery</Button>}
        {receiving && (
          <>
            <Button size="sm" loading={busy === 'r'} onClick={() => run('r', () => api.post(`/inventory/purchase-orders/${p.id}/receive`, { lines: Object.entries(rx).map(([lineId, v]) => ({ lineId, quantity: v.quantity, batchNo: v.batchNo || undefined, expiryDate: v.expiryDate || undefined })) }), 'Delivery recorded. Stock updated.', () => (setReceiving(false), onChanged()))}>Save delivery</Button>
            <Button size="sm" variant="ghost" onClick={() => setReceiving(false)}>Cancel</Button>
          </>
        )}
        {['draft', 'sent'].includes(p.status) && !receiving && <Button size="sm" variant="ghost" loading={busy === 'c'} onClick={() => confirm(`Cancel ${p.number}?`) && run('c', () => api.post(`/inventory/purchase-orders/${p.id}/cancel`), 'Order cancelled', onChanged)}>Cancel order</Button>}
      </div>
    </section>
  );
}

function OrderForm({ stores, onClose, onDone }: { stores: any[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const suppliers = useApi<any[]>('/inventory/suppliers');
  const items = useApi<any[]>('/inventory/items');
  const [f, setF] = useState({ supplierId: '', storeId: '', expectedOn: '', notes: '' });
  const [lines, setLines] = useState<{ itemId: string; quantity: number; unitCost: number }[]>([]);
  const [pick, setPick] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const byId = useMemo(() => new Map((items.data ?? []).map((i) => [i.id, i])), [items.data]);
  const total = lines.reduce((a, l) => a + l.quantity * l.unitCost, 0);
  useEffect(() => {
    if (!f.supplierId && suppliers.data?.[0]) setF((x) => ({ ...x, supplierId: suppliers.data![0].id }));
  }, [suppliers.data, f.supplierId]);
  async function submit() {
    setBusy(true);
    try {
      const r = await api.post<any>('/inventory/purchase-orders', { ...f, storeId: f.storeId || null, expectedOn: f.expectedOn || null, lines });
      toast(`${r.number} drafted`);
      onDone();
      onClose();
    } catch (x) {
      setErr(x);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal open onClose={onClose} title="New purchase order" wide>
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Supplier" error={fieldError(err, 'supplierId')}><Select value={f.supplierId} onChange={(e) => setF({ ...f, supplierId: e.target.value })}>{suppliers.data?.filter((s) => s.active).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
          <Field label="Deliver to"><Select value={f.storeId} onChange={(e) => setF({ ...f, storeId: e.target.value })}><option value="">Each item’s home store</option>{stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
          <Field label="Expected"><Input type="date" value={f.expectedOn} onChange={(e) => setF({ ...f, expectedOn: e.target.value })} /></Field>
        </div>
        <div className="flex gap-2">
          <Select value={pick} onChange={(e) => setPick(e.target.value)} className="min-w-0 flex-1" aria-label="Item">
            <option value="">Add an item…</option>
            {items.data?.filter((i) => i.active && !lines.some((l) => l.itemId === i.id)).map((i) => <option key={i.id} value={i.id}>{i.name}{i.low ? ' (low)' : ''}</option>)}
          </Select>
          <Button variant="secondary" disabled={!pick} onClick={() => { const it = byId.get(pick); setLines([...lines, { itemId: pick, quantity: Math.max(1, Math.ceil((it?.reorderLevel ?? 1) * 2 - (it?.quantity ?? 0))), unitCost: it?.lastCost ?? 0 }]); setPick(''); }}>Add</Button>
        </div>
        {lines.length > 0 && (
          <ul className="space-y-2">
            {lines.map((l, idx) => (
              <li key={l.itemId} className="grid grid-cols-[1fr_4.5rem_5.5rem_1.5rem] items-center gap-2">
                <span className="body-5 min-w-0 truncate">{byId.get(l.itemId)?.name}</span>
                <Input type="number" min={1} className="h-10" value={l.quantity} onChange={(e) => setLines(lines.map((x, i) => (i === idx ? { ...x, quantity: Number(e.target.value) } : x)))} aria-label="Quantity" />
                <Input type="number" min={0} className="h-10" value={l.unitCost} onChange={(e) => setLines(lines.map((x, i) => (i === idx ? { ...x, unitCost: Number(e.target.value) } : x)))} aria-label="Unit cost" />
                <button onClick={() => setLines(lines.filter((_, i) => i !== idx))} aria-label="Remove" className="text-ink-faint hover:text-bad"><Trash className="h-4 w-4" /></button>
              </li>
            ))}
            <li className="flex justify-between border-t border-surface-line pt-2 body-5 font-semibold"><span>Total</span><span>{fmtMoney(total)}</span></li>
          </ul>
        )}
        {err ? <Alert tone="bad">{errText(err)}</Alert> : null}
        <Button className="w-full" disabled={!lines.length || !f.supplierId} loading={busy} onClick={submit}>Save as draft</Button>
      </div>
    </Modal>
  );
}

// ═════════════ Suppliers
function SuppliersTab() {
  const { data, error, reload } = useApi<any[]>('/inventory/suppliers');
  const [adding, setAdding] = useState(false);
  const toast = useToast();
  const [f, setF] = useState({ name: '', contactPerson: '', phone: '', email: '', kraPin: '', supplies: '' });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try {
      await api.post('/inventory/suppliers', f);
      toast(`${f.name} added`);
      setAdding(false);
      setF({ name: '', contactPerson: '', phone: '', email: '', kraPin: '', supplies: '' });
      reload();
    } catch (x) {
      setErr(x);
    } finally {
      setBusy(false);
    }
  }
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <Spinner />;
  return (
    <Section title={`Suppliers · ${data.length}`} action={<Button size="sm" onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> Add</Button>}>
      {!data.length ? (
        <EmptyState icon={<Storefront />} title="No suppliers yet" />
      ) : (
        <ul className="divide-y divide-surface-line">
          {data.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 sm:px-5">
              <div className="min-w-0 flex-1 basis-48">
                <p className="body-5 font-semibold">{s.name}</p>
                <p className="caption-5 text-ink-soft">{[s.contactPerson, s.supplies].filter(Boolean).join(' · ')}</p>
              </div>
              <span className="caption-4 text-ink-soft">{s.orders} orders{s.kraPin ? ` · PIN ${s.kraPin}` : ''}</span>
              {s.phone && <a href={`tel:${s.phone}`} className="caption-4 font-semibold text-brand">{s.phone}</a>}
            </li>
          ))}
        </ul>
      )}
      {adding && (
        <Modal open onClose={() => setAdding(false)} title="Add a supplier">
          <div className="space-y-3">
            <Field label="Business name" error={fieldError(err, 'name')}><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Contact person"><Input value={f.contactPerson} onChange={(e) => setF({ ...f, contactPerson: e.target.value })} /></Field>
              <Field label="Phone"><Input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="07XX XXX XXX" /></Field>
              <Field label="Email" error={fieldError(err, 'email')}><Input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
              <Field label="KRA PIN" error={fieldError(err, 'kraPin')}><Input value={f.kraPin} onChange={(e) => setF({ ...f, kraPin: e.target.value })} placeholder="P051234567X" /></Field>
            </div>
            <Field label="What they supply"><Input value={f.supplies} onChange={(e) => setF({ ...f, supplies: e.target.value })} placeholder="e.g. Stationery and toner" /></Field>
            {err && !fieldError(err, 'name') && !fieldError(err, 'kraPin') ? <Alert tone="bad">{errText(err)}</Alert> : null}
            <Button className="w-full" loading={busy} disabled={f.name.trim().length < 2} onClick={save}>Save</Button>
          </div>
        </Modal>
      )}
    </Section>
  );
}

// ═════════════ Assets
function AssetsTab() {
  const { data, error, reload } = useApi<any[]>('/inventory/assets');
  const staff = useApi<any[]>('/inventory/staff');
  const { busy, run } = useRun();
  const [adding, setAdding] = useState(false);
  const [issuing, setIssuing] = useState<any>(null);
  const [who, setWho] = useState('');
  const [due, setDue] = useState('');
  const [q, setQ] = useState('');
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <Spinner />;
  const list = data.filter((a) => !q || `${a.tag} ${a.name} ${a.location ?? ''} ${a.holder ?? ''}`.toLowerCase().includes(q.toLowerCase()));
  const out = data.filter((a) => a.loanId).length;
  return (
    <Section title={`Asset register · ${data.length}`} action={<Button size="sm" onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> Add asset</Button>}>
      <div className="flex flex-wrap items-center gap-2 border-b border-surface-line px-4 py-3 sm:px-5">
        <div className="relative min-w-0 flex-1 basis-48">
          <MagnifyingGlass className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" />
          <Input className="pl-9" placeholder="Tag, name, room or person" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <span className="caption-4 text-ink-soft">{out} out with staff</span>
      </div>
      <ul className="divide-y divide-surface-line">
        {list.map((a) => (
          <li key={a.id} className={clsx('flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 sm:px-5', a.condition === 'disposed' && 'opacity-50')}>
            <span className="rounded-lg bg-sky-soft p-2 text-brand"><Laptop className="h-4 w-4" /></span>
            <div className="min-w-0 flex-1 basis-40">
              <p className="body-5 truncate font-semibold">{a.name}</p>
              <p className="caption-5 text-ink-soft">{a.tag} · {ASSET_CAT[a.category]} · {a.location ?? 'No location'}{a.custodian ? ` · custodian ${a.custodian}` : ''}</p>
              {a.holder && <p className={clsx('caption-4', a.overdue ? 'font-semibold text-bad' : 'text-brand')}>With {a.holder}{a.dueOn ? ` · ${a.overdue ? 'was due' : 'due'} ${fmtDate(a.dueOn)}` : ''}</p>}
            </div>
            <Badge tone={CONDITION[a.condition]}>{a.condition}</Badge>
            {a.loanId ? (
              <Button size="sm" variant="secondary" loading={busy === a.id} onClick={() => run(a.id, () => api.post(`/inventory/assets/${a.id}/return`, { condition: a.condition === 'new' ? 'good' : a.condition }), 'Returned', reload)}>Returned</Button>
            ) : !['broken', 'disposed'].includes(a.condition) ? (
              <Button size="sm" variant="ghost" onClick={() => (setIssuing(a), setWho(''), setDue(''))}>Lend</Button>
            ) : null}
          </li>
        ))}
      </ul>
      {issuing && (
        <Modal open onClose={() => setIssuing(null)} title={`Lend ${issuing.name}`}>
          <div className="space-y-3">
            <Field label="To"><Select value={who} onChange={(e) => setWho(e.target.value)}><option value="">Choose a staff member</option>{staff.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
            <Field label="Return by (optional)"><Input type="date" min={schoolToday()} value={due} onChange={(e) => setDue(e.target.value)} /></Field>
            <Button className="w-full" disabled={!who} loading={busy === 'lend'} onClick={() => run('lend', () => api.post(`/inventory/assets/${issuing.id}/issue`, { staffId: who, dueOn: due || null }), 'Lent out', () => (setIssuing(null), reload()))}>Lend</Button>
          </div>
        </Modal>
      )}
      {adding && <AssetForm staff={staff.data ?? []} onClose={() => setAdding(false)} onDone={reload} />}
    </Section>
  );
}

function AssetForm({ staff, onClose, onDone }: { staff: any[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({ tag: '', name: '', category: 'ict', serialNo: '', location: '', custodianId: '', condition: 'good', purchasedOn: '', cost: '' });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try {
      await api.post('/inventory/assets', { ...f, custodianId: f.custodianId || null, purchasedOn: f.purchasedOn || null, cost: f.cost === '' ? null : Number(f.cost) });
      toast(`${f.tag.toUpperCase()} added to the register`);
      onDone();
      onClose();
    } catch (x) {
      setErr(x);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal open onClose={onClose} title="Add an asset">
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Tag number" error={fieldError(err, 'tag')}><Input value={f.tag} onChange={(e) => setF({ ...f, tag: e.target.value })} placeholder="e.g. ICT/0012" /></Field>
          <Field label="Type"><Select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{Object.entries(ASSET_CAT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
        </div>
        <Field label="What is it?" error={fieldError(err, 'name')}><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Epson projector" /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Where is it?"><Input value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} placeholder="e.g. Staffroom" /></Field>
          <Field label="Condition"><Select value={f.condition} onChange={(e) => setF({ ...f, condition: e.target.value })}>{Object.keys(CONDITION).map((k) => <option key={k} value={k}>{k}</option>)}</Select></Field>
          <Field label="Serial number"><Input value={f.serialNo} onChange={(e) => setF({ ...f, serialNo: e.target.value })} /></Field>
          <Field label="Cost"><Input type="number" min={0} value={f.cost} onChange={(e) => setF({ ...f, cost: e.target.value })} /></Field>
        </div>
        <Field label="Custodian"><Select value={f.custodianId} onChange={(e) => setF({ ...f, custodianId: e.target.value })}><option value="">Nobody named</option>{staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
        {err && !fieldError(err, 'tag') && !fieldError(err, 'name') ? <Alert tone="bad">{errText(err)}</Alert> : null}
        <Button className="w-full" loading={busy} disabled={!f.tag || !f.name} onClick={save}>Save</Button>
      </div>
    </Modal>
  );
}

// ═════════════ Reports
function ReportsTab() {
  const [month, setMonth] = useState(schoolToday().slice(0, 7));
  const val = useApi<any>('/inventory/reports/valuation');
  const cons = useApi<any>(`/inventory/reports/consumption?month=${month}`);
  const top = cons.data?.byDepartment ?? [];
  const max = Math.max(1, ...top.map((d: any) => d.value));
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Section title="Stock value" action={<a href="/api/inventory/reports/valuation?format=csv" className="inline-flex items-center gap-1 text-sm font-semibold text-brand"><DownloadSimple className="h-4 w-4" /> CSV</a>}>
        {!val.data ? (
          <div className="p-5"><Spinner /></div>
        ) : (
          <div className="p-5">
            <p className="heading-4">{fmtMoney(val.data.total)}</p>
            <p className="caption-4 text-ink-soft">Every item on the shelves at its latest purchase price.</p>
            <ul className="mt-4 space-y-1.5">
              {Object.entries(val.data.rows.reduce((a: Record<string, number>, r: any) => ((a[r.category] = (a[r.category] ?? 0) + r.value), a), {}))
                .sort((a: any, b: any) => b[1] - a[1])
                .map(([k, v]: any) => (
                  <li key={k} className="flex items-center gap-2">
                    <span className="caption-4 w-24 shrink-0">{CATEGORY[k] ?? k}</span>
                    <span className="h-2 flex-1 overflow-hidden rounded-full bg-navy/5"><span className="block h-full rounded-full bg-brand" style={{ width: `${(100 * v) / val.data.total}%` }} /></span>
                    <span className="caption-4 w-24 shrink-0 text-right tabular-nums">{fmtMoney(v)}</span>
                  </li>
                ))}
            </ul>
          </div>
        )}
      </Section>
      <Section title="Where did the stock go?" action={<a href={`/api/inventory/reports/consumption?month=${month}&format=csv`} className="inline-flex items-center gap-1 text-sm font-semibold text-brand"><DownloadSimple className="h-4 w-4" /> CSV</a>}>
        <div className="space-y-4 p-5">
          <Input type="month" value={month} max={schoolToday().slice(0, 7)} onChange={(e) => setMonth(e.target.value)} aria-label="Month" className="w-auto" />
          {!cons.data ? (
            <Spinner />
          ) : !cons.data.byItem.length ? (
            <p className="body-5 text-ink-soft">Nothing was issued in this month.</p>
          ) : (
            <>
              <p className="heading-5">{fmtMoney(cons.data.total)} <span className="body-5 text-ink-soft">issued</span></p>
              <ul className="space-y-1.5">
                {top.map((d: any) => (
                  <li key={d.department} className="flex items-center gap-2">
                    <span className="caption-4 w-24 shrink-0 truncate">{d.department}</span>
                    <span className="h-2 flex-1 overflow-hidden rounded-full bg-navy/5"><span className="block h-full rounded-full bg-growth" style={{ width: `${(100 * d.value) / max}%` }} /></span>
                    <span className="caption-4 w-24 shrink-0 text-right tabular-nums">{fmtMoney(d.value)}</span>
                  </li>
                ))}
              </ul>
              <ul className="-mx-5 divide-y divide-surface-line border-t border-surface-line">
                {cons.data.byItem.slice(0, 8).map((i: any) => (
                  <li key={i.id} className="flex items-center gap-2 px-5 py-2">
                    <span className="body-5 min-w-0 flex-1 truncate">{i.name}</span>
                    <span className="caption-4 text-ink-soft">{qtyText(i.quantity)} {i.unit}</span>
                    <span className="caption-4 w-20 text-right font-semibold tabular-nums">{fmtMoney(i.value)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </Section>
    </div>
  );
}

// ═════════════ Kitchen (read-only, managed in Meals)
function KitchenTab({ rows }: { rows: any[] }) {
  return (
    <Section title={<span className="flex items-center gap-2"><ForkKnife className="h-4 w-4" /> Kitchen store</span>} action={<Link to="/app/meals?tab=stock" className="text-sm font-semibold text-brand">Manage in Meals</Link>}>
      <p className="caption-4 border-b border-surface-line px-5 py-2 text-ink-soft">Food stock is kept by the kitchen. Shown here so the whole store is in one place.</p>
      <ul className="divide-y divide-surface-line">
        {rows.map((k) => {
          const low = k.reorderLevel > 0 && k.quantity <= k.reorderLevel;
          return (
            <li key={k.id} className="flex items-center gap-3 px-4 py-2.5 sm:px-5">
              <span className="body-5 min-w-0 flex-1">{k.name}</span>
              <span className={clsx('body-5 font-semibold tabular-nums', low && 'text-bad')}>{qtyText(k.quantity)} <span className="caption-5 font-normal text-ink-soft">{k.unit}</span></span>
              {low && <Badge tone="bad">Low</Badge>}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
