const { pool, withTransaction } = require('../db');
const { roles } = require('../middleware/auth');
const { toCents, fromCents } = require('../money');
const { dayRange } = require('../sql');
const { audit } = require('./audit');
const { badRequest, conflict, forbidden, notFound } = require('../errors');

/** Merges duplicate lines for the same key and sorts by key (stable lock order prevents deadlocks). */
function mergeLines(lines, key) {
  const totals = new Map();
  for (const line of lines) totals.set(line[key], (totals.get(line[key]) || 0) + line.quantity);
  return [...totals].map(([k, quantity]) => ({ [key]: k, quantity })).sort((a, b) => a[key] - b[key]);
}

/**
 * First-Expired-First-Out: takes stock from the earliest-expiring batches first.
 * `batches` must already be sorted by expiry. Returns null when stock is insufficient.
 */
function allocateFefo(batches, quantity) {
  let remaining = quantity;
  const allocations = [];
  for (const batch of batches) {
    if (remaining === 0) break;
    const take = Math.min(batch.quantity, remaining);
    if (take > 0) {
      allocations.push({ batch_id: batch.id, quantity: take });
      remaining -= take;
    }
  }
  return remaining === 0 ? allocations : null;
}

async function assertExists(db, table, id, label) {
  const allowed = { customers: 1, prescriptions: 1 };
  if (!allowed[table]) throw new Error(`assertExists: table not allowed: ${table}`);
  const { rows } = await db.query(`SELECT * FROM ${table} WHERE id = $1`, [id]);
  if (!rows[0]) throw notFound(label);
  return rows[0];
}

