const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { as, pool, resetDb, createStaff, createDrug, createBatch, createCustomer, createPrescription } = require('./helpers');

let staff;
before(async () => { await resetDb(); staff = await createStaff(); });
after(() => pool.end());

const newDrug = (over = {}) => ({ name: `Drug ${Math.random().toString(36).slice(2)}`, active_ingredient: 'Test', form: 'Tablet', strength: '10mg', unit_price: '5.00', ...over });

describe('drug catalogue', () => {
  it('applies defaults and forces a prescription for controlled drugs', async () => {
    const res = await as(staff.manager).post('/api/drugs', newDrug({ is_controlled: true }));
    assert.equal(res.status, 201);
    assert.equal(res.body.requires_prescription, true);
    assert.equal(res.body.reorder_level, 10);
    assert.equal(res.body.active, true);
  });

  it('rejects invalid prices, negative reorder levels and duplicate barcodes', async () => {
    const m = as(staff.manager);
    assert.equal((await m.post('/api/drugs', newDrug({ unit_price: '-1' }))).status, 400);
    assert.equal((await m.post('/api/drugs', newDrug({ unit_price: 'abc' }))).status, 400);
    assert.equal((await m.post('/api/drugs', newDrug({ reorder_level: -1 }))).status, 400);
    assert.equal((await m.post('/api/drugs', newDrug({ max_qty_per_sale: 0 }))).status, 400);
    assert.equal((await m.post('/api/drugs', newDrug({ barcode: '6221234567890' }))).status, 201);
    assert.equal((await m.post('/api/drugs', newDrug({ barcode: '6221234567890' }))).status, 409);
  });

  it('accepts numeric prices and stores two decimals', async () => {
    const res = await as(staff.manager).post('/api/drugs', newDrug({ unit_price: 12.5 }));
    assert.equal(res.body.unit_price, '12.50');
  });

  it('updates a drug and audits price changes only when the price changes', async () => {
    const m = as(staff.manager);
    const drug = (await m.post('/api/drugs', newDrug({ unit_price: '10.00' }))).body;
    await m.patch(`/api/drugs/${drug.id}`, { name: `${drug.name} renamed` });
    const countAudits = async () => (await pool.query(`SELECT COUNT(*)::int AS n FROM audit_log WHERE action = 'drug.price_change' AND entity_id = $1`, [drug.id])).rows[0].n;
    assert.equal(await countAudits(), 0);
    const res = await m.patch(`/api/drugs/${drug.id}`, { unit_price: '15.00' });
    assert.equal(res.body.unit_price, '15.00');
    assert.equal(await countAudits(), 1);
    await m.patch(`/api/drugs/${drug.id}`, { unit_price: '15.00' });
    assert.equal(await countAudits(), 1);
  });

  it('handles missing, invalid and conflicting updates', async () => {
    const m = as(staff.manager);
    assert.equal((await m.patch('/api/drugs/999999', { name: 'x' })).status, 404);
    assert.equal((await m.patch('/api/drugs/abc', { name: 'x' })).status, 400);
    const drug = (await m.post('/api/drugs', newDrug())).body;
    assert.equal((await m.patch(`/api/drugs/${drug.id}`, {})).status, 400);
    const res = await m.patch(`/api/drugs/${drug.id}`, { is_controlled: true });
    assert.equal(res.status, 409, 'controlled drug must also require a prescription');
  });

  it('lists drugs with sellable stock, hides inactive ones by default and paginates', async () => {
    const drug = await createDrug({ name: 'ListMe Alpha' });
    await createBatch(drug.id, { quantity: 4 });
    await createBatch(drug.id, { quantity: 100, expiresInDays: -10 });
    const gone = await createDrug({ name: 'ListMe Gone' });
    await pool.query('UPDATE drugs SET active = false WHERE id = $1', [gone.id]);
    const res = await as(staff.cashier).get('/api/drugs?q=listme');
    assert.deepEqual(res.body.rows.map((d) => d.name), ['ListMe Alpha']);
    assert.equal(res.body.rows[0].stock, 4, 'expired stock is not counted');
    assert.equal((await as(staff.manager).get('/api/drugs?q=listme&active=all')).body.rows.length, 2);
    assert.equal((await as(staff.manager).get('/api/drugs?q=listme&active=all&limit=1')).body.rows.length, 1);
    assert.equal((await as(staff.manager).get('/api/drugs?limit=0')).status, 400);
  });

  it('returns a drug with its live batches', async () => {
    const drug = await createDrug();
    await createBatch(drug.id, { quantity: 5 });
    await createBatch(drug.id, { quantity: 0 });
    const res = await as(staff.cashier).get(`/api/drugs/${drug.id}`);
    assert.equal(res.body.batches.length, 1);
    assert.equal((await as(staff.cashier).get('/api/drugs/999999')).status, 404);
  });
});

