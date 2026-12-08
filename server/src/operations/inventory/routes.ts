import { Hono } from 'hono';
import { z } from 'zod';
import { requirePerm, requireTenant, tenant, audit, can, myStaffId, type Env, type TenantAuth } from '../../core/identity/context.js';
import { body, query, HttpError, zDate, zUuid, forbidden, isUniqueViolation, zEmail } from '../../core/lib/http.js';
import { addDays, localDate } from '../../core/lib/time.js';
import type { Tx } from '../../core/db/client.js';

/**
 * Stores & inventory: item catalogue, stock by store with batches and expiry, movements
 * (receive, issue, adjust, transfer), requisitions, suppliers, purchase orders, valuation,
 * monthly consumption and a light asset register. Kitchen food stock stays in the campus
 * module (kitchen_stock) and is shown here read-only.
 *
 * inventory.manage runs the stores. Any staff member may raise a requisition and follow it.
 * Stock never goes below zero: every decrease is checked first (409) and the table refuses it too.
 */
export const inventoryRoutes = new Hono<Env>();

const rows = async <T = any>(tx: Tx, sql: string, params: unknown[] = []) => (await tx.query<T>(sql, params)).rows;
const one = async <T = any>(tx: Tx, sql: string, params: unknown[] = []) => (await tx.query<T>(sql, params)).rows[0] as T | undefined;
const zOptText = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));
const zQty = z.coerce.number().positive('Enter a quantity above zero').max(1_000_000);
const zMoney = z.coerce.number().min(0).max(100_000_000);
const CATEGORIES = ['stationery', 'lab', 'cleaning', 'exams', 'sports', 'food', 'ict', 'maintenance', 'medical', 'uniform', 'other'] as const;
const ASSET_CATEGORIES = ['ict', 'furniture', 'lab', 'sports', 'kitchen', 'vehicle', 'music', 'other'] as const;
const CONDITIONS = ['new', 'good', 'fair', 'poor', 'broken', 'disposed'] as const;
const num = (v: unknown) => Number(v ?? 0);
const round2 = (n: number) => Math.round(n * 100) / 100;

function csv(rowsIn: (string | number | null)[][]) {
  return rowsIn.map((r) => r.map((v) => (v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v))).join(',')).join('\r\n') + '\r\n';
}

async function nextNumber(tx: Tx, table: 'inv_requisitions' | 'inv_purchase_orders', prefix: string) {
  const r = await one<{ n: number }>(tx, `select coalesce(max(nullif(substring(number from '([0-9]+)$'), '')::int), 0) + 1 as n from ${table}`);
  return `${prefix}-${String(r!.n).padStart(4, '0')}`;
}

// ═════════════════════════════ Stock engine
interface Delta {
  itemId: string;
  storeId: string;
  kind: 'receive' | 'issue' | 'adjust' | 'transfer_out' | 'transfer_in';
  qty: number; // signed
  unitCost?: number | null;
  batchNo?: string | null;
  expiryDate?: string | null;
  requisitionId?: string | null;
  poId?: string | null;
  staffId?: string | null;
  department?: string | null;
  note?: string | null;
}

/**
 * Applies one stock change. Decreases are taken from batches earliest expiry first (FEFO) for
 * batch-tracked items. Throws 409 rather than letting stock go below zero.
 */
