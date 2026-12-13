const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { as, pool, resetDb, createStaff, createUser, createDrug, createBatch, createPrescription, batchQty } = require('./helpers');

let staff;
before(async () => { await resetDb(); staff = await createStaff(); });
after(() => pool.end());

const sell = (user, items, extra = {}) => as(user).post('/api/sales', { items, ...extra });
const count = async (table) => (await pool.query(`SELECT COUNT(*)::int AS n FROM ${table}`)).rows[0].n;

async function drugWithBatches() {
  const drug = await createDrug({ unit_price: '10.00' });
  const soon = await createBatch(drug.id, { quantity: 3, expiresInDays: 30 });
  const later = await createBatch(drug.id, { quantity: 5, expiresInDays: 100 });
  const expired = await createBatch(drug.id, { quantity: 50, expiresInDays: -5 });
  return { drug, soon, later, expired };
}

describe('creating a sale', () => {
  it('sells the earliest-expiring batch first and splits across batches (FEFO)', async () => {
    const { drug, soon, later, expired } = await drugWithBatches();
    const res = await sell(staff.cashier, [{ drug_id: drug.id, quantity: 4 }]);
    assert.equal(res.status, 201);
    assert.match(res.body.invoice_no, /^INV-\d+$/);
    assert.equal(res.body.subtotal, '40.00');
    assert.equal(res.body.total, '40.00');
    assert.deepEqual(res.body.items.map((i) => [i.batch_id, i.quantity]), [[soon.id, 3], [later.id, 1]]);
    assert.equal(await batchQty(soon.id), 0);
    assert.equal(await batchQty(later.id), 4);
    assert.equal(await batchQty(expired.id), 50, 'expired stock is never touched');
  });

  it('never sells expired stock', async () => {
    const drug = await createDrug();
    await createBatch(drug.id, { quantity: 50, expiresInDays: -1 });
    const res = await sell(staff.cashier, [{ drug_id: drug.id, quantity: 1 }]);
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'INSUFFICIENT_STOCK');
    assert.equal(res.body.error.details.available, 0);
  });

  it('still sells a batch that expires today', async () => {
    const drug = await createDrug();
    const b = await createBatch(drug.id, { quantity: 2, expiresInDays: 0 });
    assert.equal((await sell(staff.cashier, [{ drug_id: drug.id, quantity: 1 }])).status, 201);
    assert.equal(await batchQty(b.id), 1);
  });

  it('is atomic: a failing line rolls back every other line', async () => {
    const ok = await createDrug();
    const okBatch = await createBatch(ok.id, { quantity: 5 });
    const short = await createDrug();
    await createBatch(short.id, { quantity: 1 });
    const before = { sales: await count('sales'), items: await count('sale_items') };
    const res = await sell(staff.cashier, [{ drug_id: ok.id, quantity: 2 }, { drug_id: short.id, quantity: 99 }]);
    assert.equal(res.status, 409);
    assert.equal(await batchQty(okBatch.id), 5);
    assert.equal(await count('sales'), before.sales);
    assert.equal(await count('sale_items'), before.items);
  });

  it('merges duplicate lines for the same drug', async () => {
    const drug = await createDrug({ unit_price: '2.50' });
    await createBatch(drug.id, { quantity: 10 });
    const res = await sell(staff.cashier, [{ drug_id: drug.id, quantity: 1 }, { drug_id: drug.id, quantity: 2 }]);
    assert.equal(res.status, 201);
    assert.equal(res.body.items.reduce((s, i) => s + i.quantity, 0), 3);
    assert.equal(res.body.total, '7.50');
  });

  it('calculates exact totals without floating point errors', async () => {
    const a = await createDrug({ unit_price: '0.10' });
    const b = await createDrug({ unit_price: '0.20' });
    await createBatch(a.id); await createBatch(b.id);
    const res = await sell(staff.cashier, [{ drug_id: a.id, quantity: 3 }, { drug_id: b.id, quantity: 1 }]);
    assert.equal(res.body.total, '0.50');
  });

  it('validates the request', async () => {
    const drug = await createDrug(); await createBatch(drug.id);
    for (const items of [[], [{ drug_id: drug.id, quantity: 0 }], [{ drug_id: drug.id, quantity: 1.5 }], [{ drug_id: drug.id, quantity: -1 }], [{ drug_id: 'x', quantity: 1 }]]) {
      assert.equal((await sell(staff.cashier, items)).status, 400, JSON.stringify(items));
    }
    assert.equal((await sell(staff.cashier, [{ drug_id: drug.id, quantity: 1 }], { payment_method: 'bitcoin' })).status, 400);
  });

  it('rejects unknown drugs, customers and inactive drugs', async () => {
    const drug = await createDrug(); await createBatch(drug.id);
    assert.equal((await sell(staff.cashier, [{ drug_id: 999999, quantity: 1 }])).status, 404);
    assert.equal((await sell(staff.cashier, [{ drug_id: drug.id, quantity: 1 }], { customer_id: 999999 })).status, 404);
    await pool.query('UPDATE drugs SET active = false WHERE id = $1', [drug.id]);
    const res = await sell(staff.cashier, [{ drug_id: drug.id, quantity: 1 }]);
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'DRUG_INACTIVE');
  });

  it('never oversells when two cashiers buy the last unit at the same time', async () => {
    const drug = await createDrug();
    const batch = await createBatch(drug.id, { quantity: 1 });
    const other = await createUser('cashier');
    const results = await Promise.all([sell(staff.cashier, [{ drug_id: drug.id, quantity: 1 }]), sell(other, [{ drug_id: drug.id, quantity: 1 }])]);
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
    assert.equal(await batchQty(batch.id), 0);
  });
});

