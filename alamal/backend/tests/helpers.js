// Test environment: a real PostgreSQL database (set TEST_DATABASE_URL) that is rebuilt per test file.
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://pharm:pharm@localhost:5432/alamal_test';
process.env.JWT_SECRET = 'test-secret';

const bcrypt = require('bcryptjs');
const request = require('supertest');
const { pool } = require('../src/db');
const { migrate } = require('../src/migrate');
const { createApp } = require('../src/app');
const { signToken } = require('../src/middleware/auth');

const app = createApp();
const api = request(app);
let counter = 0;
const uid = () => `${Date.now().toString(36)}${++counter}`;

async function resetDb() {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(pool);
}

async function createUser(role, overrides = {}) {
  const username = overrides.username || `${role}${uid()}`;
  const password = overrides.password || 'password123';
  const { rows: [user] } = await pool.query(
    'INSERT INTO users (username, full_name, password_hash, role, active) VALUES ($1, $2, $3, $4, $5) RETURNING *',
    [username, overrides.full_name || `Test ${role}`, bcrypt.hashSync(password, 4), role, overrides.active ?? true]
  );
  return { ...user, password, token: signToken(user) };
}

/** Creates cashier, pharmacist and manager users and returns them keyed by role. */
async function createStaff() {
  return { cashier: await createUser('cashier'), pharmacist: await createUser('pharmacist'), manager: await createUser('manager') };
}

const as = (user) => ({
  get: (url) => api.get(url).set('Authorization', `Bearer ${user.token}`),
  post: (url, body) => api.post(url).set('Authorization', `Bearer ${user.token}`).send(body),
  patch: (url, body) => api.patch(url).set('Authorization', `Bearer ${user.token}`).send(body),
  put: (url, body) => api.put(url).set('Authorization', `Bearer ${user.token}`).send(body),
});

async function createDrug(o = {}) {
  const n = uid();
  const { rows: [drug] } = await pool.query(
    `INSERT INTO drugs (barcode, name, active_ingredient, form, strength, unit_price, reorder_level, max_qty_per_sale, is_controlled, requires_prescription)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
    [o.barcode ?? null, o.name || `Drug ${n}`, o.active_ingredient || `ingredient-${n}`, o.form || 'Tablet', o.strength || '500mg',
     o.unit_price || '10.00', o.reorder_level ?? 5, o.max_qty_per_sale ?? null, o.is_controlled ?? false,
     o.requires_prescription ?? o.is_controlled ?? false]
  );
  return drug;
}

async function createBatch(drugId, { quantity = 10, expiresInDays = 365, batch_number, cost_price = '6.00' } = {}) {
  const { rows: [batch] } = await pool.query(
    `INSERT INTO batches (drug_id, batch_number, expiry_date, quantity, cost_price)
     VALUES ($1, $2, CURRENT_DATE + $3::int, $4, $5) RETURNING *`,
    [drugId, batch_number || `B${uid()}`, expiresInDays, quantity, cost_price]
  );
  return batch;
}

async function createSupplier(name) {
  const { rows: [s] } = await pool.query('INSERT INTO suppliers (name) VALUES ($1) RETURNING *', [name || `Supplier ${uid()}`]);
  return s;
}

async function createCustomer(o = {}) {
  const { rows: [c] } = await pool.query('INSERT INTO customers (name, allergies) VALUES ($1, $2) RETURNING *', [o.name || `Customer ${uid()}`, o.allergies || '']);
  return c;
}

async function createPrescription(pharmacist, o = {}) {
  const { rows: [p] } = await pool.query(
    `INSERT INTO prescriptions (patient_name, doctor_name, issued_date, pharmacist_id) VALUES ($1, $2, CURRENT_DATE, $3) RETURNING *`,
    [o.patient_name || 'Test Patient', o.doctor_name || 'Dr. Test', pharmacist.id]
  );
  return p;
}

const batchQty = async (id) => (await pool.query('SELECT quantity FROM batches WHERE id = $1', [id])).rows[0].quantity;

/** Inserts a back-dated completed sale directly (used to build sales history for analytics tests). */
async function insertHistoricSale({ cashier, drug, batch, quantity, daysAgo }) {
  const total = (Number(drug.unit_price) * quantity).toFixed(2);
  const { rows: [sale] } = await pool.query(
    `INSERT INTO sales (invoice_no, cashier_id, subtotal, discount, total, created_at)
     VALUES ($1, $2, $3, 0, $3, now() - ($4::int * interval '1 day')) RETURNING id`,
    [`H-${uid()}`, cashier.id, total, daysAgo]
  );
  await pool.query('INSERT INTO sale_items (sale_id, drug_id, batch_id, quantity, unit_price, line_total) VALUES ($1, $2, $3, $4, $5, $6)',
    [sale.id, drug.id, batch.id, quantity, drug.unit_price, total]);
  return sale;
}

module.exports = { api, as, pool, resetDb, createUser, createStaff, createDrug, createBatch, createSupplier, createCustomer,
  createPrescription, batchQty, insertHistoricSale };
