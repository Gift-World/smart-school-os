import type { Tx } from '../../core/db/client.js';
import type { DemoSeed } from '../../core/db/seed-context.js';
import { addDays } from '../../core/lib/time.js';
import { prng } from '../boarding/seed.js';

/**
 * Stores & inventory demo data for every sample school: a main store, a science lab store, a
 * sports store and the exams strongroom, about forty catalogue items with two months of
 * receipts and issues, lab chemicals and first-aid stock with batches and expiry dates,
 * suppliers, purchase orders and requisitions in every state, and a tagged asset register.
 * Kitchen food stays in the campus module. Deterministic through its own PRNG seeded from the
 * school name.
 */
export const seedInventory: DemoSeed = async (tx, ctx) => {
  if (!ctx.students.length) return;
  const R = prng(`inventory:${ctx.schoolName}`);
  const inst = ctx.institutionId;
  const q = async <T = any>(sql: string, p: unknown[] = []) => (await tx.query<T>(sql, p)).rows;
  const tertiary = ['tvet', 'college', 'university'].includes(ctx.type);
  const primary = ctx.type === 'primary';
  const at = (date: string, hhmm: string) => `${date}T${hhmm}:00+03:00`;
  const prefix = ctx.schoolName.split(' ')[0].slice(0, 3).toUpperCase();
  const actor = ctx.users.bursar;

  // Stores
  const storeDefs: [string, string][] = [
    ['Main Store', 'general'],
    [primary ? 'Science Corner Store' : tertiary ? 'Laboratory Store' : 'Science Lab Store', 'lab'],
    ['Sports Store', 'sports'],
    [tertiary ? 'Examinations Office' : 'Exams Strongroom', 'exams'],
  ];
  const stores: Record<string, string> = {};
  for (const [name, kind] of storeDefs) stores[kind] = (await q<{ id: string }>(`insert into inv_stores (institution_id, name, kind, keeper_staff_id) values ($1,$2,$3,$4) returning id`, [inst, name, kind, kind === 'general' ? ctx.staffIds.bursar : null]))[0].id;

  // Catalogue: [name, category, unit, reorder level, unit cost KES, store kind, batches?, monthly use]
  type Def = [string, string, string, number, number, string, boolean, number];
  const defs: Def[] = [
    ['A4 printing paper (ream)', 'stationery', 'reams', 40, 650, 'general', false, 45],
    ['Exercise books, 96 pages', 'stationery', 'pcs', 300, 38, 'general', false, 320],
    ['Exercise books, 200 pages', 'stationery', 'pcs', 150, 75, 'general', false, 140],
    ['Blue ballpoint pens (box of 50)', 'stationery', 'boxes', 10, 650, 'general', false, 8],
    ['Whiteboard markers (pack of 4)', 'stationery', 'packs', 30, 420, 'general', false, 26],
    ['Chalk, white (box)', 'stationery', 'boxes', 20, 120, 'general', false, 12],
    ['Manila paper (sheet)', 'stationery', 'sheets', 100, 15, 'general', false, 60],
    ['Box files', 'stationery', 'pcs', 20, 180, 'general', false, 6],
    ['Printer toner, HP 85A', 'ict', 'cartridges', 4, 5800, 'general', false, 2],
    ['Photocopier toner', 'ict', 'cartridges', 2, 9500, 'general', false, 1],
    ['Liquid soap (20 L jerrycan)', 'cleaning', 'jerrycans', 6, 2100, 'general', false, 5],
    ['Bleach (5 L)', 'cleaning', 'bottles', 8, 650, 'general', false, 6],
    ['Toilet paper (pack of 10)', 'cleaning', 'packs', 30, 450, 'general', false, 28],
    ['Mops', 'cleaning', 'pcs', 10, 350, 'general', false, 4],
    ['Brooms, soft', 'cleaning', 'pcs', 12, 250, 'general', false, 5],
    ['Detergent powder (5 kg)', 'cleaning', 'bags', 6, 1150, 'general', false, 4],
    ['Hand sanitiser (5 L)', 'medical', 'bottles', 4, 1800, 'general', true, 2],
    ['First aid kit refill', 'medical', 'kits', 3, 2500, 'general', true, 1],
    ['Bulb, LED 18 W', 'maintenance', 'pcs', 15, 280, 'general', false, 8],
    ['Padlocks, heavy duty', 'maintenance', 'pcs', 10, 550, 'general', false, 3],
    ['Football, size 5', 'sports', 'pcs', 6, 2400, 'sports', false, 2],
    ['Netball', 'sports', 'pcs', 4, 2200, 'sports', false, 1],
    ['Volleyball', 'sports', 'pcs', 4, 2600, 'sports', false, 1],
    ['Training bibs (set of 10)', 'sports', 'sets', 2, 3200, 'sports', false, 0.3],
    ['Athletics spikes', 'sports', 'pairs', 4, 3500, 'sports', false, 0.4],
    ['Answer booklets, 8 pages', 'exams', 'pcs', 500, 12, 'exams', false, 450],
    ['Graph paper (sheet)', 'exams', 'sheets', 300, 6, 'exams', false, 220],
    ['Exam envelopes, A3 security', 'exams', 'pcs', 100, 45, 'exams', false, 60],
    ['Candidate number labels (roll)', 'exams', 'rolls', 4, 900, 'exams', false, 1],
  ];
  const lab: Def[] = primary
    ? [
        ['Magnifying glasses', 'lab', 'pcs', 10, 250, 'lab', false, 1],
        ['Seed trays', 'lab', 'pcs', 10, 180, 'lab', false, 2],
        ['Litmus paper (pack)', 'lab', 'packs', 5, 350, 'lab', true, 2],
      ]
    : [
        ['Hydrochloric acid, 2.5 L', 'lab', 'bottles', 3, 2800, 'lab', true, 1.2],
        ['Sulphuric acid, 2.5 L', 'lab', 'bottles', 2, 3100, 'lab', true, 0.8],
        ['Sodium hydroxide pellets, 500 g', 'lab', 'tins', 3, 1450, 'lab', true, 1],
        ['Copper(II) sulphate, 500 g', 'lab', 'tins', 2, 1900, 'lab', true, 0.6],
        ['Ethanol, 2.5 L', 'lab', 'bottles', 2, 2400, 'lab', true, 0.7],
        ['Universal indicator solution', 'lab', 'bottles', 3, 950, 'lab', true, 1],
        ['Filter paper (box of 100)', 'lab', 'boxes', 4, 750, 'lab', false, 1.5],
        ['Test tubes (pack of 12)', 'lab', 'packs', 10, 480, 'lab', false, 4],
        ['Microscope slides (box of 50)', 'lab', 'boxes', 4, 650, 'lab', false, 1],
        ['Bunsen burner tubing (m)', 'lab', 'metres', 10, 160, 'lab', false, 2],
      ];
  const all = [...defs, ...lab];
  const items: { id: string; name: string; cost: number; store: string; batches: boolean; use: number; reorder: number; cat: string }[] = [];
  const size = Math.max(0.4, ctx.students.length / 90);
  for (const [i, [name, cat, unit, reorder, cost, store, batches, use]] of all.entries()) {
    const id = (await q<{ id: string }>(
      `insert into inv_items (institution_id, name, sku, category, unit, reorder_level, store_id, tracks_batches, last_cost) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
      [inst, name, `${prefix}-${String(i + 1).padStart(3, '0')}`, cat, unit, Math.max(1, Math.round(reorder * size)), stores[store], batches, cost],
    ))[0].id;
    items.push({ id, name, cost, store: stores[store], batches, use: use * size, reorder: Math.max(1, Math.round(reorder * size)), cat });
  }

  // Two months of movements: an opening delivery, a mid-period top-up and weekly issues.
  const depts = tertiary ? ['School of Computing', 'School of Business', 'Registry', 'Finance Office', 'Estates'] : primary ? ['Lower Primary', 'Upper Primary', 'ECDE', 'Office', 'Games'] : ['Sciences', 'Languages', 'Mathematics', 'Humanities', 'Games', 'Office', 'Boarding'];
  const deptFor = (cat: string) => (cat === 'lab' ? depts[0] : cat === 'sports' ? (depts.includes('Games') ? 'Games' : depts.at(-1)!) : cat === 'cleaning' ? (tertiary ? 'Estates' : primary ? 'Office' : 'Boarding') : cat === 'exams' ? (tertiary ? 'Registry' : 'Exams office') : depts[Math.floor(R() * depts.length)]);
  const teacherIds = ctx.teachers.map((t) => t.id);
  const mv: unknown[][] = [];
  const stockOf = new Map<string, number>();
  const batchRows: unknown[][] = [];
  const start = addDays(ctx.today, -62);
  for (const [idx, it] of items.entries()) {
    const low = idx % 9 === 4; // a few items end up below their reorder level
    const opening = Math.ceil(it.use * 2.4 + it.reorder * (low ? 0.2 : 1.4));
    const topUp = low ? 0 : Math.ceil(it.use * 0.8);
    let qty = 0;
    const receive = (date: string, n: number, batch?: { no: string; exp: string }) => {
      if (n <= 0) return;
      qty += n;
      mv.push([inst, it.id, it.store, 'receive', n, it.cost, null, null, null, null, null, batch ? `Batch ${batch.no}` : 'Delivery', actor, at(date, '10:15')]);
      if (batch) batchRows.push([inst, it.id, it.store, batch.no, batch.exp, n, at(date, '10:15')]);
    };
    if (it.batches) {
      // Lab chemicals: one batch expiring soon (or already expired), one fresh.
      const soon = idx % 3 === 0 ? addDays(ctx.today, -6) : addDays(ctx.today, 20 + Math.floor(R() * 30));
      receive(start, Math.ceil(opening * 0.4), { no: `LOT-${2400 + idx}A`, exp: soon });
      receive(addDays(start, 2), Math.ceil(opening * 0.6), { no: `LOT-${2400 + idx}B`, exp: addDays(ctx.today, 300 + Math.floor(R() * 300)) });
    } else receive(start, opening);
    if (topUp) receive(addDays(start, 30), topUp);
    // Weekly issues, never more than what is on the shelf.
    for (let w = 0; w < 9; w++) {
      let n = Math.round((it.use / 4.3) * (0.6 + R() * 0.8) * 100) / 100;
      if (it.use < 1) n = R() < it.use ? 1 : 0;
      else n = Math.max(1, Math.round(n));
      if (!n || n > qty) continue;
      qty -= n;
      const date = addDays(start, 3 + w * 7);
      if (date >= ctx.today) continue;
      const toStaff = R() < 0.5 && teacherIds.length ? teacherIds[Math.floor(R() * teacherIds.length)] : null;
      mv.push([inst, it.id, it.store, 'issue', -n, it.cost, null, null, null, toStaff, deptFor(it.cat), null, actor, at(date, '08:40')]);
    }
    stockOf.set(it.id, qty);
  }
  // A stock-take adjustment so the history shows one.
  const toner = items.find((i) => i.name.startsWith('Whiteboard markers'))!;
  if ((stockOf.get(toner.id) ?? 0) > 3) {
    stockOf.set(toner.id, stockOf.get(toner.id)! - 2);
    mv.push([inst, toner.id, toner.store, 'adjust', -2, toner.cost, null, null, null, null, null, 'Stock take: 2 packs dried out', actor, at(addDays(ctx.today, -9), '15:30')]);
  }
  await insertMany(tx, 'inv_movements', ['institution_id', 'item_id', 'store_id', 'kind', 'quantity', 'unit_cost', 'batch_id', 'requisition_id', 'po_id', 'issued_to_staff_id', 'department', 'note', 'recorded_by', 'recorded_at'], mv);
  await insertMany(tx, 'inv_stock', ['institution_id', 'item_id', 'store_id', 'quantity'], items.map((i) => [inst, i.id, i.store, stockOf.get(i.id) ?? 0]));
  // Batch balances: a little of the older lot is still on the shelf (so expiry alerts show), the rest is the fresh lot.
  for (const it of items.filter((i) => i.batches)) {
    const left = stockOf.get(it.id) ?? 0;
    const [old, fresh] = batchRows.filter((b) => b[1] === it.id);
    const oldKeep = Math.min(Number(old[5]), Math.ceil(left * 0.35));
    old[5] = oldKeep;
    fresh[5] = left - oldKeep;
  }
  await insertMany(tx, 'inv_batches', ['institution_id', 'item_id', 'store_id', 'batch_no', 'expiry_date', 'quantity', 'received_at'], batchRows);

  // Suppliers (fictional Kenyan businesses)
  const sup = async (name: string, person: string, phone: string, pin: string, supplies: string) =>
    (await q<{ id: string }>(`insert into inv_suppliers (institution_id, name, contact_person, phone, email, kra_pin, supplies) values ($1,$2,$3,$4,$5,$6,$7) returning id`, [
      inst, name, person, phone, `orders@${name.toLowerCase().replace(/[^a-z]+/g, '')}.test`, pin, supplies,
    ]))[0].id;
  const sStationery = await sup('Mwangi & Sons Stationers', 'Peter Mwangi', '+254722510101', 'P051234567A', 'Paper, exercise books, pens, toner');
  const sLab = await sup('Maabara Scientific Supplies', 'Dr. Ruth Achieng', '+254733510202', 'P051234568B', 'Laboratory chemicals and glassware');
  const sClean = await sup('Usafi Cleaning Solutions', 'Hassan Omar', '+254711510303', 'P051234569C', 'Detergents, soap, mops, sanitiser');
  const sSports = await sup('Mashujaa Sports Kenya', 'Brian Otieno', '+254700510404', 'P051234570D', 'Balls, bibs, athletics kit');
  const byName = (n: string) => items.find((i) => i.name.startsWith(n))!;

  // Purchase orders in every state
  let poNo = 0;
  const po = async (supplier: string, status: string, created: string, lines: [string, number, number][], storeKind = 'general') => {
    const id = (await q<{ id: string }>(
      `insert into inv_purchase_orders (institution_id, number, supplier_id, store_id, status, expected_on, created_by, sent_at, created_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
      [inst, `PO-${String(++poNo).padStart(4, '0')}`, supplier, stores[storeKind], status, addDays(created, 7), actor, status === 'draft' ? null : at(created, '11:00'), at(created, '10:00')],
    ))[0].id;
    for (const [name, qty, received] of lines) {
      const it = byName(name);
      await q(`insert into inv_po_lines (institution_id, po_id, item_id, qty_ordered, unit_cost, qty_received) values ($1,$2,$3,$4,$5,$6)`, [inst, id, it.id, qty, it.cost, received]);
    }
  };
  const n = (x: number) => Math.max(1, Math.round(x * size));
  await po(sStationery, 'received', addDays(ctx.today, -40), [['A4 printing paper', n(40), n(40)], ['Exercise books, 96', n(400), n(400)]]);
  await po(sClean, 'partly_received', addDays(ctx.today, -10), [['Liquid soap', n(6), n(3)], ['Toilet paper', n(30), n(30)], ['Bleach', n(8), 0]]);
  if (!primary) await po(sLab, 'sent', addDays(ctx.today, -4), [['Hydrochloric acid', 4, 0], ['Test tubes', n(12), 0]], 'lab');
  await po(sSports, 'draft', addDays(ctx.today, -1), [['Football', 4, 0], ['Netball', 3, 0]], 'sports');

  // Requisitions from teachers in every state
  const t = ctx.teachers;
  let reqNo = 0;
  const req = async (staffIdx: number, dept: string, purpose: string, status: string, created: string, lines: [string, number, number | null, number][], note?: string) => {
    const teacher = t[staffIdx % t.length];
    const uid = (await q<{ user_id: string | null }>(`select user_id from staff where id = $1`, [teacher.id]))[0]?.user_id ?? null;
    const id = (await q<{ id: string }>(
      `insert into inv_requisitions (institution_id, number, requested_by, requester_staff_id, department, purpose, needed_by, status, decided_by, decided_at, decision_note, created_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id`,
      [inst, `REQ-${String(++reqNo).padStart(4, '0')}`, uid, teacher.id, dept, purpose, addDays(created, 5), status, status === 'pending' ? null : actor, status === 'pending' ? null : at(addDays(created, 1), '09:00'), note ?? null, at(created, '13:00')],
    ))[0].id;
    for (const [name, qty, approved, issued] of lines) await q(`insert into inv_requisition_lines (institution_id, requisition_id, item_id, qty_requested, qty_approved, qty_issued) values ($1,$2,$3,$4,$5,$6)`, [inst, id, byName(name).id, qty, approved, issued]);
  };
  const sci = primary ? 'Upper Primary' : tertiary ? depts[0] : 'Sciences';
  await req(0, depts[1] ?? 'Languages', 'Composition exercise for the whole year group', 'pending', addDays(ctx.today, -1), [['Exercise books, 200', 40, null, 0], ['Manila paper', 30, null, 0]]);
  await req(2, sci, primary ? 'Science corner practicals' : 'Practical on rates of reaction', 'pending', addDays(ctx.today, -2), primary ? [['Litmus paper', 2, null, 0]] : [['Hydrochloric acid', 1, null, 0], ['Test tubes', 3, null, 0]]);
  await req(1, 'Mathematics', 'Graph work for the end of term test', 'approved', addDays(ctx.today, -3), [['Graph paper', 120, 100, 0], ['Whiteboard markers', 4, 4, 0]]);
  await req(3, depts[3] ?? 'Office', 'Staffroom supplies', 'partly_issued', addDays(ctx.today, -6), [['A4 printing paper', 10, 10, 6], ['Box files', 6, 6, 6]]);
  await req(4, 'Games', 'Inter-house tournament', 'issued', addDays(ctx.today, -15), [['Football', 2, 2, 2]]);
  await req(5, depts[0], 'Extra toner for the department printer', 'declined', addDays(ctx.today, -8), [['Printer toner', 3, 0, 0]], 'Toner is issued to the office printer only. Send print jobs to the office.');

  // Asset register: tagged equipment with custodians and a few items out on loan.
  const assets: [string, string, string, string, string, number, string][] = [
    ['ICT', 'Epson projector EB-X06', 'ict', tertiary ? 'LH 1' : 'Staffroom', 'good', 68000, 'X06K1'],
    ['ICT', 'Epson projector EB-X06', 'ict', tertiary ? 'LH 2' : 'Science block', 'fair', 68000, 'X06K2'],
    ['ICT', 'HP ProBook 450 laptop', 'ict', 'ICT office', 'good', 92000, 'HPB1'],
    ['ICT', 'HP ProBook 450 laptop', 'ict', 'ICT office', 'good', 92000, 'HPB2'],
    ['ICT', 'Lenovo ThinkPad E14 laptop', 'ict', 'ICT office', 'new', 105000, 'LTE1'],
    ['ICT', 'Canon imageRUNNER photocopier', 'ict', 'Office', 'good', 385000, 'CIR1'],
    ['ICT', 'HP LaserJet printer', 'ict', 'Staffroom', 'poor', 34000, 'HLJ1'],
    ['FUR', 'Staffroom table, mahogany', 'furniture', 'Staffroom', 'good', 24000, ''],
    ['FUR', 'Office chairs (set of 6)', 'furniture', 'Office', 'fair', 36000, ''],
    ['FUR', 'Steel filing cabinet, 4 drawer', 'furniture', 'Office', 'good', 28000, ''],
    ['SPT', 'Public address system', 'music', 'Hall', 'good', 75000, 'PA01'],
    ['SPT', 'Portable goalposts (pair)', 'sports', 'Field', 'good', 48000, ''],
  ];
  if (!primary) assets.push(['LAB', 'Compound microscope', 'lab', 'Biology lab', 'good', 42000, 'MIC1'], ['LAB', 'Compound microscope', 'lab', 'Biology lab', 'broken', 42000, 'MIC2'], ['LAB', 'Digital balance, 0.01 g', 'lab', 'Chemistry lab', 'good', 26000, 'BAL1']);
  const counters: Record<string, number> = {};
  const assetIds: { id: string; name: string; cond: string }[] = [];
  for (const [code, name, cat, loc, cond, cost, serial] of assets) {
    counters[code] = (counters[code] ?? 0) + 1;
    const custodian = cat === 'ict' ? ctx.staffIds.deputy : cat === 'lab' && t[2] ? t[2].id : ctx.staffIds.bursar;
    const id = (await q<{ id: string }>(
      `insert into inv_assets (institution_id, tag, name, category, serial_no, location, custodian_staff_id, condition, purchased_on, cost, notes) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
      [inst, `${prefix}/${code}/${String(counters[code]).padStart(4, '0')}`, name, cat, serial ? `SN-${serial}${Math.floor(R() * 90000 + 10000)}` : null, loc, custodian, cond, addDays(ctx.today, -200 - Math.floor(R() * 1200)), cost, cond === 'broken' ? 'Fine focus knob broken. Awaiting repair quote.' : null],
    ))[0].id;
    assetIds.push({ id, name, cond });
  }
  const laptops = assetIds.filter((a) => a.name.includes('laptop'));
  const projector = assetIds.find((a) => a.name.includes('projector'));
  const loans: [string, string, string, string][] = [];
  if (laptops[0] && t[0]) loans.push([laptops[0].id, t[0].id, addDays(ctx.today, -20), addDays(ctx.today, 40)]);
  if (laptops[1] && t[1]) loans.push([laptops[1].id, t[1].id, addDays(ctx.today, -35), addDays(ctx.today, -5)]); // overdue
  if (projector && t[3]) loans.push([projector.id, t[3].id, addDays(ctx.today, -2), addDays(ctx.today, 1)]);
  for (const [assetId, staffId, issued, due] of loans) await q(`insert into inv_asset_loans (institution_id, asset_id, staff_id, issued_at, due_on, issued_by) values ($1,$2,$3,$4,$5,$6)`, [inst, assetId, staffId, at(issued, '09:30'), due, actor]);
  if (laptops[2] && t[4]) await q(`insert into inv_asset_loans (institution_id, asset_id, staff_id, issued_at, due_on, returned_at, condition_in, issued_by) values ($1,$2,$3,$4,$5,$6,'good',$7)`, [inst, laptops[2].id, t[4].id, at(addDays(ctx.today, -50), '09:00'), addDays(ctx.today, -30), at(addDays(ctx.today, -31), '16:00'), actor]);
};

async function insertMany(tx: Tx, table: string, cols: string[], rows: unknown[][]) {
  for (let i = 0; i < rows.length; i += 300) {
    const chunk = rows.slice(i, i + 300);
    const params: unknown[] = [];
    const values = chunk.map((r) => '(' + r.map((v) => (params.push(v), `$${params.length}`)).join(',') + ')').join(',');
    await tx.query(`insert into ${table} (${cols.join(',')}) values ${values}`, params);
  }
}