async function applyDelta(tx: Tx, auth: TenantAuth, d: Delta): Promise<{ batches: { batchNo: string; expiryDate: string | null; qty: number }[] }> {
  const item = await one<{ name: string; unit: string; tracks_batches: boolean; last_cost: string }>(tx, `select name, unit, tracks_batches, last_cost from inv_items where id = $1`, [d.itemId]);
  if (!item) throw new HttpError(404, 'Item not found');
  if (!(await one(tx, `select 1 from inv_stores where id = $1`, [d.storeId]))) throw new HttpError(404, 'Store not found');
  const cur = await one<{ quantity: string }>(tx, `select quantity from inv_stock where item_id = $1 and store_id = $2 for update`, [d.itemId, d.storeId]);
  const have = num(cur?.quantity);
  const after = round2(have + d.qty);
  if (after < 0) throw new HttpError(409, `Only ${have} ${item.unit} of ${item.name} in this store`, { quantity: [`Only ${have} ${item.unit} available`] });
  await tx.query(
    `insert into inv_stock (institution_id, item_id, store_id, quantity, updated_at) values ($1,$2,$3,$4,now())
     on conflict (item_id, store_id) do update set quantity = excluded.quantity, updated_at = now()`,
    [auth.institutionId, d.itemId, d.storeId, after],
  );
  const moved: { batchNo: string; expiryDate: string | null; qty: number }[] = [];
  let batchId: string | null = null;
  if (item.tracks_batches) {
    if (d.qty > 0) {
      const batchNo = d.batchNo || `B${localDate().replace(/-/g, '')}`;
      const existing = await one<{ id: string }>(tx, `select id from inv_batches where item_id = $1 and store_id = $2 and batch_no = $3 and expiry_date is not distinct from $4::date`, [d.itemId, d.storeId, batchNo, d.expiryDate ?? null]);
      if (existing) {
        await tx.query(`update inv_batches set quantity = quantity + $2 where id = $1`, [existing.id, d.qty]);
        batchId = existing.id;
      } else
        batchId = (await one<{ id: string }>(tx, `insert into inv_batches (institution_id, item_id, store_id, batch_no, expiry_date, quantity) values ($1,$2,$3,$4,$5,$6) returning id`, [auth.institutionId, d.itemId, d.storeId, batchNo, d.expiryDate ?? null, d.qty]))!.id;
      moved.push({ batchNo, expiryDate: d.expiryDate ?? null, qty: d.qty });
    } else {
      let left = -d.qty;
      const batches = await rows<{ id: string; batch_no: string; expiry: string | null; quantity: string }>(
        tx,
        `select id, batch_no, expiry_date::text as expiry, quantity from inv_batches where item_id = $1 and store_id = $2 and quantity > 0 order by expiry_date nulls last, received_at`,
        [d.itemId, d.storeId],
      );
      for (const b of batches) {
        if (left <= 0) break;
        const take = Math.min(left, num(b.quantity));
        await tx.query(`update inv_batches set quantity = quantity - $2 where id = $1`, [b.id, take]);
        moved.push({ batchNo: b.batch_no, expiryDate: b.expiry, qty: take });
        batchId ??= b.id;
        left = round2(left - take);
      }
    }
  }
  const unitCost = d.unitCost ?? num(item.last_cost);
  await tx.query(
    `insert into inv_movements (institution_id, item_id, store_id, kind, quantity, unit_cost, batch_id, requisition_id, po_id, issued_to_staff_id, department, note, recorded_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [auth.institutionId, d.itemId, d.storeId, d.kind, d.qty, unitCost, batchId, d.requisitionId ?? null, d.poId ?? null, d.staffId ?? null, d.department ?? null, d.note ?? null, auth.user.id],
  );
  if (d.kind === 'receive' && d.unitCost != null && d.unitCost > 0) await tx.query(`update inv_items set last_cost = $2 where id = $1`, [d.itemId, d.unitCost]);
  return { batches: moved };
}

async function homeStore(tx: Tx, itemId: string, storeId?: string | null) {
  if (storeId) return storeId;
  const r = await one<{ store_id: string | null }>(tx, `select store_id from inv_items where id = $1`, [itemId]);
  if (!r) throw new HttpError(404, 'Item not found');
  if (r.store_id) return r.store_id;
  const s = await one<{ id: string }>(tx, `select id from inv_stores order by kind = 'general' desc, name limit 1`);
  if (!s) throw new HttpError(422, 'Create a store first');
  return s.id;
}

// ═════════════════════════════ Overview
inventoryRoutes.get('/inventory', async (c) => {
  const auth = requirePerm(c, 'inventory.manage');
  const data = await tenant(auth, async (tx) => {
    const today = localDate();
    const stores = await rows(
      tx,
      `select s.id, s.name, s.kind, s.keeper_staff_id as "keeperId", k.full_name as "keeper",
         (select count(*)::int from inv_stock st where st.store_id = s.id and st.quantity > 0) as items,
         (select coalesce(sum(st.quantity * i.last_cost), 0)::float from inv_stock st join inv_items i on i.id = st.item_id where st.store_id = s.id) as value
       from inv_stores s left join staff k on k.id = s.keeper_staff_id order by s.name`,
    );
    const lowStock = await rows(
      tx,
      `select i.id, i.name, i.unit, i.category, i.reorder_level::float as "reorderLevel", coalesce(sum(st.quantity), 0)::float as quantity
       from inv_items i left join inv_stock st on st.item_id = i.id where i.active and i.reorder_level > 0
       group by i.id having coalesce(sum(st.quantity), 0) <= i.reorder_level order by coalesce(sum(st.quantity), 0) / i.reorder_level, i.name`,
    );
    const expiring = await rows(
      tx,
      `select b.id, i.id as "itemId", i.name, i.unit, b.batch_no as "batchNo", b.expiry_date::text as "expiryDate", b.quantity::float as quantity, s.name as store,
         (b.expiry_date - $1::date) as "daysLeft"
       from inv_batches b join inv_items i on i.id = b.item_id join inv_stores s on s.id = b.store_id
       where b.quantity > 0 and b.expiry_date is not null and b.expiry_date <= $2::date order by b.expiry_date`,
      [today, addDays(today, 60)],
    );
    const recent = await rows(
      tx,
      `select m.id, m.kind, m.quantity::float as quantity, i.name, i.unit, s.name as store, m.department, st.full_name as "issuedTo", m.note, m.recorded_at as "recordedAt", u.full_name as "recordedBy"
       from inv_movements m join inv_items i on i.id = m.item_id join inv_stores s on s.id = m.store_id left join staff st on st.id = m.issued_to_staff_id left join users u on u.id = m.recorded_by
       order by m.recorded_at desc limit 15`,
    );
    const counts = (await one<any>(
      tx,
      `select (select count(*)::int from inv_items where active) as items,
         (select coalesce(sum(st.quantity * i.last_cost), 0)::float from inv_stock st join inv_items i on i.id = st.item_id) as value,
         (select count(*)::int from inv_requisitions where status in ('pending')) as "pendingRequisitions",
         (select count(*)::int from inv_requisitions where status in ('approved','partly_issued')) as "toIssue",
         (select count(*)::int from inv_purchase_orders where status in ('draft','sent','partly_received')) as "openOrders",
         (select count(*)::int from inv_assets where condition <> 'disposed') as assets,
         (select count(*)::int from inv_asset_loans where returned_at is null) as "assetsOut",
         (select count(*)::int from inv_asset_loans where returned_at is null and due_on < $1) as "assetsOverdue"`,
      [today],
    ))!;
    const kitchen = await rows(tx, `select id, name, unit, quantity::float as quantity, reorder_level::float as "reorderLevel", updated_at as "updatedAt" from kitchen_stock order by quantity <= reorder_level desc, name`);
    return { today, stores, counts: { ...counts, lowStock: lowStock.length, expiring: expiring.length }, lowStock, expiring, recent, kitchen };
  });
  return c.json(data);
});

// ═════════════════════════════ Stores
const zStore = z.object({ name: z.string().trim().min(2, 'Name the store').max(60), kind: z.enum(['general', 'lab', 'sports', 'exams', 'ict', 'cleaning', 'other']).default('general'), keeperId: zUuid.nullable().optional() });
inventoryRoutes.post('/inventory/stores', async (c) => {
  const auth = requirePerm(c, 'inventory.manage');
  const input = await body(c, zStore);
  try {
    const row = await tenant(auth, async (tx) => {
      const s = await one(tx, `insert into inv_stores (institution_id, name, kind, keeper_staff_id) values ($1,$2,$3,$4) returning id`, [auth.institutionId, input.name, input.kind, input.keeperId ?? null]);
      await audit(tx, auth, 'inventory.store_added', 'inv_store', s.id, { name: input.name });
      return s;
    });
    return c.json(row, 201);
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'A store with that name already exists', { name: ['Already used'] });
    throw e;
  }
});

// ═════════════════════════════ Items
inventoryRoutes.get('/inventory/items', async (c) => {
  const auth = requirePerm(c, 'inventory.manage');
  const q = query(c, z.object({ q: z.string().trim().max(60).optional(), category: z.enum(CATEGORIES).optional(), storeId: zUuid.optional() }));
  const data = await tenant(auth, async (tx) => {
    const items = await rows(
      tx,
      `select i.id, i.name, i.sku, i.category, i.unit, i.reorder_level::float as "reorderLevel", i.store_id as "storeId", s.name as "storeName", i.tracks_batches as "tracksBatches",
         i.last_cost::float as "lastCost", i.active,
         coalesce((select sum(st.quantity) from inv_stock st where st.item_id = i.id and ($4::uuid is null or st.store_id = $4)), 0)::float as quantity,
         (select min(b.expiry_date)::text from inv_batches b where b.item_id = i.id and b.quantity > 0 and b.expiry_date is not null) as "nextExpiry"
       from inv_items i left join inv_stores s on s.id = i.store_id
       where ($1 = '' or i.name ilike '%' || $1 || '%' or i.sku ilike $1 || '%') and ($2::text is null or i.category = $2)
         and ($4::uuid is null or i.store_id = $4 or exists (select 1 from inv_stock st where st.item_id = i.id and st.store_id = $4 and st.quantity > 0))
       order by i.active desc, i.category, i.name limit $3`,
      [q.q ?? '', q.category ?? null, 500, q.storeId ?? null],
    );
    for (const i of items) {
      i.value = round2(i.quantity * i.lastCost);
      i.low = i.reorderLevel > 0 && i.quantity <= i.reorderLevel;
    }
    return items;
  });
  return c.json(data);
});

const zItem = z.object({
  name: z.string().trim().min(2, 'Name the item').max(80),
  sku: zOptText(40),
  category: z.enum(CATEGORIES),
  unit: z.string().trim().min(1, 'Unit, e.g. pcs, reams, litres').max(20),
  reorderLevel: z.coerce.number().min(0).max(1_000_000).default(0),
  storeId: zUuid.nullable().optional(),
  tracksBatches: z.boolean().default(false),
  lastCost: zMoney.default(0),
  active: z.boolean().optional(),
});

inventoryRoutes.post('/inventory/items', async (c) => {
  const auth = requirePerm(c, 'inventory.manage');
  const input = await body(c, zItem);
  try {
    const row = await tenant(auth, async (tx) => {
      const i = await one(
        tx,
        `insert into inv_items (institution_id, name, sku, category, unit, reorder_level, store_id, tracks_batches, last_cost) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
        [auth.institutionId, input.name, input.sku, input.category, input.unit, input.reorderLevel, input.storeId ?? null, input.tracksBatches, input.lastCost],
      );
      await audit(tx, auth, 'inventory.item_added', 'inv_item', i.id, { name: input.name });
      return i;
    });
    return c.json(row, 201);
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'An item with that name already exists', { name: ['Already in the catalogue'] });
    throw e;
  }
});

