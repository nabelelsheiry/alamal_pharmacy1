const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { as, pool, resetDb, createStaff, createDrug, createBatch, createPrescription } = require('./helpers');

let staff, drug, today;
before(async () => {
  await resetDb();
  staff = await createStaff();
  today = new Date().toISOString().slice(0, 10);
  drug = await createDrug({ name: 'Report Drug', unit_price: '10.00' });
  await createBatch(drug.id, { quantity: 100, cost_price: '6.00' });
  await createBatch(drug.id, { quantity: 7, expiresInDays: -4, cost_price: '6.00' });
  const m = as(staff.pharmacist);
  const sale1 = (await m.post('/api/sales', { items: [{ drug_id: drug.id, quantity: 4 }] })).body;
  await m.post('/api/sales', { items: [{ drug_id: drug.id, quantity: 4 }], discount: '5.00' });
  await m.post(`/api/sales/${sale1.id}/return`, { items: [{ sale_item_id: sale1.items[0].id, quantity: 1 }], reason: 'Report test' });
});
after(() => pool.end());

describe('reports', () => {
  it('summarises sales, discounts, refunds and net per day', async () => {
    const res = await as(staff.manager).get(`/api/reports/sales?from=${today}&to=${today}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.rows.length, 1);
    const row = res.body.rows[0];
    assert.deepEqual([row.invoices, row.subtotal, row.discount, row.total, row.refunds, row.net], [2, '80.00', '5.00', '75.00', '10.00', '65.00']);
  });

  it('ranks top sellers by net units after returns', async () => {
    const res = await as(staff.manager).get('/api/reports/top-selling');
    assert.equal(res.body.rows[0].name, 'Report Drug');
    assert.equal(res.body.rows[0].units, 7);
    assert.equal(res.body.rows[0].revenue, '70.00');
  });

  it('values inventory excluding expired stock and shows expired quantity separately', async () => {
    const res = await as(staff.manager).get('/api/reports/inventory');
    const row = res.body.rows.find((r) => r.id === drug.id);
    assert.equal(row.stock, 93);
    assert.equal(row.expired_qty, 7);
    assert.equal(row.cost_value, '558.00');
    assert.equal(row.retail_value, '930.00');
  });

  it('lists expiring and expired batches with a configurable window', async () => {
    const near = await createDrug(); const batch = await createBatch(near.id, { quantity: 3, expiresInDays: 20 });
    const res = await as(staff.pharmacist).get('/api/reports/expiry?days=30');
    const found = res.body.rows.find((r) => r.batch_id === batch.id);
    assert.equal(found.days_left, 20);
    assert.ok(res.body.rows.some((r) => r.days_left < 0), 'already-expired stock is included');
    assert.ok(!(await as(staff.pharmacist).get('/api/reports/expiry?days=10')).body.rows.some((r) => r.batch_id === batch.id));
    assert.equal((await as(staff.pharmacist).get('/api/reports/expiry?days=0')).status, 400);
  });

  it('exports CSV with a BOM, a header row and a download name', async () => {
    const res = await as(staff.manager).get(`/api/reports/sales?from=${today}&to=${today}&format=csv`);
    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /text\/csv/);
    assert.match(res.headers['content-disposition'], /sales-report\.csv/);
    assert.ok(res.text.startsWith('\uFEFFday,invoices,subtotal,discount,total,refunds,net'));
    assert.equal((await as(staff.manager).get('/api/reports/sales?format=xml')).status, 400);
  });

  it('validates date ranges and returns empty results for quiet periods', async () => {
    const m = as(staff.manager);
    assert.equal((await m.get('/api/reports/sales?from=2024-02-31&to=2024-03-01')).status, 400);
    assert.equal((await m.get('/api/reports/sales?from=2024-03-02&to=2024-03-01')).status, 400);
    assert.deepEqual((await m.get('/api/reports/sales?from=2020-01-01&to=2020-01-31')).body.rows, []);
  });

  it('exposes the controlled-drug register with patient and doctor details', async () => {
    const ctrl = await createDrug({ name: 'Controlled X', is_controlled: true, unit_price: '50.00' });
    await createBatch(ctrl.id, { quantity: 10 });
    const rx = await createPrescription(staff.pharmacist, { patient_name: 'Nadia', doctor_name: 'Dr. Omar' });
    await as(staff.pharmacist).post('/api/sales', { items: [{ drug_id: ctrl.id, quantity: 2 }], prescription_id: rx.id });
    const res = await as(staff.pharmacist).get(`/api/reports/controlled-register?from=${today}&to=${today}`);
    assert.equal(res.body.rows.length, 1);
    assert.deepEqual([res.body.rows[0].drug, res.body.rows[0].quantity, res.body.rows[0].patient_name, res.body.rows[0].doctor_name], ['Controlled X', 2, 'Nadia', 'Dr. Omar']);
  });
});