describe('discounts', () => {
  it('lets a pharmacist apply a discount but not a cashier', async () => {
    const drug = await createDrug({ unit_price: '10.00' }); await createBatch(drug.id);
    const items = [{ drug_id: drug.id, quantity: 4 }];
    const ok = await sell(staff.pharmacist, items, { discount: '5.00' });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.discount, '5.00');
    assert.equal(ok.body.total, '35.00');
    assert.equal((await sell(staff.cashier, items, { discount: '1.00' })).status, 403);
    assert.equal((await sell(staff.cashier, items, { discount: '0' })).status, 201);
  });

  it('rejects a discount larger than the subtotal', async () => {
    const drug = await createDrug({ unit_price: '10.00' }); await createBatch(drug.id);
    const res = await sell(staff.manager, [{ drug_id: drug.id, quantity: 1 }], { discount: '10.01' });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'DISCOUNT_TOO_LARGE');
    assert.equal((await sell(staff.manager, [{ drug_id: drug.id, quantity: 1 }], { discount: '-1' })).status, 400);
  });
});

describe('prescription and controlled drugs', () => {
  it('requires a pharmacist and a prescription for prescription-only drugs', async () => {
    const drug = await createDrug({ requires_prescription: true }); await createBatch(drug.id);
    const items = [{ drug_id: drug.id, quantity: 1 }];
    const byCashier = await sell(staff.cashier, items);
    assert.equal(byCashier.status, 403);
    assert.equal(byCashier.body.error.code, 'PHARMACIST_REQUIRED');
    const noRx = await sell(staff.pharmacist, items);
    assert.equal(noRx.status, 400);
    assert.equal(noRx.body.error.code, 'PRESCRIPTION_REQUIRED');
    const rx = await createPrescription(staff.pharmacist);
    assert.equal((await sell(staff.pharmacist, items, { prescription_id: rx.id })).status, 201);
    assert.equal((await sell(staff.pharmacist, items, { prescription_id: 999999 })).status, 404);
  });

  it('blocks a cashier from slipping a prescription drug into a mixed basket', async () => {
    const otc = await createDrug(); await createBatch(otc.id);
    const rxDrug = await createDrug({ requires_prescription: true }); await createBatch(rxDrug.id);
    const res = await sell(staff.cashier, [{ drug_id: otc.id, quantity: 1 }, { drug_id: rxDrug.id, quantity: 1 }]);
    assert.equal(res.status, 403);
  });

  it('writes controlled sales to the legal register and refuses to reuse the prescription', async () => {
    const drug = await createDrug({ is_controlled: true }); const batch = await createBatch(drug.id, { quantity: 10 });
    const rx = await createPrescription(staff.pharmacist, { patient_name: 'Ahmed Ali', doctor_name: 'Dr. Salma' });
    const items = [{ drug_id: drug.id, quantity: 2 }];
    const first = await sell(staff.pharmacist, items, { prescription_id: rx.id });
    assert.equal(first.status, 201);
    const { rows } = await pool.query('SELECT * FROM controlled_drug_register WHERE sale_id = $1', [first.body.id]);
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0].entry_type, rows[0].quantity, rows[0].patient_name, rows[0].doctor_name], ['dispense', 2, 'Ahmed Ali', 'Dr. Salma']);
    const again = await sell(staff.pharmacist, items, { prescription_id: rx.id });
    assert.equal(again.status, 409);
    assert.equal(again.body.error.code, 'PRESCRIPTION_ALREADY_USED');
    assert.equal(await batchQty(batch.id), 8);
  });

  it('keeps the register append-only at the database level', async () => {
    await assert.rejects(pool.query('UPDATE controlled_drug_register SET quantity = 99'), /append-only/);
    await assert.rejects(pool.query('DELETE FROM controlled_drug_register'), /append-only/);
  });
});