inventoryRoutes.patch('/inventory/items/:id', async (c) => {
  const auth = requirePerm(c, 'inventory.manage');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, zItem.partial());
  await tenant(auth, async (tx) => {
    const r = await tx.query(
      `update inv_items set name = coalesce($2, name), sku = case when $3::boolean then $4 else sku end, category = coalesce($5, category), unit = coalesce($6, unit),
         reorder_level = coalesce($7, reorder_level), store_id = case when $8::boolean then $9::uuid else store_id end, tracks_batches = coalesce($10, tracks_batches),
         last_cost = coalesce($11, last_cost), active = coalesce($12, active) where id = $1`,
      [id, input.name ?? null, input.sku !== undefined, input.sku ?? null, input.category ?? null, input.unit ?? null, input.reorderLevel ?? null, input.storeId !== undefined, input.storeId ?? null, input.tracksBatches ?? null, input.lastCost ?? null, input.active ?? null],
    );
    if (!r.affectedRows) throw new HttpError(404, 'Item not found');
    await audit(tx, auth, 'inventory.item_updated', 'inv_item', id, input);
  });
  return c.json({ ok: true });
});

inventoryRoutes.get('/inventory/items/:id', async (c) => {
  const auth = requirePerm(c, 'inventory.manage');
  const id = zUuid.parse(c.req.param('id'));
  const data = await tenant(auth, async (tx) => {
    const item = await one(
      tx,
      `select i.id, i.name, i.sku, i.category, i.unit, i.reorder_level::float as "reorderLevel", i.store_id as "storeId", i.tracks_batches as "tracksBatches", i.last_cost::float as "lastCost", i.active
       from inv_items i where i.id = $1`,
      [id],
    );
    if (!item) throw new HttpError(404, 'Item not found');
    const stock = await rows(tx, `select s.id as "storeId", s.name as store, st.quantity::float as quantity from inv_stock st join inv_stores s on s.id = st.store_id where st.item_id = $1 order by s.name`, [id]);
    const batches = await rows(
      tx,
      `select b.id, b.batch_no as "batchNo", b.expiry_date::text as "expiryDate", b.quantity::float as quantity, s.name as store from inv_batches b join inv_stores s on s.id = b.store_id
       where b.item_id = $1 and b.quantity > 0 order by b.expiry_date nulls last`,
      [id],
    );
    const movements = await rows(
      tx,
      `select m.id, m.kind, m.quantity::float as quantity, m.unit_cost::float as "unitCost", s.name as store, m.department, st.full_name as "issuedTo", m.note, m.recorded_at as "recordedAt", u.full_name as "recordedBy"
       from inv_movements m join inv_stores s on s.id = m.store_id left join staff st on st.id = m.issued_to_staff_id left join users u on u.id = m.recorded_by
       where m.item_id = $1 order by m.recorded_at desc limit 50`,
      [id],
    );
    return { item, stock, batches, movements };
  });
  return c.json(data);
});

// ═════════════════════════════ Movements: receive, issue, adjust, transfer
const zMovement = z.object({
  kind: z.enum(['receive', 'issue', 'adjust', 'transfer']),
  itemId: zUuid,
  storeId: zUuid.optional(),
  toStoreId: zUuid.optional(),
  quantity: z.coerce.number().refine((n) => n !== 0 && Math.abs(n) <= 1_000_000, 'Enter a quantity'),
  unitCost: zMoney.optional(),
  batchNo: zOptText(40),
  expiryDate: zDate.optional().nullable(),
  department: zOptText(60),
  issuedToStaffId: zUuid.nullable().optional(),
  note: zOptText(300),
});