describe('smart search and alternatives (AI-04)', () => {
  let panadol;
  before(async () => {
    panadol = await createDrug({ name: 'Panadol Search', active_ingredient: 'Paracetamol', strength: '500mg', barcode: '6220001112223', unit_price: '30.00' });
    await createBatch(panadol.id, { quantity: 10 });
  });
  const search = async (q) => (await as(staff.cashier).get(`/api/drugs/search?q=${encodeURIComponent(q)}`)).body.rows;

  it('finds by barcode, name, active ingredient and tolerates typos', async () => {
    assert.equal((await search('6220001112223'))[0].match_reason, 'barcode');
    assert.equal((await search('panadol'))[0].match_reason, 'name');
    assert.ok((await search('paracet')).some((d) => d.id === panadol.id && d.match_reason === 'active_ingredient'));
    const typo = await search('panadl');
    assert.ok(typo.some((d) => d.id === panadol.id));
    assert.equal(typo.find((d) => d.id === panadol.id).match_reason, 'similar_spelling');
  });

  it('is case-insensitive, hides inactive drugs and never treats % or _ as wildcards', async () => {
    assert.ok((await search('PANADOL')).some((d) => d.id === panadol.id));
    assert.equal((await search('%')).length, 0);
    assert.equal((await search('_')).length, 0);
    const hidden = await createDrug({ name: 'Zzhidden Item' });
    await pool.query('UPDATE drugs SET active = false WHERE id = $1', [hidden.id]);
    assert.equal((await search('zzhidden')).length, 0);
  });

  it('requires a query and respects the limit', async () => {
    assert.equal((await as(staff.cashier).get('/api/drugs/search?q=')).status, 400);
    assert.equal((await as(staff.cashier).get('/api/drugs/search')).status, 400);
    assert.ok((await as(staff.cashier).get('/api/drugs/search?q=drug&limit=2')).body.rows.length <= 2);
  });

  it('suggests in-stock alternatives with the same ingredient and strength, cheapest first', async () => {
    const mk = async (name, price, over = {}) => {
      const d = await createDrug({ name, active_ingredient: 'Ibuprofen', strength: '400mg', unit_price: price, ...over });
      if (over.stock !== 0) await createBatch(d.id, { quantity: 5 });
      return d;
    };
    const source = await mk('Brufen Alt', '40.00');
    const cheap = await mk('Cheap Ibu', '15.00');
    const mid = await mk('Mid Ibu', '25.00');
    await mk('Empty Ibu', '5.00', { stock: 0 });
    await mk('Wrong Strength', '5.00', { strength: '200mg' });
    const res = await as(staff.cashier).get(`/api/drugs/${source.id}/alternatives`);
    assert.deepEqual(res.body.rows.map((d) => d.id), [cheap.id, mid.id]);
  });
});

