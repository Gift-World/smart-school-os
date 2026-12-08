import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, idOf, type App } from './helpers.js';
import { withSystem } from '../src/core/db/client.js';
import { addDays, localDate } from '../src/core/lib/time.js';

let app: App;
let imara: string;
const sys = <T = any>(sql: string, params: unknown[] = []) => withSystem(async (tx) => (await tx.query<T>(sql, params)).rows);
const as = (email: string) => new Client(app).login(email);
const stockOf = async (itemId: string) => Number((await sys(`select coalesce(sum(quantity), 0) as q from inv_stock where item_id = $1`, [itemId]))[0].q);

before(async () => {
  app = await setup();
  imara = (await idOf(`select id from institutions where name = 'Imara Senior School'`))!;
});

test('every sample school has a stocked store, suppliers, orders, requisitions and assets', async () => {
  const r = await sys<{ name: string; items: number; moves: number; pos: number; reqs: number; assets: number; neg: number }>(
    `select i.name, (select count(*)::int from inv_items x where x.institution_id = i.id) as items,
       (select count(*)::int from inv_movements x where x.institution_id = i.id) as moves,
       (select count(*)::int from inv_purchase_orders x where x.institution_id = i.id) as pos,
       (select count(*)::int from inv_requisitions x where x.institution_id = i.id) as reqs,
       (select count(*)::int from inv_assets x where x.institution_id = i.id) as assets,
       (select count(*)::int from inv_stock x where x.institution_id = i.id and x.quantity < 0) as neg
     from institutions i where i.name = any($1::text[])`,
    [['Mwangaza Comprehensive School', 'Hekima Primary School', 'Imara Senior School', 'Kisima Secondary School', 'Mlima Technical and Vocational College', 'Kilele University']],
  );
  assert.equal(r.length, 6);
  for (const s of r) {
    assert.ok(s.items >= 30 && s.moves > 100 && s.pos >= 3 && s.reqs >= 5 && s.assets >= 10, `${s.name}: ${JSON.stringify(s)}`);
    assert.equal(s.neg, 0);
  }
  // Stock levels match the movement ledger.
  const off = await sys(
    `select st.item_id from inv_stock st where st.institution_id = $1 and st.quantity <> (select coalesce(sum(m.quantity), 0) from inv_movements m where m.item_id = st.item_id and m.store_id = st.store_id)`,
    [imara],
  );
  assert.equal(off.length, 0);

  const principal = await as('principal@imara.test');
  const o = await principal.get('/api/inventory');
  assert.equal(o.status, 200);
  assert.ok(o.body.stores.length >= 4);
  assert.ok(o.body.counts.lowStock > 0, 'low stock alert');
  assert.ok(o.body.expiring.length > 0, 'expiry alert');
  assert.ok(Array.isArray(o.body.kitchen), 'kitchen stock is shown read-only');
});

test('a teacher cannot manage the stores', async () => {
  const teacher = await as('teacher@imara.test');
  const [item] = await sys<{ id: string }>(`select id from inv_items where institution_id = $1 limit 1`, [imara]);
  const [req] = await sys<{ id: string }>(`select id from inv_requisitions where institution_id = $1 and status = 'pending' limit 1`, [imara]);
  assert.equal((await teacher.get('/api/inventory')).status, 403);
  assert.equal((await teacher.get('/api/inventory/items')).status, 403);
  assert.equal((await teacher.post('/api/inventory/items', { name: 'Chalk', category: 'stationery', unit: 'boxes' })).status, 403);
  assert.equal((await teacher.post('/api/inventory/movements', { kind: 'issue', itemId: item.id, quantity: 1, department: 'Languages' })).status, 403);
  assert.equal((await teacher.post(`/api/inventory/requisitions/${req.id}/decide`, { approve: true })).status, 403);
  assert.equal((await teacher.get('/api/inventory/purchase-orders')).status, 403);
  assert.equal((await teacher.get('/api/inventory/reports/consumption')).status, 403);
});