inventoryRoutes.post('/inventory/movements', async (c) => {
  const auth = requirePerm(c, 'inventory.manage');
  const input = await body(c, zMovement);
  const out = await tenant(auth, async (tx) => {
    const res = await move(tx);
    await audit(tx, auth, `inventory.${input.kind}`, 'inv_item', input.itemId, { quantity: input.quantity, department: input.department ?? null });
    return res;
  });
  return c.json({ ok: true, ...out }, 201);

  async function move(tx: Tx) {
    const storeId = await homeStore(tx, input.itemId, input.storeId);
    const base = { itemId: input.itemId, storeId, note: input.note };
    if (input.kind !== 'adjust' && input.quantity < 0) throw new HttpError(422, 'Enter a quantity above zero', { quantity: ['Above zero'] });
    if (input.kind === 'receive') return applyDelta(tx, auth, { ...base, kind: 'receive', qty: input.quantity, unitCost: input.unitCost ?? null, batchNo: input.batchNo, expiryDate: input.expiryDate ?? null });
    if (input.kind === 'issue') {
      if (!input.department && !input.issuedToStaffId) throw new HttpError(422, 'Say who is taking it', { department: ['Department or staff member'] });
      return applyDelta(tx, auth, { ...base, kind: 'issue', qty: -input.quantity, department: input.department, staffId: input.issuedToStaffId ?? null });
    }
    if (input.kind === 'adjust') {
      if (!input.note) throw new HttpError(422, 'Say why the count changed', { note: ['e.g. stock take, breakage, expired'] });
      return applyDelta(tx, auth, { ...base, kind: 'adjust', qty: input.quantity });
    }
    if (!input.toStoreId || input.toStoreId === storeId) throw new HttpError(422, 'Choose a different store to move it to', { toStoreId: ['Pick the receiving store'] });
    const moved = await applyDelta(tx, auth, { ...base, kind: 'transfer_out', qty: -input.quantity });
    // Batches travel with the stock, keeping their expiry dates.
    if (moved.batches.length) for (const b of moved.batches) await applyDelta(tx, auth, { ...base, storeId: input.toStoreId, kind: 'transfer_in', qty: b.qty, batchNo: b.batchNo, expiryDate: b.expiryDate });
    else await applyDelta(tx, auth, { ...base, storeId: input.toStoreId, kind: 'transfer_in', qty: input.quantity });
    return moved;
  }
});

// ═════════════════════════════ Suppliers
const zSupplier = z.object({
  name: z.string().trim().min(2, 'Name the supplier').max(80),
  contactPerson: zOptText(80),
  phone: zOptText(30),
  email: z.union([zEmail, z.literal('')]).optional().nullable().transform((v) => v || null),
  kraPin: z.string().trim().toUpperCase().regex(/^[AP]\d{9}[A-Z]$/, 'KRA PIN looks like P051234567X').optional().nullable().or(z.literal('').transform(() => null)),
  supplies: zOptText(200),
  active: z.boolean().optional(),
});

inventoryRoutes.get('/inventory/suppliers', async (c) => {
  const auth = requirePerm(c, 'inventory.manage');
  const data = await tenant(auth, (tx) =>
    rows(
      tx,
      `select s.id, s.name, s.contact_person as "contactPerson", s.phone, s.email, s.kra_pin as "kraPin", s.supplies, s.active,
         (select count(*)::int from inv_purchase_orders p where p.supplier_id = s.id) as orders,
         (select max(p.created_at) from inv_purchase_orders p where p.supplier_id = s.id) as "lastOrderAt"
       from inv_suppliers s order by s.active desc, s.name`,
    ),
  );
  return c.json(data);
});

inventoryRoutes.post('/inventory/suppliers', async (c) => {
  const auth = requirePerm(c, 'inventory.manage');
  const input = await body(c, zSupplier);
  try {
    const row = await tenant(auth, async (tx) => {
      const s = await one(tx, `insert into inv_suppliers (institution_id, name, contact_person, phone, email, kra_pin, supplies) values ($1,$2,$3,$4,$5,$6,$7) returning id`, [
        auth.institutionId, input.name, input.contactPerson, input.phone, input.email, input.kraPin ?? null, input.supplies,
      ]);
      await audit(tx, auth, 'inventory.supplier_added', 'inv_supplier', s.id, { name: input.name });
      return s;
    });
    return c.json(row, 201);
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'That supplier is already listed', { name: ['Already listed'] });
    throw e;
  }
});

inventoryRoutes.patch('/inventory/suppliers/:id', async (c) => {
  const auth = requirePerm(c, 'inventory.manage');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, zSupplier.partial());
  await tenant(auth, async (tx) => {
    const r = await tx.query(
      `update inv_suppliers set name = coalesce($2, name), contact_person = coalesce($3, contact_person), phone = coalesce($4, phone), email = coalesce($5, email),
         kra_pin = coalesce($6, kra_pin), supplies = coalesce($7, supplies), active = coalesce($8, active) where id = $1`,
      [id, input.name ?? null, input.contactPerson ?? null, input.phone ?? null, input.email ?? null, input.kraPin ?? null, input.supplies ?? null, input.active ?? null],
    );
    if (!r.affectedRows) throw new HttpError(404, 'Supplier not found');
    await audit(tx, auth, 'inventory.supplier_updated', 'inv_supplier', id, input);
  });
  return c.json({ ok: true });
});

// ═════════════════════════════ Requisitions
/** Catalogue for anyone raising a requisition: names and units, and whether it is in stock. */
inventoryRoutes.get('/inventory/catalogue', async (c) => {
  const auth = requireTenant(c);
  const q = query(c, z.object({ q: z.string().trim().max(60).optional() }));
  const data = await tenant(auth, async (tx) => {
    if (!can(auth, 'inventory.manage') && !(await myStaffId(tx, auth))) throw forbidden();
    return rows(
      tx,
      `select i.id, i.name, i.unit, i.category, coalesce((select sum(quantity) from inv_stock st where st.item_id = i.id), 0) > 0 as "inStock"
       from inv_items i where i.active and ($1 = '' or i.name ilike '%' || $1 || '%') order by i.category, i.name limit 40`,
      [q.q ?? ''],
    );
  });
  return c.json(data);
});