describe('invoices', () => {
  it('lets a cashier see only their own invoices; managers see all', async () => {
    const drug = await createDrug(); await createBatch(drug.id);
    const mine = await sell(staff.cashier, [{ drug_id: drug.id, quantity: 1 }]);
    const stranger = await createUser('cashier');
    assert.equal((await as(staff.cashier).get(`/api/sales/${mine.body.id}`)).status, 200);
    assert.equal((await as(stranger).get(`/api/sales/${mine.body.id}`)).status, 403);
    assert.equal((await as(staff.manager).get(`/api/sales/${mine.body.id}`)).status, 200);
    assert.equal((await as(staff.cashier).get('/api/sales/999999')).status, 404);
    const list = await as(stranger).get('/api/sales');
    assert.equal(list.status, 200);
    assert.ok(list.body.rows.every((r) => r.cashier_name === stranger.full_name));
  });

  it('validates the list date range', async () => {
    assert.equal((await as(staff.manager).get('/api/sales?from=2025-02-30')).status, 400);
    assert.equal((await as(staff.manager).get('/api/sales?from=2025-05-02&to=2025-05-01')).status, 400);
  });
});

describe('returns', () => {
  async function saleOf(qty, extra = {}, user = staff.pharmacist) {
    const { drug, soon, later } = await drugWithBatches();
    const res = await sell(user, [{ drug_id: drug.id, quantity: qty }], extra);
    return { drug, soon, later, sale: res.body };
  }

  it('refunds, restocks and tracks partial then full returns', async () => {
    const { soon, sale } = await saleOf(4);
    const line = sale.items.find((i) => i.batch_id === soon.id);
    const first = await as(staff.pharmacist).post(`/api/sales/${sale.id}/return`, { items: [{ sale_item_id: line.id, quantity: 2 }], reason: 'Wrong item' });
    assert.equal(first.status, 201);
    assert.equal(first.body.refund_total, '20.00');
    assert.equal(first.body.status, 'partially_returned');
    assert.equal(await batchQty(soon.id), 2);

    const tooMany = await as(staff.pharmacist).post(`/api/sales/${sale.id}/return`, { items: [{ sale_item_id: line.id, quantity: 2 }], reason: 'Again' });
    assert.equal(tooMany.status, 409);
    assert.equal(tooMany.body.error.code, 'RETURN_EXCEEDS_SOLD');
    assert.equal(tooMany.body.error.details.returnable, 1);

    const rest = sale.items.map((i) => ({ sale_item_id: i.id, quantity: i.id === line.id ? 1 : i.quantity }));
    const second = await as(staff.pharmacist).post(`/api/sales/${sale.id}/return`, { items: rest, reason: 'Customer changed mind' });
    assert.equal(second.body.status, 'fully_returned');
    assert.equal((await as(staff.manager).get(`/api/sales/${sale.id}`)).body.refunded_total, '40.00');
  });

  it('refunds proportionally when the invoice had a discount', async () => {
    const { sale } = await saleOf(4, { discount: '5.00' });
    assert.equal(sale.total, '35.00');
    const res = await as(staff.pharmacist).post(`/api/sales/${sale.id}/return`, { items: sale.items.map((i) => ({ sale_item_id: i.id, quantity: i.quantity })), reason: 'Full refund' });
    assert.equal(res.body.refund_total, '35.00');
  });

  it('respects restock=false and never restocks expired batches', async () => {
    const { soon, later, sale } = await saleOf(4);
    const soonLine = sale.items.find((i) => i.batch_id === soon.id);
    const laterLine = sale.items.find((i) => i.batch_id === later.id);
    const noRestock = await as(staff.pharmacist).post(`/api/sales/${sale.id}/return`, { items: [{ sale_item_id: soonLine.id, quantity: 1 }], reason: 'Damaged', restock: false });
    assert.equal(noRestock.body.lines[0].restocked, false);
    assert.equal(await batchQty(soon.id), 0);
    await pool.query('UPDATE batches SET expiry_date = CURRENT_DATE - 1 WHERE id = $1', [later.id]);
    const expired = await as(staff.pharmacist).post(`/api/sales/${sale.id}/return`, { items: [{ sale_item_id: laterLine.id, quantity: 1 }], reason: 'Returned late' });
    assert.equal(expired.body.lines[0].restocked, false);
    assert.equal(await batchQty(later.id), 4);
  });

  it('never restocks controlled drugs and records the return in the register', async () => {
    const drug = await createDrug({ is_controlled: true }); const batch = await createBatch(drug.id, { quantity: 10 });
    const rx = await createPrescription(staff.pharmacist);
    const sale = (await sell(staff.pharmacist, [{ drug_id: drug.id, quantity: 3 }], { prescription_id: rx.id })).body;
    const res = await as(staff.pharmacist).post(`/api/sales/${sale.id}/return`, { items: [{ sale_item_id: sale.items[0].id, quantity: 1 }], reason: 'Patient refused' });
    assert.equal(res.body.lines[0].restocked, false);
    assert.equal(await batchQty(batch.id), 7);
    const { rows } = await pool.query('SELECT entry_type, quantity FROM controlled_drug_register WHERE sale_id = $1 ORDER BY id', [sale.id]);
    assert.deepEqual(rows.map((r) => [r.entry_type, r.quantity]), [['dispense', 3], ['return', -1]]);
  });

  it('enforces permissions and rejects items from other invoices', async () => {
    const { sale } = await saleOf(1);
    const other = await saleOf(1);
    const body = { items: [{ sale_item_id: sale.items[0].id, quantity: 1 }], reason: 'Test return' };
    assert.equal((await as(staff.cashier).post(`/api/sales/${sale.id}/return`, body)).status, 403);
    assert.equal((await as(staff.pharmacist).post(`/api/sales/${other.sale.id}/return`, body)).status, 404);
    assert.equal((await as(staff.pharmacist).post('/api/sales/999999/return', body)).status, 404);
    assert.equal((await as(staff.pharmacist).post(`/api/sales/${sale.id}/return`, { ...body, reason: 'x' })).status, 400);
  });
});
