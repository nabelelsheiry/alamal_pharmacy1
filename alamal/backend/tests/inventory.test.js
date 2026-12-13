const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { as, pool, resetDb, createStaff, createDrug, createBatch, createSupplier, batchQty } = require('./helpers');

let staff;
before(async () => { await resetDb(); staff = await createStaff(); });
after(() => pool.end());

const ids = (rows, key = 'id') => rows.map((r) => r[key]);

describe('alerts', () => {
  it('reports low stock using only sellable (unexpired) units', async () => {
    const low = await createDrug({ reorder_level: 5 });
    await createBatch(low.id, { quantity: 3 });
    await createBatch(low.id, { quantity: 100, expiresInDays: -3 });
    const healthy = await createDrug({ reorder_level: 5 });
    await createBatch(healthy.id, { quantity: 100 });
    const none = await createDrug({ reorder_level: 5 });
    const { body } = await as(staff.cashier).get('/api/inventory/alerts');
    assert.ok(ids(body.low_stock).includes(low.id));
    assert.ok(ids(body.low_stock).includes(none.id), 'drugs with no stock at all are low-stock too');
    assert.ok(!ids(body.low_stock).includes(healthy.id));
    assert.equal(body.low_stock.find((d) => d.id === low.id).stock, 3);
  });

  it('separates near-expiry from expired batches using the configured window', async () => {
    const drug = await createDrug();
    const soon = await createBatch(drug.id, { quantity: 4, expiresInDays: 45 });
    const far = await createBatch(drug.id, { quantity: 4, expiresInDays: 400 });
    const dead = await createBatch(drug.id, { quantity: 4, expiresInDays: -2 });
    const empty = await createBatch(drug.id, { quantity: 0, expiresInDays: 10 });
    let { body } = await as(staff.cashier).get('/api/inventory/alerts');
    assert.ok(ids(body.near_expiry, 'batch_id').includes(soon.id));
    assert.ok(!ids(body.near_expiry, 'batch_id').includes(far.id));
    assert.ok(!ids(body.near_expiry, 'batch_id').includes(empty.id), 'empty batches never alert');
    assert.ok(ids(body.expired, 'batch_id').includes(dead.id));
    await as(staff.manager).put('/api/settings', { near_expiry_days: 30 });
    ({ body } = await as(staff.cashier).get('/api/inventory/alerts'));
    assert.ok(!ids(body.near_expiry, 'batch_id').includes(soon.id), 'window is configurable without code changes');
    assert.equal(body.near_expiry_days, 30);
  });
});

describe('batches and stock adjustments', () => {
  it('adds opening stock as a manager and rejects bad batches', async () => {
    const drug = await createDrug();
    const future = new Date(Date.now() + 200 * 86400000).toISOString().slice(0, 10);
    const body = { drug_id: drug.id, batch_number: 'LOT-1', expiry_date: future, quantity: 20, cost_price: '7.25' };
    assert.equal((await as(staff.pharmacist).post('/api/inventory/batches', body)).status, 403);
    assert.equal((await as(staff.manager).post('/api/inventory/batches', body)).status, 201);
    assert.equal((await as(staff.manager).post('/api/inventory/batches', body)).status, 409, 'duplicate batch number');
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const expired = await as(staff.manager).post('/api/inventory/batches', { ...body, batch_number: 'LOT-2', expiry_date: yesterday });
    assert.equal(expired.status, 400);
    assert.equal(expired.body.error.code, 'EXPIRED_STOCK');
    assert.equal((await as(staff.manager).post('/api/inventory/batches', { ...body, batch_number: 'LOT-3', quantity: 0 })).status, 400);
    assert.equal((await as(staff.manager).post('/api/inventory/batches', { ...body, batch_number: 'LOT-4', drug_id: 999999 })).status, 409);
  });

  it('lists live batches for pharmacists only', async () => {
    const drug = await createDrug();
    const live = await createBatch(drug.id, { quantity: 2 });
    const empty = await createBatch(drug.id, { quantity: 0 });
    assert.equal((await as(staff.cashier).get('/api/inventory/batches')).status, 403);
    const res = await as(staff.pharmacist).get(`/api/inventory/batches?drug_id=${drug.id}`);
    assert.deepEqual(ids(res.body.rows), [live.id]);
    assert.ok(!ids(res.body.rows).includes(empty.id));
  });

  it('adjusts stock, records who/why/before-quantity and blocks negative balances', async () => {
    const drug = await createDrug();
    const batch = await createBatch(drug.id, { quantity: 10 });
    const p = as(staff.pharmacist);
    const res = await p.post('/api/inventory/adjustments', { batch_id: batch.id, delta: -4, reason: 'damage', note: 'dropped box' });
    assert.equal(res.status, 201);
    assert.equal(res.body.adjustment.quantity_before, 10);
    assert.equal(res.body.batch.quantity, 6);
    assert.equal((await p.post('/api/inventory/adjustments', { batch_id: batch.id, delta: 3, reason: 'count_correction' })).status, 201);
    assert.equal(await batchQty(batch.id), 9);
    const tooMuch = await p.post('/api/inventory/adjustments', { batch_id: batch.id, delta: -10, reason: 'damage' });
    assert.equal(tooMuch.status, 409);
    assert.equal(tooMuch.body.error.code, 'NEGATIVE_STOCK');
    assert.equal(await batchQty(batch.id), 9);
  });

  it('validates adjustments and restricts them to clinical staff', async () => {
    const batch = await createBatch((await createDrug()).id);
    const p = as(staff.pharmacist);
    assert.equal((await p.post('/api/inventory/adjustments', { batch_id: batch.id, delta: 0, reason: 'damage' })).status, 400);
    assert.equal((await p.post('/api/inventory/adjustments', { batch_id: batch.id, delta: 1.5, reason: 'damage' })).status, 400);
    assert.equal((await p.post('/api/inventory/adjustments', { batch_id: batch.id, delta: -1, reason: 'because' })).status, 400);
    assert.equal((await p.post('/api/inventory/adjustments', { batch_id: 999999, delta: -1, reason: 'damage' })).status, 404);
    assert.equal((await as(staff.cashier).post('/api/inventory/adjustments', { batch_id: batch.id, delta: -1, reason: 'damage' })).status, 403);
    assert.equal((await p.get('/api/inventory/adjustments')).status, 200);
  });
});

