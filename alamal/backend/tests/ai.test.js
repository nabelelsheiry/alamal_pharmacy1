const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { as, pool, resetDb, createStaff, createDrug, createBatch, createCustomer, createSupplier, createPrescription, insertHistoricSale } = require('./helpers');

let staff;
before(async () => { await resetDb(); staff = await createStaff(); });
after(() => pool.end());

/** Sells `perWeek` units in each of the last `weeks` weeks. */
async function sellHistory(drug, batch, perWeek, weeks = 8) {
  for (let w = 0; w < weeks; w++) {
    await insertHistoricSale({ cashier: staff.cashier, drug, batch, quantity: perWeek, daysAgo: w * 7 + 1 });
  }
}

describe('demand forecasting (AI-01)', () => {
  it('suggests purchase quantities with an explanation, most urgent first', async () => {
    const busy = await createDrug({ name: 'Busy Drug', reorder_level: 5 });
    const busyBatch = await createBatch(busy.id, { quantity: 5 });
    await sellHistory(busy, busyBatch, 10);
    const stocked = await createDrug({ name: 'Well Stocked', reorder_level: 5 });
    const stockedBatch = await createBatch(stocked.id, { quantity: 500 });
    await sellHistory(stocked, stockedBatch, 5);
    const quiet = await createDrug({ name: 'Quiet Low', reorder_level: 10 });
    await createBatch(quiet.id, { quantity: 2 });

    const res = await as(staff.manager).get('/api/ai/forecast');
    assert.equal(res.status, 200);
    const byName = Object.fromEntries(res.body.rows.map((r) => [r.name, r]));
    assert.equal(byName['Busy Drug'].expected_weekly, 10);
    assert.equal(byName['Busy Drug'].suggested_qty, 35, '4 weeks x 10 = 40 target minus 5 in stock');
    assert.match(byName['Busy Drug'].reason, /Average demand 10\/week/);
    assert.equal(byName['Quiet Low'].suggested_qty, 8, 'no history: fall back to the reorder level');
    assert.equal(byName['Well Stocked'], undefined, 'no suggestion when stock already covers the target');
    const names = res.body.rows.map((r) => r.name);
    assert.ok(names.indexOf('Busy Drug') < names.indexOf('Quiet Low'), 'lowest weeks-of-cover first');
  });

  it('subtracts quantities already on order', async () => {
    const drug = await createDrug({ name: 'On Order Drug', reorder_level: 5 });
    const batch = await createBatch(drug.id, { quantity: 5 });
    await sellHistory(drug, batch, 10);
    const supplier = await createSupplier();
    const { rows: [po] } = await pool.query(`INSERT INTO purchase_orders (po_number, supplier_id, status, created_by) VALUES ('PO-T1', $1, 'sent', $2) RETURNING id`, [supplier.id, staff.manager.id]);
    await pool.query('INSERT INTO purchase_order_items (po_id, drug_id, quantity_ordered, quantity_received, unit_cost) VALUES ($1, $2, 20, 5, 3)', [po.id, drug.id]);
    const res = await as(staff.manager).get('/api/ai/forecast');
    const row = res.body.rows.find((r) => r.name === 'On Order Drug');
    assert.equal(row.on_order, 15);
    assert.equal(row.suggested_qty, 20);
  });

  it('is the same data the purchase-order screen uses and never orders by itself', async () => {
    const res = await as(staff.manager).get('/api/purchase-orders/suggestions');
    assert.equal(res.status, 200);
    assert.equal((await pool.query(`SELECT COUNT(*)::int AS n FROM purchase_orders WHERE status = 'draft'`)).rows[0].n, 0);
  });
});

