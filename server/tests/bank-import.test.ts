import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, idOf, type App } from './helpers.js';
import { withSystem } from '../src/core/db/client.js';
import { admissionCandidates, parseBankDate } from '../src/operations/finance/bank-import.js';

let app: App;
before(async () => {
  app = await setup();
});

const bursar = () => new Client(app).login('bursar@mwangaza.test');
const mwangaza = () => idOf(`select id from institutions where slug like 'mwangaza%' limit 1`);
const today = new Date().toISOString().slice(0, 10);

/** Learners at Mwangaza with a unique name whose primary guardian has only that child. */
async function learners() {
  const inst = await mwangaza();
  return withSystem(async (tx) => {
    const rows = (
      await tx.query<any>(
        `select distinct on (s.admission_no) s.id, s.admission_no, s.first_name || ' ' || s.last_name as name, g.full_name as guardian
         from students s join student_guardians sg on sg.student_id = s.id join guardians g on g.id = sg.guardian_id
         where s.institution_id = $1
           and (select count(*) from students s2 where s2.institution_id = $1 and s2.first_name = s.first_name and s2.last_name = s.last_name) = 1
           and (select count(*) from student_guardians x where x.guardian_id = g.id) = 1
           and (select count(*) from guardians g2 where g2.institution_id = $1 and g2.full_name = g.full_name) = 1
           and not exists (select 1 from guardians g3 where g3.institution_id = $1 and g3.full_name = s.first_name || ' ' || s.last_name)
           and not exists (select 1 from students s3 where s3.institution_id = $1 and s3.first_name || ' ' || s3.last_name = g.full_name)
         order by s.admission_no`,
        [inst],
      )
    ).rows;
    return rows;
  });
}

test('date and admission-number parsing', () => {
  assert.equal(parseBankDate('2026-12-05'), '2026-12-05');
  assert.equal(parseBankDate('05/12/2026'), '2026-12-05');
  assert.equal(parseBankDate('5-12-26'), '2026-12-05');
  assert.equal(parseBankDate('05 Dec 2026'), '2026-12-05');
  assert.equal(parseBankDate('05-DEC-26'), '2026-12-05');
  assert.equal(parseBankDate('31/02/2026'), null);
  assert.equal(parseBankDate('soon'), null);
  const keys = admissionCandidates('247247 SCHOOLACC#ADM2284 ref').map((c) => c.key);
  assert.ok(keys.includes('2284'));
  assert.ok(admissionCandidates('Fees ACC#0042').some((c) => c.key === '42' && c.marked));
});

test('check matches by admission number and name, flags duplicates and skips debits', async () => {
  const b = await bursar();
  const [a, n, g] = await learners();
  assert.ok(a && n && g, 'need three learners with unique names');
  const rows = [
    { date: today, amount: 1500, reference: 'BK-T1-001', description: `247247 SCHOOLACC#ADM${a.admission_no}` },
    { date: today, amount: '2,000.00', reference: 'BK-T1-002', description: `School fees adm ${a.admission_no.toLowerCase()}` },
    { date: today, amount: 700, reference: 'BK-T1-003', description: 'Cash deposit', payerName: n.name.toUpperCase() },
    { date: today, amount: 900, reference: 'BK-T1-004', description: 'Transfer', payerName: g.guardian.split(' ').reverse().join(' ') },
    { date: today, amount: 800, reference: 'BK-T1-005', description: 'Deposit by someone unknown' },
    { date: today, amount: 800, reference: 'bk-t1-005', description: 'Same reference again' },
    { date: today, amount: -3000, reference: 'BK-T1-006', description: 'Bank charges' },
    { date: today, amount: 0, reference: 'BK-T1-007', description: 'Zero' },
  ];
  const r = await b.post('/api/finance/bank-import', { rows });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.dryRun, true);
  const st = r.body.rows.map((x: any) => x.status);
  assert.deepEqual(st, ['matched', 'matched', 'matched', 'matched', 'unmatched', 'duplicate', 'ignored', 'ignored']);
  assert.equal(r.body.rows[0].learner.id, a.id);
  assert.equal(r.body.rows[0].confidence, 'high');
  assert.equal(r.body.rows[0].matchedBy, 'admission');
  assert.equal(r.body.rows[1].learner.id, a.id);
  assert.equal(r.body.rows[1].amount, 2000);
  assert.equal(r.body.rows[2].learner.id, n.id);
  assert.equal(r.body.rows[2].matchedBy, 'name');
  assert.equal(r.body.rows[3].learner.id, g.id, 'guardian name, surname first');
  assert.equal(r.body.summary.matched, 4);
  assert.equal(r.body.summary.posted, 0);
  // A check posts nothing.
  const none = await withSystem(async (tx) => (await tx.query(`select 1 from payments where reference like 'BK-T1-%'`)).rows.length);
  assert.equal(none, 0);
});