test('stock never goes negative: issue and adjust beyond stock are refused with 409', async () => {
  const principal = await as('principal@imara.test');
  const item = await principal.post('/api/inventory/items', { name: 'Test chalk, coloured', category: 'stationery', unit: 'boxes', reorderLevel: 2, lastCost: 150 });
  assert.equal(item.status, 201, JSON.stringify(item.body));
  assert.equal((await principal.post('/api/inventory/movements', { kind: 'receive', itemId: item.body.id, quantity: 10, unitCost: 160 })).status, 201);
  const over = await principal.post('/api/inventory/movements', { kind: 'issue', itemId: item.body.id, quantity: 15, department: 'Languages' });
  assert.equal(over.status, 409);
  assert.equal(await stockOf(item.body.id), 10);
  assert.equal((await principal.post('/api/inventory/movements', { kind: 'adjust', itemId: item.body.id, quantity: -11, note: 'Stock take' })).status, 409);
  assert.equal((await principal.post('/api/inventory/movements', { kind: 'issue', itemId: item.body.id, quantity: 4, department: 'Languages' })).status, 201);
  assert.equal(await stockOf(item.body.id), 6);
  assert.equal((await principal.post('/api/inventory/movements', { kind: 'issue', itemId: item.body.id, quantity: 4 })).status, 422, 'issue needs a destination');
  assert.equal(Number((await sys(`select last_cost from inv_items where id = $1`, [item.body.id]))[0].last_cost), 160, 'latest cost updates valuation');

  // Batch-tracked items are issued earliest expiry first.
  const acid = await principal.post('/api/inventory/items', { name: 'Test nitric acid, 1 L', category: 'lab', unit: 'bottles', tracksBatches: true, lastCost: 2000 });
  const today = localDate(new Date(), 'Africa/Nairobi');
  await principal.post('/api/inventory/movements', { kind: 'receive', itemId: acid.body.id, quantity: 3, batchNo: 'LATE', expiryDate: addDays(today, 400) });
  await principal.post('/api/inventory/movements', { kind: 'receive', itemId: acid.body.id, quantity: 2, batchNo: 'SOON', expiryDate: addDays(today, 30) });
  const issued = await principal.post('/api/inventory/movements', { kind: 'issue', itemId: acid.body.id, quantity: 3, department: 'Sciences' });
  assert.deepEqual(issued.body.batches.map((b: any) => [b.batchNo, b.qty]), [['SOON', 2], ['LATE', 1]]);
});

test('purchase order: partial receipt updates stock, then the rest closes it', async () => {
  const principal = await as('principal@imara.test');
  const sup = await principal.post('/api/inventory/suppliers', { name: 'Test Eldoret Supplies', phone: '+254722000000', kraPin: 'P051111111Z' });
  assert.equal(sup.status, 201, JSON.stringify(sup.body));
  const items = await sys<{ id: string }>(`select id from inv_items where institution_id = $1 and not tracks_batches order by name limit 2`, [imara]);
  const before = [await stockOf(items[0].id), await stockOf(items[1].id)];
  const po = await principal.post('/api/inventory/purchase-orders', { supplierId: sup.body.id, lines: [{ itemId: items[0].id, quantity: 10, unitCost: 100 }, { itemId: items[1].id, quantity: 5, unitCost: 300 }] });
  assert.equal(po.status, 201, JSON.stringify(po.body));
  const list = await principal.get('/api/inventory/purchase-orders');
  const mine = list.body.find((p: any) => p.id === po.body.id);
  assert.equal(mine.total, 2500);
  const [l1, l2] = [mine.lines.find((l: any) => l.itemId === items[0].id), mine.lines.find((l: any) => l.itemId === items[1].id)];
  assert.equal((await principal.post(`/api/inventory/purchase-orders/${po.body.id}/receive`, { lines: [{ lineId: l1.id, quantity: 4 }] })).status, 409, 'drafts are sent first');
  assert.equal((await principal.post(`/api/inventory/purchase-orders/${po.body.id}/send`)).status, 200);
  const part = await principal.post(`/api/inventory/purchase-orders/${po.body.id}/receive`, { lines: [{ lineId: l1.id, quantity: 4 }, { lineId: l2.id, quantity: 5 }] });
  assert.equal(part.status, 200, JSON.stringify(part.body));
  assert.equal(part.body.status, 'partly_received');
  assert.equal(await stockOf(items[0].id), before[0] + 4);
  assert.equal(await stockOf(items[1].id), before[1] + 5);
  assert.equal((await principal.post(`/api/inventory/purchase-orders/${po.body.id}/receive`, { lines: [{ lineId: l1.id, quantity: 7 }] })).status, 422, 'cannot receive more than ordered');
  const rest = await principal.post(`/api/inventory/purchase-orders/${po.body.id}/receive`, { lines: [{ lineId: l1.id, quantity: 6 }] });
  assert.equal(rest.body.status, 'received');
  assert.equal(await stockOf(items[0].id), before[0] + 10);
  assert.equal((await principal.post(`/api/inventory/purchase-orders/${po.body.id}/cancel`)).status, 409);
});