describe('expiry-risk prediction (AI-02)', () => {
  it('flags batches unlikely to sell before expiry and recommends an action', async () => {
    const stuck = await createDrug({ name: 'Stuck Syrup' });
    const stuckBatch = await createBatch(stuck.id, { quantity: 10, expiresInDays: 40 });
    const fast = await createDrug({ name: 'Fast Seller' });
    const fastBatch = await createBatch(fast.id, { quantity: 10, expiresInDays: 40 });
    await sellHistory(fast, fastBatch, 7);
    const res = await as(staff.pharmacist).get('/api/ai/expiry-risk');
    assert.equal(res.status, 200);
    const risky = res.body.rows.find((r) => r.batch_id === stuckBatch.id);
    assert.equal(risky.units_at_risk, 10);
    assert.equal(risky.action, 'return_to_supplier');
    assert.match(risky.reason, /may expire unsold/);
    assert.ok(!res.body.rows.some((r) => r.batch_id === fastBatch.id), 'fast-moving stock is not flagged');
    assert.equal((await as(staff.cashier).get('/api/ai/expiry-risk')).status, 403);
  });

  it('accounts for stock ahead of a later batch in FEFO order', async () => {
    const drug = await createDrug({ name: 'Two Batches' });
    await createBatch(drug.id, { quantity: 20, expiresInDays: 30 });
    const later = await createBatch(drug.id, { quantity: 5, expiresInDays: 60 });
    const sold = await createBatch(drug.id, { quantity: 0, expiresInDays: 90 });
    await insertHistoricSale({ cashier: staff.cashier, drug, batch: sold, quantity: 12, daysAgo: 5 });
    const res = await as(staff.pharmacist).get('/api/ai/expiry-risk');
    const row = res.body.rows.find((r) => r.batch_id === later.id);
    assert.equal(row.ahead_qty, 20);
    assert.ok(row.units_at_risk > 0);
  });
});

describe('anomaly detection (AI-05)', () => {
  it('flags large price changes but not small ones', async () => {
    const drug = await createDrug({ unit_price: '10.00' });
    const m = as(staff.manager);
    await m.patch(`/api/drugs/${drug.id}`, { unit_price: '10.50' });
    let rows = (await m.get('/api/ai/anomalies')).body.rows;
    assert.ok(!rows.some((r) => r.type === 'price_change'));
    await m.patch(`/api/drugs/${drug.id}`, { unit_price: '20.00' });
    rows = (await m.get('/api/ai/anomalies')).body.rows;
    const hit = rows.find((r) => r.type === 'price_change');
    assert.ok(hit);
    assert.equal(hit.factors.new, '20.00');
  });

  it('flags controlled-drug sales above the usual maximum', async () => {
    const drug = await createDrug({ is_controlled: true, max_qty_per_sale: 2, name: 'Ctrl Anomaly' });
    await createBatch(drug.id, { quantity: 50 });
    const rx = await createPrescription(staff.pharmacist);
    await as(staff.pharmacist).post('/api/sales', { items: [{ drug_id: drug.id, quantity: 6 }], prescription_id: rx.id });
    const rows = (await as(staff.manager).get('/api/ai/anomalies')).body.rows;
    const hit = rows.find((r) => r.type === 'controlled_sale');
    assert.ok(hit);
    assert.match(hit.message, /6 x Ctrl Anomaly/);
  });

  it('flags theft/loss and large write-offs, ignores small corrections', async () => {
    const drug = await createDrug({ name: 'Adj Drug' });
    const batch = await createBatch(drug.id, { quantity: 100 });
    const p = as(staff.pharmacist);
    await p.post('/api/inventory/adjustments', { batch_id: batch.id, delta: -2, reason: 'count_correction' });
    let rows = (await as(staff.manager).get('/api/ai/anomalies')).body.rows.filter((r) => r.type === 'stock_adjustment');
    assert.equal(rows.length, 0);
    await p.post('/api/inventory/adjustments', { batch_id: batch.id, delta: -1, reason: 'theft_loss' });
    await p.post('/api/inventory/adjustments', { batch_id: batch.id, delta: -50, reason: 'damage' });
    rows = (await as(staff.manager).get('/api/ai/anomalies')).body.rows.filter((r) => r.type === 'stock_adjustment');
    assert.equal(rows.length, 2);
    assert.ok(rows.some((r) => r.severity === 'high'));
  });

  it('flags a user who processes many returns in a week', async () => {
    const drug = await createDrug({ name: 'Return Drug' });
    await createBatch(drug.id, { quantity: 50 });
    const p = as(staff.pharmacist);
    const sale = (await p.post('/api/sales', { items: [{ drug_id: drug.id, quantity: 10 }] })).body;
    for (let i = 0; i < 4; i++) await p.post(`/api/sales/${sale.id}/return`, { items: [{ sale_item_id: sale.items[0].id, quantity: 1 }], reason: 'Return' });
    assert.ok(!(await as(staff.manager).get('/api/ai/anomalies')).body.rows.some((r) => r.type === 'frequent_returns'));
    await p.post(`/api/sales/${sale.id}/return`, { items: [{ sale_item_id: sale.items[0].id, quantity: 1 }], reason: 'Return' });
    assert.ok((await as(staff.manager).get('/api/ai/anomalies')).body.rows.some((r) => r.type === 'frequent_returns'));
  });

  it('validates the window and is manager-only', async () => {
    assert.equal((await as(staff.manager).get('/api/ai/anomalies?days=0')).status, 400);
    assert.equal((await as(staff.pharmacist).get('/api/ai/anomalies')).status, 403);
  });
});