async function requisitionsWhere(tx: Tx, where: string, params: unknown[]) {
  const reqs = await rows(
    tx,
    `select r.id, r.number, r.status, r.department, r.purpose, r.needed_by::text as "neededBy", r.created_at as "createdAt", r.decided_at as "decidedAt", r.decision_note as "decisionNote",
       coalesce(st.full_name, u.full_name) as "requestedBy", r.requester_staff_id as "requesterStaffId", d.full_name as "decidedBy"
     from inv_requisitions r left join staff st on st.id = r.requester_staff_id left join users u on u.id = r.requested_by left join users d on d.id = r.decided_by
     where ${where} order by (r.status = 'pending') desc, (r.status in ('approved','partly_issued')) desc, r.created_at desc limit 100`,
    params,
  );
  const lines = reqs.length
    ? await rows(
        tx,
        `select l.id, l.requisition_id as "requisitionId", l.item_id as "itemId", i.name, i.unit, l.qty_requested::float as "qtyRequested", l.qty_approved::float as "qtyApproved", l.qty_issued::float as "qtyIssued",
           coalesce((select sum(quantity) from inv_stock st where st.item_id = i.id), 0)::float as "inStock"
         from inv_requisition_lines l join inv_items i on i.id = l.item_id where l.requisition_id = any($1::uuid[]) order by i.name`,
        [reqs.map((r) => r.id)],
      )
    : [];
  for (const r of reqs) r.lines = lines.filter((l) => l.requisitionId === r.id);
  return reqs;
}

inventoryRoutes.get('/inventory/requisitions', async (c) => {
  const auth = requireTenant(c);
  const q = query(c, z.object({ mine: z.enum(['1', 'true']).optional() }));
  const data = await tenant(auth, async (tx) => {
    const staffId = await myStaffId(tx, auth);
    if (can(auth, 'inventory.manage') && !q.mine) return requisitionsWhere(tx, 'true', []);
    if (!staffId && !can(auth, 'inventory.manage')) throw forbidden();
    return requisitionsWhere(tx, 'r.requested_by = $1', [auth.user.id]);
  });
  return c.json(data);
});

inventoryRoutes.post('/inventory/requisitions', async (c) => {
  const auth = requireTenant(c);
  const input = await body(
    c,
    z.object({
      department: zOptText(60),
      purpose: zOptText(300),
      neededBy: zDate.optional().nullable(),
      lines: z.array(z.object({ itemId: zUuid, quantity: zQty })).min(1, 'Add at least one item').max(40),
    }),
  );
  const row = await tenant(auth, async (tx) => {
    const staffId = await myStaffId(tx, auth);
    if (!staffId && !can(auth, 'inventory.manage')) throw forbidden('Only staff can request items from the store');
    const ids = [...new Set(input.lines.map((l) => l.itemId))];
    if (ids.length !== input.lines.length) throw new HttpError(422, 'Each item once, please', { lines: ['Combine repeated items'] });
    const found = await rows(tx, `select id from inv_items where id = any($1::uuid[]) and active`, [ids]);
    if (found.length !== ids.length) throw new HttpError(422, 'Some items are not in the catalogue', { lines: ['Pick items from the list'] });
    const number = await nextNumber(tx, 'inv_requisitions', 'REQ');
    const r = (await one<{ id: string }>(
      tx,
      `insert into inv_requisitions (institution_id, number, requested_by, requester_staff_id, department, purpose, needed_by) values ($1,$2,$3,$4,$5,$6,$7) returning id`,
      [auth.institutionId, number, auth.user.id, staffId, input.department, input.purpose, input.neededBy ?? null],
    ))!;
    for (const l of input.lines) await tx.query(`insert into inv_requisition_lines (institution_id, requisition_id, item_id, qty_requested) values ($1,$2,$3,$4)`, [auth.institutionId, r.id, l.itemId, l.quantity]);
    await audit(tx, auth, 'inventory.requisition_raised', 'inv_requisition', r.id, { number, lines: input.lines.length });
    return { id: r.id, number };
  });
  return c.json(row, 201);
});

inventoryRoutes.post('/inventory/requisitions/:id/decide', async (c) => {
  const auth = requirePerm(c, 'inventory.manage');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ approve: z.boolean(), note: zOptText(300), lines: z.array(z.object({ lineId: zUuid, qtyApproved: z.coerce.number().min(0) })).optional() }));
  await tenant(auth, async (tx) => {
    const r = await one<{ status: string }>(tx, `select status from inv_requisitions where id = $1`, [id]);
    if (!r) throw new HttpError(404, 'Requisition not found');
    if (r.status !== 'pending') throw new HttpError(409, 'This requisition has already been decided');
    if (!input.approve && !input.note) throw new HttpError(422, 'Say why, so the requester knows', { note: ['Add a short reason'] });
    if (input.approve) {
      const lines = await rows<{ id: string; qty_requested: string }>(tx, `select id, qty_requested from inv_requisition_lines where requisition_id = $1`, [id]);
      const given = new Map((input.lines ?? []).map((l) => [l.lineId, l.qtyApproved]));
      for (const l of lines) {
        const q = given.has(l.id) ? given.get(l.id)! : num(l.qty_requested);
        if (q > num(l.qty_requested)) throw new HttpError(422, 'You cannot approve more than was asked for', { lines: ['Lower the approved quantity'] });
        await tx.query(`update inv_requisition_lines set qty_approved = $2 where id = $1`, [l.id, q]);
      }
      if (lines.every((l) => (given.has(l.id) ? given.get(l.id)! : 1) === 0)) throw new HttpError(422, 'Approve at least one item, or decline', { lines: ['Nothing approved'] });
    }
    await tx.query(`update inv_requisitions set status = $2, decided_by = $3, decided_at = now(), decision_note = $4 where id = $1`, [id, input.approve ? 'approved' : 'declined', auth.user.id, input.note]);
    await audit(tx, auth, input.approve ? 'inventory.requisition_approved' : 'inventory.requisition_declined', 'inv_requisition', id, { note: input.note });
  });
  return c.json({ ok: true });
});