describe('purchase orders', () => {
  let supplier, drugA, drugB;
  const m = () => as(staff.manager);
  const future = (days) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);

  before(async () => {
    supplier = await createSupplier();
    drugA = await createDrug();
    drugB = await createDrug();
  });

  async function sentPo(items = [{ drug_id: drugA.id, quantity: 10, unit_cost: '5.00' }, { drug_id: drugB.id, quantity: 4, unit_cost: '8.00' }]) {
    const po = (await m().post('/api/purchase-orders', { supplier_id: supplier.id, items })).body;
    await m().patch(`/api/purchase-orders/${po.id}/status`, { status: 'sent' });
    return (await m().get(`/api/purchase-orders/${po.id}`)).body;
  }

  it('creates a draft order with numbering and line items', async () => {
    const res = await m().post('/api/purchase-orders', { supplier_id: supplier.id, notes: 'urgent', items: [{ drug_id: drugA.id, quantity: 10, unit_cost: '5.00' }] });
    assert.equal(res.status, 201);
    assert.match(res.body.po_number, /^PO-\d+$/);
    assert.equal(res.body.status, 'draft');
    assert.equal(res.body.items.length, 1);
    assert.equal(res.body.supplier_name, supplier.name);
  });

  it('rejects duplicate drugs, bad numbers, unknown and inactive suppliers', async () => {
    const line = { drug_id: drugA.id, quantity: 1, unit_cost: '1.00' };
    assert.equal((await m().post('/api/purchase-orders', { supplier_id: supplier.id, items: [line, line] })).status, 400);
    assert.equal((await m().post('/api/purchase-orders', { supplier_id: supplier.id, items: [] })).status, 400);
    assert.equal((await m().post('/api/purchase-orders', { supplier_id: supplier.id, items: [{ ...line, quantity: 0 }] })).status, 400);
    assert.equal((await m().post('/api/purchase-orders', { supplier_id: supplier.id, items: [{ ...line, unit_cost: '-2' }] })).status, 400);
    assert.equal((await m().post('/api/purchase-orders', { supplier_id: 999999, items: [line] })).status, 404);
    const off = await createSupplier();
    await pool.query('UPDATE suppliers SET active = false WHERE id = $1', [off.id]);
    assert.equal((await m().post('/api/purchase-orders', { supplier_id: off.id, items: [line] })).status, 409);
  });

  it('follows a strict status lifecycle', async () => {
    const po = (await m().post('/api/purchase-orders', { supplier_id: supplier.id, items: [{ drug_id: drugA.id, quantity: 1, unit_cost: '1.00' }] })).body;
    const receiveBody = { items: [{ po_item_id: po.items[0].id, batch_number: 'X1', expiry_date: future(100), quantity: 1 }] };
    const early = await m().post(`/api/purchase-orders/${po.id}/receive`, receiveBody);
    assert.equal(early.status, 409);
    assert.equal(early.body.error.code, 'PO_NOT_RECEIVABLE');
    assert.equal((await m().patch(`/api/purchase-orders/${po.id}/status`, { status: 'sent' })).body.status, 'sent');
    assert.equal((await m().patch(`/api/purchase-orders/${po.id}/status`, { status: 'sent' })).status, 409);
    assert.equal((await m().patch(`/api/purchase-orders/${po.id}/status`, { status: 'cancelled' })).body.status, 'cancelled');
    assert.equal((await m().post(`/api/purchase-orders/${po.id}/receive`, receiveBody)).status, 409);
    assert.equal((await m().patch(`/api/purchase-orders/${po.id}/status`, { status: 'received' })).status, 400);
    assert.equal((await m().patch('/api/purchase-orders/999999/status', { status: 'sent' })).status, 404);
  });

  it('receives stock in two deliveries and creates batches', async () => {
    const po = await sentPo();
    const [a, b] = po.items;
    const first = await m().post(`/api/purchase-orders/${po.id}/receive`, { items: [{ po_item_id: a.id, batch_number: 'A-001', expiry_date: future(200), quantity: 6 }] });
    assert.equal(first.body.status, 'partially_received');
    const second = await m().post(`/api/purchase-orders/${po.id}/receive`, { items: [
      { po_item_id: a.id, batch_number: 'A-002', expiry_date: future(300), quantity: 4, cost_price: '5.50' },
      { po_item_id: b.id, batch_number: 'B-001', expiry_date: future(300), quantity: 4 },
    ] });
    assert.equal(second.body.status, 'received');
    const { rows } = await pool.query('SELECT batch_number, quantity, cost_price FROM batches WHERE drug_id = ANY($1) ORDER BY batch_number', [[drugA.id, drugB.id]]);
    const by = Object.fromEntries(rows.filter((r) => /^(A|B)-00/.test(r.batch_number)).map((r) => [r.batch_number, r]));
    assert.equal(by['A-001'].quantity, 6);
    assert.equal(by['A-002'].cost_price, '5.50');
    assert.equal(by['B-001'].cost_price, '8.00', 'defaults to the ordered unit cost');
  });

  it('refuses over-receipt and rolls the whole delivery back', async () => {
    const po = await sentPo();
    const [a, b] = po.items;
    const res = await m().post(`/api/purchase-orders/${po.id}/receive`, { items: [
      { po_item_id: a.id, batch_number: 'OK-1', expiry_date: future(100), quantity: 5 },
      { po_item_id: b.id, batch_number: 'BAD-1', expiry_date: future(100), quantity: 99 },
    ] });
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'OVER_RECEIPT');
    assert.equal((await pool.query(`SELECT COUNT(*)::int AS n FROM batches WHERE batch_number = 'OK-1'`)).rows[0].n, 0);
    assert.equal((await m().get(`/api/purchase-orders/${po.id}`)).body.items[0].quantity_received, 0);
  });

  it('refuses expired deliveries, foreign items and conflicting batch data', async () => {
    const po = await sentPo();
    const other = await sentPo();
    const [a] = po.items;
    const post = (body) => m().post(`/api/purchase-orders/${po.id}/receive`, { items: [body] });
    const expired = await post({ po_item_id: a.id, batch_number: 'E-1', expiry_date: future(-1), quantity: 1 });
    assert.equal(expired.status, 400);
    assert.equal(expired.body.error.code, 'EXPIRED_STOCK');
    assert.equal((await post({ po_item_id: other.items[0].id, batch_number: 'F-1', expiry_date: future(50), quantity: 1 })).status, 404);
    assert.equal((await post({ po_item_id: a.id, batch_number: 'M-1', expiry_date: future(50), quantity: 1 })).status, 200);
    const mismatch = await post({ po_item_id: a.id, batch_number: 'M-1', expiry_date: future(60), quantity: 1 });
    assert.equal(mismatch.status, 409);
    assert.equal(mismatch.body.error.code, 'BATCH_EXPIRY_MISMATCH');
    assert.equal((await post({ po_item_id: a.id, batch_number: 'M-1', expiry_date: future(50), quantity: 2 })).status, 200);
    assert.equal((await pool.query(`SELECT quantity FROM batches WHERE batch_number = 'M-1' AND drug_id = $1`, [drugA.id])).rows[0].quantity, 3, 'same batch is topped up');
  });

  it('lists orders by status and keeps purchasing manager-only', async () => {
    await sentPo();
    const sent = await m().get('/api/purchase-orders?status=sent');
    assert.ok(sent.body.rows.length >= 1 && sent.body.rows.every((r) => r.status === 'sent'));
    assert.equal((await m().get('/api/purchase-orders?status=bogus')).status, 400);
    assert.equal((await as(staff.pharmacist).get('/api/purchase-orders')).status, 403);
    assert.equal((await as(staff.pharmacist).post('/api/purchase-orders', {})).status, 403);
    assert.equal((await m().get('/api/purchase-orders/999999')).status, 404);
  });

  it('manages suppliers (manager writes, pharmacist reads, cashier blocked)', async () => {
    const created = await m().post('/api/suppliers', { name: 'United Pharma', email: 'sales@united.example' });
    assert.equal(created.status, 201);
    assert.equal((await m().post('/api/suppliers', { name: 'United Pharma' })).status, 409);
    assert.equal((await m().post('/api/suppliers', { name: 'Bad Email', email: 'nope' })).status, 400);
    assert.equal((await m().patch(`/api/suppliers/${created.body.id}`, { phone: '0225555555' })).body.phone, '0225555555');
    assert.equal((await as(staff.pharmacist).get('/api/suppliers')).status, 200);
    assert.equal((await as(staff.cashier).get('/api/suppliers')).status, 403);
    assert.equal((await as(staff.pharmacist).post('/api/suppliers', { name: 'X' })).status, 403);
  });
});