describe('interaction and allergy check (AI-03)', () => {
  let warfarin, ibuprofen, amox, panadol, customer;
  before(async () => {
    warfarin = await createDrug({ name: 'Coumadin', active_ingredient: 'Warfarin' });
    ibuprofen = await createDrug({ name: 'Brufen', active_ingredient: 'Ibuprofen' });
    amox = await createDrug({ name: 'Augmentin', active_ingredient: 'Amoxicillin + Clavulanic acid' });
    panadol = await createDrug({ name: 'Panadol', active_ingredient: 'Paracetamol', max_qty_per_sale: 3 });
    await pool.query(`INSERT INTO drug_interactions (ingredient_a, ingredient_b, severity, description) VALUES ('ibuprofen', 'warfarin', 'major', 'Increased bleeding risk')`);
    customer = await createCustomer({ allergies: 'Amoxicillin, Sulfa' });
  });
  const check = (body, user = staff.pharmacist) => as(user).post('/api/ai/interaction-check', body);

  it('warns about known interactions with severity', async () => {
    const res = await check({ items: [{ drug_id: warfarin.id, quantity: 1 }, { drug_id: ibuprofen.id, quantity: 1 }] });
    assert.equal(res.status, 200);
    assert.equal(res.body.warnings[0].type, 'interaction');
    assert.equal(res.body.warnings[0].severity, 'major');
  });

  it('warns about allergies, including combination products', async () => {
    const res = await check({ items: [{ drug_id: amox.id, quantity: 1 }], customer_id: customer.id });
    assert.ok(res.body.warnings.some((w) => w.type === 'allergy' && w.severity === 'major'));
    const safe = await check({ items: [{ drug_id: panadol.id, quantity: 1 }], customer_id: customer.id });
    assert.deepEqual(safe.body.warnings, []);
  });

  it('warns about duplicate therapy and unusual quantities', async () => {
    const twin = await createDrug({ name: 'Panadol Extra Twin', active_ingredient: 'Paracetamol' });
    const res = await check({ items: [{ drug_id: panadol.id, quantity: 5 }, { drug_id: twin.id, quantity: 1 }] });
    const types = res.body.warnings.map((w) => w.type);
    assert.ok(types.includes('duplicate_therapy'));
    assert.ok(types.includes('unusual_quantity'));
  });

  it('validates input and restricts access', async () => {
    assert.equal((await check({ items: [] })).status, 400);
    assert.equal((await check({ items: [{ drug_id: 999999, quantity: 1 }] })).status, 404);
    assert.equal((await check({ items: [{ drug_id: panadol.id, quantity: 1 }], customer_id: 999999 })).status, 404);
    assert.equal((await check({ items: [{ drug_id: panadol.id, quantity: 1 }] }, staff.cashier)).status, 403);
  });
});

describe('AI decision log (traceability)', () => {
  it('records the human decision on each suggestion', async () => {
    const body = { feature: 'forecast', subject_ref: 'drug:1', suggestion: { suggested_qty: 35 }, decision: 'accepted' };
    const res = await as(staff.pharmacist).post('/api/ai/decisions', body);
    assert.equal(res.status, 201);
    assert.equal(res.body.user_id, staff.pharmacist.id);
    const log = await as(staff.manager).get('/api/ai/decisions');
    assert.equal(log.body.rows[0].decision, 'accepted');
    assert.deepEqual(log.body.rows[0].suggestion, { suggested_qty: 35 });
  });

  it('rejects invalid features/decisions and unauthorised users', async () => {
    const ok = { feature: 'forecast', subject_ref: 'x', suggestion: {}, decision: 'accepted' };
    assert.equal((await as(staff.pharmacist).post('/api/ai/decisions', { ...ok, decision: 'maybe' })).status, 400);
    assert.equal((await as(staff.pharmacist).post('/api/ai/decisions', { ...ok, feature: 'magic' })).status, 400);
    assert.equal((await as(staff.cashier).post('/api/ai/decisions', ok)).status, 403);
    assert.equal((await as(staff.pharmacist).get('/api/ai/decisions')).status, 403);
  });
});