/** Issue against an approved requisition; partial issues are fine and the rest stays open. */
inventoryRoutes.post('/inventory/requisitions/:id/issue', async (c) => {
  const auth = requirePerm(c, 'inventory.manage');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ storeId: zUuid.optional(), lines: z.array(z.object({ lineId: zUuid, quantity: z.coerce.number().min(0) })).min(1) }));
  const out = await tenant(auth, async (tx) => {
    const r = await one<{ status: string; department: string | null; requester_staff_id: string | null; number: string }>(tx, `select status, department, requester_staff_id, number from inv_requisitions where id = $1`, [id]);
    if (!r) throw new HttpError(404, 'Requisition not found');
    if (!['approved', 'partly_issued'].includes(r.status)) throw new HttpError(409, r.status === 'pending' ? 'Approve the requisition first' : 'Nothing left to issue on this requisition');
    const lines = await rows<{ id: string; item_id: string; qty_approved: string; qty_issued: string }>(tx, `select id, item_id, qty_approved, qty_issued from inv_requisition_lines where requisition_id = $1`, [id]);
    let issued = 0;
    for (const want of input.lines) {
      if (!want.quantity) continue;
      const l = lines.find((x) => x.id === want.lineId);
      if (!l) throw new HttpError(422, 'That line is not on this requisition', { lines: ['Refresh and try again'] });
      const left = round2(num(l.qty_approved) - num(l.qty_issued));
      if (want.quantity > left) throw new HttpError(422, `Only ${left} left to issue on that line`, { lines: [`At most ${left}`] });
      const storeId = await homeStore(tx, l.item_id, input.storeId);
      await applyDelta(tx, auth, { itemId: l.item_id, storeId, kind: 'issue', qty: -want.quantity, requisitionId: id, staffId: r.requester_staff_id, department: r.department, note: r.number });
      await tx.query(`update inv_requisition_lines set qty_issued = qty_issued + $2 where id = $1`, [l.id, want.quantity]);
      issued++;
    }
    if (!issued) throw new HttpError(422, 'Enter a quantity to issue', { lines: ['Nothing to issue'] });
    const rest = await one<{ open: boolean }>(tx, `select bool_or(coalesce(qty_approved, 0) > qty_issued) as open from inv_requisition_lines where requisition_id = $1`, [id]);
    const status = rest?.open ? 'partly_issued' : 'issued';
    await tx.query(`update inv_requisitions set status = $2 where id = $1`, [id, status]);
    await audit(tx, auth, 'inventory.requisition_issued', 'inv_requisition', id, { lines: issued, status });
    return { status };
  });
  return c.json(out);
});

inventoryRoutes.post('/inventory/requisitions/:id/cancel', async (c) => {
  const auth = requireTenant(c);
  const id = zUuid.parse(c.req.param('id'));
  await tenant(auth, async (tx) => {
    const r = await one<{ status: string; requested_by: string }>(tx, `select status, requested_by from inv_requisitions where id = $1`, [id]);
    if (!r || (r.requested_by !== auth.user.id && !can(auth, 'inventory.manage'))) throw new HttpError(404, 'Requisition not found');
    if (!['pending', 'approved'].includes(r.status)) throw new HttpError(409, 'Only a requisition that has not been issued can be cancelled');
    await tx.query(`update inv_requisitions set status = 'cancelled' where id = $1`, [id]);
    await audit(tx, auth, 'inventory.requisition_cancelled', 'inv_requisition', id);
  });
  return c.json({ ok: true });
});

// ═════════════════════════════ Purchase orders
inventoryRoutes.get('/inventory/purchase-orders', async (c) => {
  const auth = requirePerm(c, 'inventory.manage');
  const data = await tenant(auth, async (tx) => {
    const pos = await rows(
      tx,
      `select p.id, p.number, p.status, p.expected_on::text as "expectedOn", p.notes, p.created_at as "createdAt", p.sent_at as "sentAt",
         s.id as "supplierId", s.name as supplier, s.phone as "supplierPhone", p.store_id as "storeId", st.name as store
       from inv_purchase_orders p join inv_suppliers s on s.id = p.supplier_id left join inv_stores st on st.id = p.store_id
       order by (p.status in ('draft','sent','partly_received')) desc, p.created_at desc limit 100`,
    );
    const lines = pos.length
      ? await rows(
          tx,
          `select l.id, l.po_id as "poId", l.item_id as "itemId", i.name, i.unit, i.tracks_batches as "tracksBatches", l.qty_ordered::float as "qtyOrdered", l.unit_cost::float as "unitCost", l.qty_received::float as "qtyReceived"
           from inv_po_lines l join inv_items i on i.id = l.item_id where l.po_id = any($1::uuid[]) order by i.name`,
          [pos.map((p) => p.id)],
        )
      : [];
    for (const p of pos) {
      p.lines = lines.filter((l) => l.poId === p.id);
      p.total = round2(p.lines.reduce((a: number, l: any) => a + l.qtyOrdered * l.unitCost, 0));
    }
    return pos;
  });
  return c.json(data);
});

inventoryRoutes.post('/inventory/purchase-orders', async (c) => {
  const auth = requirePerm(c, 'inventory.manage');
  const input = await body(
    c,
    z.object({
      supplierId: zUuid,
      storeId: zUuid.nullable().optional(),
      expectedOn: zDate.optional().nullable(),
      notes: zOptText(300),
      lines: z.array(z.object({ itemId: zUuid, quantity: zQty, unitCost: zMoney })).min(1, 'Add at least one item').max(60),
    }),
  );
  const row = await tenant(auth, async (tx) => {
    if (!(await one(tx, `select 1 from inv_suppliers where id = $1`, [input.supplierId]))) throw new HttpError(422, 'Pick a supplier', { supplierId: ['Pick a supplier'] });
    const ids = input.lines.map((l) => l.itemId);
    if ((await rows(tx, `select id from inv_items where id = any($1::uuid[])`, [ids])).length !== new Set(ids).size || new Set(ids).size !== ids.length)
      throw new HttpError(422, 'Each catalogue item once, please', { lines: ['Check the items'] });
    const number = await nextNumber(tx, 'inv_purchase_orders', 'PO');
    const p = (await one<{ id: string }>(tx, `insert into inv_purchase_orders (institution_id, number, supplier_id, store_id, expected_on, notes, created_by) values ($1,$2,$3,$4,$5,$6,$7) returning id`, [
      auth.institutionId, number, input.supplierId, input.storeId ?? null, input.expectedOn ?? null, input.notes, auth.user.id,
    ]))!;
    for (const l of input.lines) await tx.query(`insert into inv_po_lines (institution_id, po_id, item_id, qty_ordered, unit_cost) values ($1,$2,$3,$4,$5)`, [auth.institutionId, p.id, l.itemId, l.quantity, l.unitCost]);
    await audit(tx, auth, 'inventory.po_drafted', 'inv_purchase_order', p.id, { number });
    return { id: p.id, number };
  });
  return c.json(row, 201);
});