/** Appends to the legal controlled-drug register (positive = dispensed, negative = returned). */
function recordControlledEntry(db, { entry_type, drug_id, batch_id, sale_id, prescription, quantity, user_id }) {
  return db.query(
    `INSERT INTO controlled_drug_register
       (entry_type, drug_id, batch_id, sale_id, prescription_id, quantity, patient_name, doctor_name, user_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [entry_type, drug_id, batch_id, sale_id, prescription.id, quantity, prescription.patient_name, prescription.doctor_name, user_id]
  );
}

async function getInvoice(db, saleId) {
  const { rows: [sale] } = await db.query(
    `SELECT s.*, u.full_name AS cashier_name, c.name AS customer_name, c.phone AS customer_phone,
            p.patient_name, p.doctor_name,
            COALESCE((SELECT SUM(refund_amount) FROM returns r WHERE r.sale_id = s.id), 0) AS refunded_total
     FROM sales s
     JOIN users u ON u.id = s.cashier_id
     LEFT JOIN customers c ON c.id = s.customer_id
     LEFT JOIN prescriptions p ON p.id = s.prescription_id
     WHERE s.id = $1`,
    [saleId]
  );
  if (!sale) throw notFound('Sale');
  const { rows: items } = await db.query(
    `SELECT si.*, d.name, d.form, d.strength, d.is_controlled, b.batch_number, b.expiry_date
     FROM sale_items si
     JOIN drugs d ON d.id = si.drug_id
     JOIN batches b ON b.id = si.batch_id
     WHERE si.sale_id = $1 ORDER BY si.id`,
    [saleId]
  );
  return { ...sale, items };
}

async function createSale(user, input) {
  return withTransaction(async (db) => {
    const items = mergeLines(input.items, 'drug_id');
    const { rows: drugs } = await db.query('SELECT * FROM drugs WHERE id = ANY($1::int[])', [items.map((i) => i.drug_id)]);
    const drugById = new Map(drugs.map((d) => [d.id, d]));
    for (const item of items) {
      const drug = drugById.get(item.drug_id);
      if (!drug) throw notFound(`Drug ${item.drug_id}`);
      if (!drug.active) throw conflict('DRUG_INACTIVE', `${drug.name} is no longer sold`);
    }

    const restricted = drugs.filter((d) => d.requires_prescription || d.is_controlled);
    if (restricted.length) {
      if (!roles.clinical.includes(user.role)) {
        throw forbidden('PHARMACIST_REQUIRED', 'Prescription and controlled drugs must be dispensed by a pharmacist');
      }
      if (!input.prescription_id) throw badRequest('PRESCRIPTION_REQUIRED', 'A prescription is required for these drugs');
    }
    const prescription = input.prescription_id ? await assertExists(db, 'prescriptions', input.prescription_id, 'Prescription') : null;
    if (input.customer_id) await assertExists(db, 'customers', input.customer_id, 'Customer');

    const controlledIds = drugs.filter((d) => d.is_controlled).map((d) => d.id);
    if (controlledIds.length) {
      const { rows } = await db.query(
        `SELECT drug_id FROM controlled_drug_register
         WHERE prescription_id = $1 AND drug_id = ANY($2::int[])
         GROUP BY drug_id HAVING SUM(quantity) > 0`,
        [prescription.id, controlledIds]
      );
      if (rows.length) throw conflict('PRESCRIPTION_ALREADY_USED', 'This prescription was already dispensed for a controlled drug');
    }

    const lines = [];
    for (const item of items) {
      const drug = drugById.get(item.drug_id);
      const { rows: batches } = await db.query(
        `SELECT id, batch_number, expiry_date, quantity FROM batches
         WHERE drug_id = $1 AND quantity > 0 AND expiry_date >= CURRENT_DATE
         ORDER BY expiry_date, id FOR UPDATE`,
        [drug.id]
      );
      const allocations = allocateFefo(batches, item.quantity);
      if (!allocations) {
        const available = batches.reduce((sum, b) => sum + b.quantity, 0);
        throw conflict('INSUFFICIENT_STOCK', `Not enough unexpired stock for ${drug.name}`, { drug_id: drug.id, requested: item.quantity, available });
      }
      for (const a of allocations) lines.push({ drug, ...a });
    }

    const subtotalCents = lines.reduce((sum, l) => sum + l.quantity * toCents(l.drug.unit_price), 0);
    const discountCents = input.discount ? toCents(input.discount) : 0;
    if (discountCents > subtotalCents) throw badRequest('DISCOUNT_TOO_LARGE', 'Discount cannot exceed the subtotal');

    const { rows: [{ n }] } = await db.query(`SELECT 'INV-' || nextval('invoice_seq') AS n`);
    const { rows: [sale] } = await db.query(
      `INSERT INTO sales (invoice_no, customer_id, prescription_id, cashier_id, payment_method, subtotal, discount, total)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [n, input.customer_id ?? null, prescription?.id ?? null, user.id, input.payment_method,
       fromCents(subtotalCents), fromCents(discountCents), fromCents(subtotalCents - discountCents)]
    );

    for (const line of lines) {
      const unitCents = toCents(line.drug.unit_price);
      await db.query('UPDATE batches SET quantity = quantity - $1 WHERE id = $2', [line.quantity, line.batch_id]);
      await db.query(
        `INSERT INTO sale_items (sale_id, drug_id, batch_id, quantity, unit_price, line_total)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [sale.id, line.drug.id, line.batch_id, line.quantity, line.drug.unit_price, fromCents(unitCents * line.quantity)]
      );
      if (line.drug.is_controlled) {
        await recordControlledEntry(db, {
          entry_type: 'dispense', drug_id: line.drug.id, batch_id: line.batch_id, sale_id: sale.id,
          prescription, quantity: line.quantity, user_id: user.id,
        });
      }
    }
    return getInvoice(db, sale.id);
  });
}

async function listSales(user, { from, to, page, limit }) {
  const { rows } = await pool.query(
    `SELECT s.id, s.invoice_no, s.total, s.status, s.payment_method, s.created_at, u.full_name AS cashier_name,
            c.name AS customer_name
     FROM sales s JOIN users u ON u.id = s.cashier_id LEFT JOIN customers c ON c.id = s.customer_id
     WHERE ${dayRange('s.created_at', '$1', '$2')} AND ($3::int IS NULL OR s.cashier_id = $3)
     ORDER BY s.created_at DESC LIMIT $4 OFFSET $5`,
    [from, to, user.role === 'cashier' ? user.id : null, limit, (page - 1) * limit]
  );
  return rows;
}

async function processReturn(user, saleId, { items, reason, restock }) {
  return withTransaction(async (db) => {
    const { rows: [sale] } = await db.query('SELECT * FROM sales WHERE id = $1 FOR UPDATE', [saleId]);
    if (!sale) throw notFound('Sale');
    const subtotalCents = toCents(sale.subtotal);
    const totalCents = toCents(sale.total);
    const results = [];

    for (const line of mergeLines(items.map((i) => ({ sale_item_id: i.sale_item_id, quantity: i.quantity })), 'sale_item_id')) {
      const { rows: [si] } = await db.query(
        `SELECT si.*, d.is_controlled, (b.expiry_date < CURRENT_DATE) AS batch_expired
         FROM sale_items si JOIN drugs d ON d.id = si.drug_id JOIN batches b ON b.id = si.batch_id
         WHERE si.id = $1 AND si.sale_id = $2 FOR UPDATE OF si`,
        [line.sale_item_id, saleId]
      );
      if (!si) throw notFound(`Sale item ${line.sale_item_id} on this invoice`);
      const returnable = si.quantity - si.returned_qty;
      if (line.quantity > returnable) {
        throw conflict('RETURN_EXCEEDS_SOLD', 'Cannot return more than was sold', { sale_item_id: si.id, returnable });
      }

      // Refund is proportional to what was really paid (after any invoice discount).
      const grossCents = line.quantity * toCents(si.unit_price);
      const refundCents = subtotalCents === 0 ? 0 : Math.round((grossCents * totalCents) / subtotalCents);
      // Controlled drugs and expired batches are never put back on the shelf.
      const restocked = restock && !si.is_controlled && !si.batch_expired;

      await db.query('UPDATE sale_items SET returned_qty = returned_qty + $1 WHERE id = $2', [line.quantity, si.id]);
      if (restocked) await db.query('UPDATE batches SET quantity = quantity + $1 WHERE id = $2', [line.quantity, si.batch_id]);
      await db.query(
        `INSERT INTO returns (sale_id, sale_item_id, quantity, refund_amount, restocked, reason, user_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [saleId, si.id, line.quantity, fromCents(refundCents), restocked, reason, user.id]
      );
      if (si.is_controlled) {
        const prescription = await assertExists(db, 'prescriptions', sale.prescription_id, 'Prescription');
        await recordControlledEntry(db, {
          entry_type: 'return', drug_id: si.drug_id, batch_id: si.batch_id, sale_id: saleId,
          prescription, quantity: -line.quantity, user_id: user.id,
        });
      }
      results.push({ sale_item_id: si.id, quantity: line.quantity, refund: fromCents(refundCents), restocked });
    }

    const { rows: [sums] } = await db.query(
      'SELECT SUM(quantity)::int AS sold, SUM(returned_qty)::int AS returned FROM sale_items WHERE sale_id = $1',
      [saleId]
    );
    const status = sums.returned === sums.sold ? 'fully_returned' : 'partially_returned';
    await db.query('UPDATE sales SET status = $1 WHERE id = $2', [status, saleId]);
    await audit(db, user.id, 'sale.return', 'sale', saleId, { reason, lines: results.length });

    const refundTotal = results.reduce((sum, r) => sum + toCents(r.refund), 0);
    return { sale_id: saleId, status, refund_total: fromCents(refundTotal), lines: results };
  });
}

module.exports = { mergeLines, allocateFefo, createSale, getInvoice, listSales, processReturn };
