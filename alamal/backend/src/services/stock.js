const { pool, withTransaction } = require('../db');
const { AVAILABLE_STOCK_SQL } = require('../sql');
const { getSettings } = require('./settings');
const { audit } = require('./audit');
const { badRequest, conflict, notFound } = require('../errors');

async function getLowStock(db = pool) {
  const { rows } = await db.query(
    `SELECT * FROM (
       SELECT d.id, d.name, d.form, d.strength, d.reorder_level, ${AVAILABLE_STOCK_SQL} AS stock
       FROM drugs d WHERE d.active
     ) x WHERE stock <= reorder_level ORDER BY stock - reorder_level, name`
  );
  return rows;
}

/** Batches with stock that are expired or expire within `days` days (days_left < 0 means already expired). */
async function getExpiringBatches(db = pool, days) {
  const { rows } = await db.query(
    `SELECT b.id AS batch_id, b.drug_id, d.name, d.form, d.strength, b.batch_number, b.expiry_date,
            b.quantity, (b.expiry_date - CURRENT_DATE)::int AS days_left
     FROM batches b JOIN drugs d ON d.id = b.drug_id
     WHERE b.quantity > 0 AND b.expiry_date <= CURRENT_DATE + $1::int
     ORDER BY b.expiry_date, d.name`,
    [days]
  );
  return rows;
}

async function getAlerts(db = pool) {
  const settings = await getSettings(db);
  const [lowStock, expiring] = [await getLowStock(db), await getExpiringBatches(db, settings.near_expiry_days)];
  return {
    near_expiry_days: settings.near_expiry_days,
    low_stock: lowStock,
    near_expiry: expiring.filter((b) => b.days_left >= 0),
    expired: expiring.filter((b) => b.days_left < 0),
  };
}

async function createBatch(user, input) {
  return withTransaction(async (db) => {
    const { rows: [expired] } = await db.query('SELECT $1::date <= CURRENT_DATE AS expired', [input.expiry_date]);
    if (expired.expired) throw badRequest('EXPIRED_STOCK', 'Cannot add a batch that is already expired');
    const { rows: [batch] } = await db.query(
      `INSERT INTO batches (drug_id, batch_number, expiry_date, quantity, cost_price, supplier_id)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [input.drug_id, input.batch_number, input.expiry_date, input.quantity, input.cost_price, input.supplier_id ?? null]
    );
    await audit(db, user.id, 'batch.create', 'batch', batch.id, { quantity: input.quantity });
    return batch;
  });
}

/** Manual stock correction (damage, write-off, count fix...). Never allows a negative balance. */
async function adjustBatch(user, { batch_id, delta, reason, note }) {
  return withTransaction(async (db) => {
    const { rows: [batch] } = await db.query('SELECT * FROM batches WHERE id = $1 FOR UPDATE', [batch_id]);
    if (!batch) throw notFound('Batch');
    if (batch.quantity + delta < 0) {
      throw conflict('NEGATIVE_STOCK', 'Adjustment would make the batch quantity negative', { available: batch.quantity });
    }
    const { rows: [updated] } = await db.query('UPDATE batches SET quantity = quantity + $1 WHERE id = $2 RETURNING *', [delta, batch_id]);
    const { rows: [adjustment] } = await db.query(
      `INSERT INTO stock_adjustments (batch_id, delta, quantity_before, reason, note, user_id)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [batch_id, delta, batch.quantity, reason, note, user.id]
    );
    await audit(db, user.id, 'stock.adjust', 'batch', batch_id, { delta, reason });
    return { adjustment, batch: updated };
  });
}

module.exports = { getLowStock, getExpiringBatches, getAlerts, createBatch, adjustBatch };