inventoryRoutes.post('/inventory/purchase-orders/:id/send', async (c) => {
  const auth = requirePerm(c, 'inventory.manage');
  const id = zUuid.parse(c.req.param('id'));
  await tenant(auth, async (tx) => {
    const r = await tx.query(`update inv_purchase_orders set status = 'sent', sent_at = now() where id = $1 and status = 'draft'`, [id]);
    if (!r.affectedRows) throw new HttpError(409, 'Only a draft order can be sent');
    await audit(tx, auth, 'inventory.po_sent', 'inv_purchase_order', id);
  });
  return c.json({ ok: true });
});

inventoryRoutes.post('/inventory/purchase-orders/:id/cancel', async (c) => {
  const auth = requirePerm(c, 'inventory.manage');
  const id = zUuid.parse(c.req.param('id'));
  await tenant(auth, async (tx) => {
    const r = await tx.query(`update inv_purchase_orders set status = 'cancelled' where id = $1 and status in ('draft','sent')`, [id]);
    if (!r.affectedRows) throw new HttpError(409, 'Orders with deliveries cannot be cancelled');
    await audit(tx, auth, 'inventory.po_cancelled', 'inv_purchase_order', id);
  });
  return c.json({ ok: true });
});

/** Record a delivery: each line's received quantity goes into stock at the order price. */
inventoryRoutes.post('/inventory/purchase-orders/:id/receive', async (c) => {
  const auth = requirePerm(c, 'inventory.manage');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(
    c,
    z.object({
      storeId: zUuid.optional(),
      lines: z.array(z.object({ lineId: zUuid, quantity: z.coerce.number().min(0), batchNo: zOptText(40), expiryDate: zDate.optional().nullable() })).min(1),
    }),
  );
  const out = await tenant(auth, async (tx) => {
    const po = await one<{ status: string; number: string; store_id: string | null }>(tx, `select status, number, store_id from inv_purchase_orders where id = $1`, [id]);
    if (!po) throw new HttpError(404, 'Order not found');
    if (!['sent', 'partly_received'].includes(po.status)) throw new HttpError(409, po.status === 'draft' ? 'Send the order before receiving it' : 'This order is closed');
    const lines = await rows<{ id: string; item_id: string; qty_ordered: string; qty_received: string; unit_cost: string }>(tx, `select id, item_id, qty_ordered, qty_received, unit_cost from inv_po_lines where po_id = $1`, [id]);
    let n = 0;
    for (const want of input.lines) {
      if (!want.quantity) continue;
      const l = lines.find((x) => x.id === want.lineId);
      if (!l) throw new HttpError(422, 'That line is not on this order', { lines: ['Refresh and try again'] });
      const left = round2(num(l.qty_ordered) - num(l.qty_received));
      if (want.quantity > left) throw new HttpError(422, `Only ${left} still expected on that line`, { lines: [`At most ${left}`] });
      const storeId = await homeStore(tx, l.item_id, input.storeId ?? po.store_id);
      await applyDelta(tx, auth, { itemId: l.item_id, storeId, kind: 'receive', qty: want.quantity, unitCost: num(l.unit_cost), batchNo: want.batchNo, expiryDate: want.expiryDate ?? null, poId: id, note: po.number });
      await tx.query(`update inv_po_lines set qty_received = qty_received + $2 where id = $1`, [l.id, want.quantity]);
      n++;
    }
    if (!n) throw new HttpError(422, 'Enter what arrived', { lines: ['Nothing received'] });
    const rest = await one<{ open: boolean }>(tx, `select bool_or(qty_ordered > qty_received) as open from inv_po_lines where po_id = $1`, [id]);
    const status = rest?.open ? 'partly_received' : 'received';
    await tx.query(`update inv_purchase_orders set status = $2 where id = $1`, [id, status]);
    await audit(tx, auth, 'inventory.po_received', 'inv_purchase_order', id, { lines: n, status });
    return { status };
  });
  return c.json(out);
});