test('import posts matched rows, lowers the balance, issues receipts and is idempotent', async () => {
  const b = await bursar();
  const [a, , , other] = await learners();
  const before = (await b.get(`/api/finance/learners/${a.id}`)).body.balance;
  const rows = [
    { date: today, amount: 1234, reference: 'BK-T2-001', description: `Fees #${a.admission_no}` },
    { date: today, amount: 555, reference: 'BK-T2-002', description: 'Unknown depositor' },
  ];
  const r = await b.post('/api/finance/bank-import', { dryRun: false, rows });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.summary.posted, 1);
  assert.equal(r.body.rows[0].posted, true);
  assert.match(r.body.rows[0].receiptNo, /^RCT-\d{4}-\d{5}$/);
  assert.equal(r.body.rows[1].status, 'unmatched');
  assert.equal(r.body.rows[1].posted, false);
  const after = await b.get(`/api/finance/learners/${a.id}`);
  assert.equal(after.body.balance, before - 1234);
  const pay = await b.get(`/api/finance/payments/${r.body.rows[0].paymentId}`);
  assert.equal(pay.body.method, 'bank');
  assert.equal(pay.body.reference, 'BK-T2-001');
  assert.equal(pay.body.status, 'confirmed');
  const audited = await withSystem(async (tx) => (await tx.query(`select 1 from audit_log where action = 'payment.recorded' and entity_id = $1`, [r.body.rows[0].paymentId])).rows.length);
  assert.equal(audited, 1);

  // Same statement again: the posted row is a duplicate; the bursar assigns the unmatched one.
  const again = await b.post('/api/finance/bank-import', { dryRun: false, rows: [rows[0], { ...rows[1], studentId: other.id }] });
  assert.equal(again.status, 201, JSON.stringify(again.body));
  assert.equal(again.body.rows[0].status, 'duplicate');
  assert.equal(again.body.rows[1].status, 'matched');
  assert.equal(again.body.rows[1].matchedBy, 'chosen');
  assert.equal(again.body.summary.posted, 1);
  assert.equal((await b.get(`/api/finance/learners/${a.id}`)).body.balance, before - 1234, 'not posted twice');
  const count = await withSystem(async (tx) => (await tx.query(`select 1 from payments where upper(reference) like 'BK-T2-%'`)).rows.length);
  assert.equal(count, 2);
});

test('another school\'s admission numbers and learners never match', async () => {
  const b = await bursar();
  const inst = await mwangaza();
  const foreign = await withSystem(async (tx) =>
    (
      await tx.query<any>(
        `select s.id, s.admission_no from students s where s.institution_id <> $1
           and not exists (select 1 from students m where m.institution_id = $1 and upper(m.admission_no) = upper(s.admission_no)) limit 1`,
        [inst],
      )
    ).rows[0],
  );
  assert.ok(foreign);
  const r = await b.post('/api/finance/bank-import', { rows: [{ date: today, amount: 1000, reference: 'BK-T3-001', description: `ADM${foreign.admission_no}` }] });
  assert.equal(r.status, 200);
  assert.equal(r.body.rows[0].status, 'unmatched');
  // Choosing a learner from another school is not honoured either.
  const chosen = await b.post('/api/finance/bank-import', { dryRun: false, rows: [{ date: today, amount: 1000, reference: 'BK-T3-002', description: 'x', studentId: foreign.id }] });
  assert.equal(chosen.body.rows[0].status, 'unmatched');
  assert.equal(chosen.body.summary.posted, 0);
});

test('limits and permissions', async () => {
  const b = await bursar();
  const big = Array.from({ length: 1001 }, (_, i) => ({ date: today, amount: 1, reference: `BK-BIG-${i}` }));
  assert.equal((await b.post('/api/finance/bank-import', { rows: big })).status, 422);
  const parent = await new Client(app).login('parent@mwangaza.test');
  assert.equal((await parent.post('/api/finance/bank-import', { rows: [{ amount: 1, reference: 'X' }] })).status, 403);
});