describe('customers', () => {
  it('lets cashiers register customers but not edit allergy data', async () => {
    const c = as(staff.cashier);
    assert.equal((await c.post('/api/customers', { name: 'Mona', phone: '01001234567' })).status, 201);
    assert.equal((await c.post('/api/customers', { name: 'Hacker', allergies: 'none' })).status, 403);
    const created = await as(staff.pharmacist).post('/api/customers', { name: 'Karim', allergies: 'Penicillin' });
    assert.equal(created.status, 201);
    assert.equal((await c.patch(`/api/customers/${created.body.id}`, { allergies: '' })).status, 403);
    assert.equal((await c.patch(`/api/customers/${created.body.id}`, { notes: 'prefers SMS' })).status, 200);
  });

  it('rejects duplicate phone numbers and unknown customers; supports search', async () => {
    const p = as(staff.pharmacist);
    assert.equal((await p.post('/api/customers', { name: 'Dup', phone: '01001234567' })).status, 409);
    assert.equal((await p.post('/api/customers', { name: '' })).status, 400);
    assert.equal((await p.get('/api/customers/999999')).status, 404);
    assert.equal((await p.get('/api/customers?q=mona')).body.rows.length, 1);
    assert.equal((await p.get('/api/customers?q=01001234')).body.rows.length, 1);
  });

  it('shows recent sales on the customer record', async () => {
    const customer = await createCustomer();
    const drug = await createDrug(); await createBatch(drug.id);
    await as(staff.cashier).post('/api/sales', { items: [{ drug_id: drug.id, quantity: 1 }], customer_id: customer.id });
    const res = await as(staff.cashier).get(`/api/customers/${customer.id}`);
    assert.equal(res.body.recent_sales.length, 1);
  });
});

describe('prescriptions', () => {
  const rx = (over = {}) => ({ patient_name: 'Sara', doctor_name: 'Dr. Hany', issued_date: new Date().toISOString().slice(0, 10), ...over });

  it('is limited to pharmacists and managers', async () => {
    assert.equal((await as(staff.cashier).get('/api/prescriptions')).status, 403);
    assert.equal((await as(staff.cashier).post('/api/prescriptions', rx())).status, 403);
    const res = await as(staff.pharmacist).post('/api/prescriptions', rx());
    assert.equal(res.status, 201);
    assert.equal(res.body.pharmacist_id, staff.pharmacist.id);
  });

  it('rejects future dates, missing fields and bad dates', async () => {
    const p = as(staff.pharmacist);
    assert.equal((await p.post('/api/prescriptions', rx({ issued_date: '2999-01-01' }))).status, 400);
    assert.equal((await p.post('/api/prescriptions', rx({ doctor_name: '' }))).status, 400);
    assert.equal((await p.post('/api/prescriptions', rx({ issued_date: '2024-13-45' }))).status, 400);
  });

  it('searches and fetches prescriptions', async () => {
    const made = await createPrescription(staff.pharmacist, { patient_name: 'Findable Patient' });
    assert.equal((await as(staff.pharmacist).get('/api/prescriptions?q=findable')).body.rows.length, 1);
    assert.equal((await as(staff.pharmacist).get(`/api/prescriptions/${made.id}`)).status, 200);
    assert.equal((await as(staff.pharmacist).get('/api/prescriptions/999999')).status, 404);
  });
});

describe('settings', () => {
  it('is readable by everyone and writable by managers only', async () => {
    const read = await as(staff.cashier).get('/api/settings');
    assert.equal(read.body.near_expiry_days, 90);
    assert.equal(typeof read.body.forecast_weeks, 'number');
    assert.equal((await as(staff.pharmacist).put('/api/settings', { near_expiry_days: 30 })).status, 403);
    const res = await as(staff.manager).put('/api/settings', { near_expiry_days: 30, pharmacy_name: 'Al-Amal' });
    assert.equal(res.body.near_expiry_days, 30);
    assert.equal(res.body.pharmacy_name, 'Al-Amal');
  });

  it('validates ranges and ignores unknown keys', async () => {
    const m = as(staff.manager);
    for (const bad of [{ near_expiry_days: 0 }, { near_expiry_days: 1000 }, { forecast_weeks: 2 }, { near_expiry_days: '30' }]) {
      assert.equal((await m.put('/api/settings', bad)).status, 400, JSON.stringify(bad));
    }
    const res = await m.put('/api/settings', { evil_key: 'x' });
    assert.equal(res.status, 200);
    assert.equal(res.body.evil_key, undefined);
  });
});