// ═════════════════════════════ Reports: valuation and monthly consumption (JSON or CSV)
inventoryRoutes.get('/inventory/reports/valuation', async (c) => {
  const auth = requirePerm(c, 'inventory.manage');
  const q = query(c, z.object({ format: z.enum(['json', 'csv']).default('json') }));
  const data = await tenant(auth, (tx) =>
    rows(
      tx,
      `select i.name, i.category, i.unit, s.name as store, st.quantity::float as quantity, i.last_cost::float as "unitCost", round(st.quantity * i.last_cost, 2)::float as value
       from inv_stock st join inv_items i on i.id = st.item_id join inv_stores s on s.id = st.store_id where st.quantity > 0 order by i.category, i.name, s.name`,
    ),
  );
  if (q.format === 'csv') {
    const total = round2(data.reduce((a, r) => a + r.value, 0));
    return c.body(csv([['Item', 'Category', 'Store', 'Quantity', 'Unit', 'Latest unit cost', 'Value'], ...data.map((r) => [r.name, r.category, r.store, r.quantity, r.unit, r.unitCost, r.value]), ['Total', '', '', '', '', '', total]]), 200, {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="stock-valuation-${localDate()}.csv"`,
    });
  }
  return c.json({ rows: data, total: round2(data.reduce((a, r) => a + r.value, 0)) });
});

inventoryRoutes.get('/inventory/reports/consumption', async (c) => {
  const auth = requirePerm(c, 'inventory.manage');
  const q = query(c, z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM').optional(), format: z.enum(['json', 'csv']).default('json') }));
  const month = q.month ?? localDate().slice(0, 7);
  const data = await tenant(auth, async (tx) => {
    const start = `${month}-01`;
    const byItem = await rows(
      tx,
      `select i.id, i.name, i.category, i.unit, sum(-m.quantity)::float as quantity, round(sum(-m.quantity * coalesce(m.unit_cost, i.last_cost)), 2)::float as value, count(*)::int as issues
       from inv_movements m join inv_items i on i.id = m.item_id
       where m.kind = 'issue' and m.recorded_at >= ($1::date)::timestamp and m.recorded_at < (($1::date + interval '1 month'))::timestamp
       group by i.id order by value desc, i.name`,
      [start],
    );
    const byDepartment = await rows(
      tx,
      `select coalesce(m.department, 'Not stated') as department, round(sum(-m.quantity * coalesce(m.unit_cost, i.last_cost)), 2)::float as value, count(*)::int as issues
       from inv_movements m join inv_items i on i.id = m.item_id
       where m.kind = 'issue' and m.recorded_at >= ($1::date)::timestamp and m.recorded_at < (($1::date + interval '1 month'))::timestamp
       group by 1 order by value desc`,
      [start],
    );
    return { month, byItem, byDepartment, total: round2(byItem.reduce((a, r) => a + r.value, 0)) };
  });
  if (q.format === 'csv')
    return c.body(csv([['Item', 'Category', 'Quantity issued', 'Unit', 'Issues', 'Value'], ...data.byItem.map((r) => [r.name, r.category, r.quantity, r.unit, r.issues, r.value]), ['Total', '', '', '', '', data.total]]), 200, {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="consumption-${month}.csv"`,
    });
  return c.json(data);
});

// ═════════════════════════════ Asset register
inventoryRoutes.get('/inventory/assets', async (c) => {
  const auth = requirePerm(c, 'inventory.manage');
  const data = await tenant(auth, (tx) =>
    rows(
      tx,
      `select a.id, a.tag, a.name, a.category, a.serial_no as "serialNo", a.location, a.condition, a.purchased_on::text as "purchasedOn", a.cost::float as cost, a.notes,
         a.custodian_staff_id as "custodianId", cu.full_name as custodian,
         l.id as "loanId", l.staff_id as "holderId", h.full_name as holder, l.issued_at as "issuedAt", l.due_on::text as "dueOn", (l.due_on < $1) as overdue
       from inv_assets a left join staff cu on cu.id = a.custodian_staff_id
       left join inv_asset_loans l on l.asset_id = a.id and l.returned_at is null left join staff h on h.id = l.staff_id
       order by a.condition = 'disposed', a.category, a.tag`,
      [localDate()],
    ),
  );
  return c.json(data);
});

const zAsset = z.object({
  tag: z.string().trim().min(2, 'Tag number, e.g. ICT/0012').max(30).transform((s) => s.toUpperCase()),
  name: z.string().trim().min(2, 'What is it?').max(80),
  category: z.enum(ASSET_CATEGORIES),
  serialNo: zOptText(60),
  location: zOptText(60),
  custodianId: zUuid.nullable().optional(),
  condition: z.enum(CONDITIONS).default('good'),
  purchasedOn: zDate.optional().nullable(),
  cost: zMoney.optional().nullable(),
  notes: zOptText(300),
});

inventoryRoutes.post('/inventory/assets', async (c) => {
  const auth = requirePerm(c, 'inventory.manage');
  const input = await body(c, zAsset);
  try {
    const row = await tenant(auth, async (tx) => {
      const a = await one(
        tx,
        `insert into inv_assets (institution_id, tag, name, category, serial_no, location, custodian_staff_id, condition, purchased_on, cost, notes) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
        [auth.institutionId, input.tag, input.name, input.category, input.serialNo, input.location, input.custodianId ?? null, input.condition, input.purchasedOn ?? null, input.cost ?? null, input.notes],
      );
      await audit(tx, auth, 'inventory.asset_added', 'inv_asset', a.id, { tag: input.tag });
      return a;
    });
    return c.json(row, 201);
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'That tag is already used', { tag: ['Already used'] });
    throw e;
  }
});

inventoryRoutes.patch('/inventory/assets/:id', async (c) => {
  const auth = requirePerm(c, 'inventory.manage');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, zAsset.partial());
  await tenant(auth, async (tx) => {
    const r = await tx.query(
      `update inv_assets set name = coalesce($2, name), category = coalesce($3, category), location = case when $4::boolean then $5 else location end,
         custodian_staff_id = case when $6::boolean then $7::uuid else custodian_staff_id end, condition = coalesce($8, condition), notes = case when $9::boolean then $10 else notes end
       where id = $1`,
      [id, input.name ?? null, input.category ?? null, input.location !== undefined, input.location ?? null, input.custodianId !== undefined, input.custodianId ?? null, input.condition ?? null, input.notes !== undefined, input.notes ?? null],
    );
    if (!r.affectedRows) throw new HttpError(404, 'Asset not found');
    await audit(tx, auth, 'inventory.asset_updated', 'inv_asset', id, input);
  });
  return c.json({ ok: true });
});

inventoryRoutes.post('/inventory/assets/:id/issue', async (c) => {
  const auth = requirePerm(c, 'inventory.manage');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ staffId: zUuid, dueOn: zDate.optional().nullable() }));
  try {
    await tenant(auth, async (tx) => {
      const a = await one<{ condition: string }>(tx, `select condition from inv_assets where id = $1`, [id]);
      if (!a) throw new HttpError(404, 'Asset not found');
      if (['broken', 'disposed'].includes(a.condition)) throw new HttpError(409, `This asset is ${a.condition}`);
      await tx.query(`insert into inv_asset_loans (institution_id, asset_id, staff_id, due_on, issued_by) values ($1,$2,$3,$4,$5)`, [auth.institutionId, id, input.staffId, input.dueOn ?? null, auth.user.id]);
      await audit(tx, auth, 'inventory.asset_issued', 'inv_asset', id, { staffId: input.staffId });
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'This asset is already out. Record its return first.');
    throw e;
  }
  return c.json({ ok: true }, 201);
});

inventoryRoutes.post('/inventory/assets/:id/return', async (c) => {
  const auth = requirePerm(c, 'inventory.manage');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ condition: z.enum(['new', 'good', 'fair', 'poor', 'broken']).default('good') }));
  await tenant(auth, async (tx) => {
    const r = await tx.query(`update inv_asset_loans set returned_at = now(), condition_in = $2 where asset_id = $1 and returned_at is null`, [id, input.condition]);
    if (!r.affectedRows) throw new HttpError(409, 'This asset is not out');
    await tx.query(`update inv_assets set condition = $2 where id = $1`, [id, input.condition]);
    await audit(tx, auth, 'inventory.asset_returned', 'inv_asset', id, { condition: input.condition });
  });
  return c.json({ ok: true });
});

inventoryRoutes.get('/inventory/staff', async (c) => {
  const auth = requirePerm(c, 'inventory.manage');
  const q = query(c, z.object({ q: z.string().trim().max(60).optional() }));
  const data = await tenant(auth, (tx) =>
    rows(tx, `select id, full_name as name, job_title as "jobTitle" from staff where status <> 'exited' and ($1 = '' or full_name ilike '%' || $1 || '%') order by full_name limit 30`, [q.q ?? '']),
  );
  return c.json(data);
});