test('requisition: a teacher asks, the store approves and issues in parts', async () => {
  const teacher = await as('teacher@imara.test');
  const principal = await as('principal@imara.test');
  const cat = await teacher.get('/api/inventory/catalogue?q=Exercise');
  assert.equal(cat.status, 200);
  const book = cat.body[0];
  const stockBefore = await stockOf(book.id);
  const r = await teacher.post('/api/inventory/requisitions', { department: 'Languages', purpose: 'Grade 11 compositions', lines: [{ itemId: book.id, quantity: 30 }] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.match(r.body.number, /^REQ-\d{4}$/);
  assert.equal((await teacher.post(`/api/inventory/requisitions/${r.body.id}/issue`, { lines: [] })).status, 403);

  const all = await principal.get('/api/inventory/requisitions');
  const line = all.body.find((x: any) => x.id === r.body.id).lines[0];
  assert.equal((await principal.post(`/api/inventory/requisitions/${r.body.id}/issue`, { lines: [{ lineId: line.id, quantity: 5 }] })).status, 409, 'approve before issuing');
  assert.equal((await principal.post(`/api/inventory/requisitions/${r.body.id}/decide`, { approve: true, lines: [{ lineId: line.id, qtyApproved: 40 }] })).status, 422);
  assert.equal((await principal.post(`/api/inventory/requisitions/${r.body.id}/decide`, { approve: true, lines: [{ lineId: line.id, qtyApproved: 20 }] })).status, 200);
  const p1 = await principal.post(`/api/inventory/requisitions/${r.body.id}/issue`, { lines: [{ lineId: line.id, quantity: 12 }] });
  assert.equal(p1.body.status, 'partly_issued');
  assert.equal(await stockOf(book.id), stockBefore - 12);
  assert.equal((await principal.post(`/api/inventory/requisitions/${r.body.id}/issue`, { lines: [{ lineId: line.id, quantity: 9 }] })).status, 422, 'not more than approved');
  const p2 = await principal.post(`/api/inventory/requisitions/${r.body.id}/issue`, { lines: [{ lineId: line.id, quantity: 8 }] });
  assert.equal(p2.body.status, 'issued');
  const mine = await teacher.get('/api/inventory/requisitions');
  assert.equal(mine.status, 200);
  assert.ok(mine.body.every((x: any) => x.requestedBy), 'teacher sees own requisitions');
  assert.equal(mine.body.find((x: any) => x.id === r.body.id).status, 'issued');
  assert.ok(!mine.body.some((x: any) => x.requesterStaffId && x.requestedBy !== mine.body[0].requestedBy), 'only their own');

  // Issuing more than the shelf holds is a 409 even when approved.
  const scarce = await principal.post('/api/inventory/items', { name: 'Test rare markers', category: 'stationery', unit: 'packs' });
  await principal.post('/api/inventory/movements', { kind: 'receive', itemId: scarce.body.id, quantity: 2 });
  const r2 = await teacher.post('/api/inventory/requisitions', { lines: [{ itemId: scarce.body.id, quantity: 5 }] });
  await principal.post(`/api/inventory/requisitions/${r2.body.id}/decide`, { approve: true });
  const l2 = (await principal.get('/api/inventory/requisitions')).body.find((x: any) => x.id === r2.body.id).lines[0];
  assert.equal((await principal.post(`/api/inventory/requisitions/${r2.body.id}/issue`, { lines: [{ lineId: l2.id, quantity: 5 }] })).status, 409);
  assert.equal(await stockOf(scarce.body.id), 2);
});

test('reports: valuation and monthly consumption, also as CSV', async () => {
  const principal = await as('principal@imara.test');
  const v = await principal.get('/api/inventory/reports/valuation');
  assert.ok(v.body.total > 0);
  const month = localDate(new Date(), 'Africa/Nairobi').slice(0, 7);
  const cons = await principal.get(`/api/inventory/reports/consumption?month=${month}`);
  assert.equal(cons.status, 200);
  assert.ok(cons.body.byItem.length > 0);
  const file = await principal.get(`/api/inventory/reports/consumption?month=${month}&format=csv`);
  assert.equal(file.status, 200);
  assert.match(String(file.body), /^Item,Category,Quantity issued/);
});

test('assets: issue to staff, one holder at a time, and return', async () => {
  const principal = await as('principal@imara.test');
  const a = await principal.post('/api/inventory/assets', { tag: 'imr/ict/9001', name: 'Test laptop', category: 'ict', condition: 'new' });
  assert.equal(a.status, 201);
  const [staff] = await sys<{ id: string }>(`select id from staff where institution_id = $1 order by staff_no limit 1`, [imara]);
  assert.equal((await principal.post(`/api/inventory/assets/${a.body.id}/issue`, { staffId: staff.id })).status, 201);
  assert.equal((await principal.post(`/api/inventory/assets/${a.body.id}/issue`, { staffId: staff.id })).status, 409);
  assert.equal((await principal.post(`/api/inventory/assets/${a.body.id}/return`, { condition: 'good' })).status, 200);
  const list = await principal.get('/api/inventory/assets');
  assert.ok(list.body.find((x: any) => x.tag === 'IMR/ICT/9001' && !x.holder));
});

test('inventory stays inside its school', async () => {
  const outsider = await as('principal@lakeview.test');
  const [item] = await sys<{ id: string }>(`select id from inv_items where institution_id = $1 limit 1`, [imara]);
  assert.equal((await outsider.get(`/api/inventory/items/${item.id}`)).status, 404);
  const items = await outsider.get('/api/inventory/items');
  assert.equal(items.status, 200);
  assert.equal(items.body.length, 0);
  assert.equal((await outsider.post('/api/inventory/movements', { kind: 'receive', itemId: item.id, quantity: 5 })).status, 404);
  const [req] = await sys<{ id: string }>(`select id from inv_requisitions where institution_id = $1 limit 1`, [imara]);
  assert.equal((await outsider.post(`/api/inventory/requisitions/${req.id}/decide`, { approve: true })).status, 404);
});
