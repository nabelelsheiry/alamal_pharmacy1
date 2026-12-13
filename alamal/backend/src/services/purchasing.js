const { pool, withTransaction } = require('../db');
const { audit } = require('./audit');
const { badRequest, conflict, notFound } = require('../errors');

async function getPurchaseOrder(db, id) {
  const { rows: [po] } = await db.query(
    `SELECT po.*, s.name AS supplier_name, s.phone AS supplier_phone, u.full_name AS created_by_name
     FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id JOIN users u ON u.id = po.created_by
     WHERE po.id = $1`,
    [id]
  );
  if (!po) throw notFound('Purchase order');
  const { rows: items } = await db.query(
    `SELECT i.*, d.name, d.form, d.strength FROM purchase_order_items i JOIN drugs d ON d.id = i.drug_id
     WHERE i.po_id = $1 ORDER BY i.id`,
    [id]
  );
  return { ...po, items };
}

async function listPurchaseOrders(status) {
  const { rows } = await pool.query(
    `SELECT po.id, po.po_number, po.status, po.created_at, s.name AS supplier_name,
            (SELECT COUNT(*) FROM purchase_order_items i WHERE i.po_id = po.id) AS line_count
     FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id
     WHERE ($1::po_status IS NULL OR po.status = $1) ORDER BY po.created_at DESC`,
    [status ?? null]
  );
  return rows;
}

async function createPurchaseOrder(user, { supplier_id, notes, items }) {
  return withTransaction(async (db) => {
    const { rows: [supplier] } = await db.query('SELECT id, active FROM suppliers WHERE id = $1', [supplier_id]);
    if (!supplier) throw notFound('Supplier');
    if (!supplier.active) throw conflict('SUPPLIER_INACTIVE', 'Supplier is inactive');
    const { rows: [{ n }] } = await db.query(`SELECT 'PO-' || nextval('po_seq') AS n`);
    const { rows: [po] } = await db.query(
      'INSERT INTO purchase_orders (po_number, supplier_id, notes, created_by) VALUES ($1, $2, $3, $4) RETURNING id',
      [n, supplier_id, notes, user.id]
    );
    for (const item of items) {
      await db.query(
        'INSERT INTO purchase_order_items (po_id, drug_id, quantity_ordered, unit_cost) VALUES ($1, $2, $3, $4)',
        [po.id, item.drug_id, item.quantity, item.unit_cost]
      );
    }
    await audit(db, user.id, 'po.create', 'purchase_order', po.id, { lines: items.length });
    return getPurchaseOrder(db, po.id);
  });
}

const TRANSITIONS = { draft: ['sent', 'cancelled'], sent: ['cancelled'] };

async function setPurchaseOrderStatus(user, id, status) {
  return withTransaction(async (db) => {
    const { rows: [po] } = await db.query('SELECT status FROM purchase_orders WHERE id = $1 FOR UPDATE', [id]);
    if (!po) throw notFound('Purchase order');
    if (!(TRANSITIONS[po.status] || []).includes(status)) {
      throw conflict('INVALID_TRANSITION', `Cannot change a ${po.status} purchase order to ${status}`);
    }
    await db.query(
      `UPDATE purchase_orders SET status = $1::po_status,
         sent_at = CASE WHEN $1::po_status = 'sent' THEN now() ELSE sent_at END WHERE id = $2`,
      [status, id]
    );
    await audit(db, user.id, `po.${status}`, 'purchase_order', id);
    return getPurchaseOrder(db, id);
  });
}

/** Receives stock against a PO: creates (or tops up) batches and tracks partial deliveries. */
async function receivePurchaseOrder(user, id, { items }) {
  return withTransaction(async (db) => {
    const { rows: [po] } = await db.query('SELECT * FROM purchase_orders WHERE id = $1 FOR UPDATE', [id]);
    if (!po) throw notFound('Purchase order');
    if (!['sent', 'partially_received'].includes(po.status)) {
      throw conflict('PO_NOT_RECEIVABLE', `A ${po.status} purchase order cannot receive stock`);
    }

    for (const line of items) {
      const { rows: [item] } = await db.query(
        'SELECT * FROM purchase_order_items WHERE id = $1 AND po_id = $2 FOR UPDATE',
        [line.po_item_id, id]
      );
      if (!item) throw notFound(`Purchase order item ${line.po_item_id}`);
      const remaining = item.quantity_ordered - item.quantity_received;
      if (line.quantity > remaining) {
        throw conflict('OVER_RECEIPT', 'Received quantity exceeds the quantity still on order', { po_item_id: item.id, remaining });
      }
      const { rows: [{ expired }] } = await db.query('SELECT $1::date <= CURRENT_DATE AS expired', [line.expiry_date]);
      if (expired) throw badRequest('EXPIRED_STOCK', 'Cannot receive stock that is already expired');

      const cost = line.cost_price ?? item.unit_cost;
      const { rows: [existing] } = await db.query(
        'SELECT id, expiry_date FROM batches WHERE drug_id = $1 AND batch_number = $2 FOR UPDATE',
        [item.drug_id, line.batch_number]
      );
      if (existing && existing.expiry_date !== line.expiry_date) {
        throw conflict('BATCH_EXPIRY_MISMATCH', 'This batch number already exists with a different expiry date');
      }
      if (existing) {
        await db.query('UPDATE batches SET quantity = quantity + $1, cost_price = $2 WHERE id = $3', [line.quantity, cost, existing.id]);
      } else {
        await db.query(
          `INSERT INTO batches (drug_id, batch_number, expiry_date, quantity, cost_price, supplier_id)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [item.drug_id, line.batch_number, line.expiry_date, line.quantity, cost, po.supplier_id]
        );
      }
      await db.query('UPDATE purchase_order_items SET quantity_received = quantity_received + $1 WHERE id = $2', [line.quantity, item.id]);
    }

    const { rows: [{ open_lines }] } = await db.query(
      'SELECT COUNT(*)::int AS open_lines FROM purchase_order_items WHERE po_id = $1 AND quantity_received < quantity_ordered',
      [id]
    );
    await db.query('UPDATE purchase_orders SET status = $1 WHERE id = $2', [open_lines === 0 ? 'received' : 'partially_received', id]);
    await audit(db, user.id, 'po.receive', 'purchase_order', id, { lines: items.length });
    return getPurchaseOrder(db, id);
  });
}

module.exports = { getPurchaseOrder, listPurchaseOrders, createPurchaseOrder, setPurchaseOrderStatus, receivePurchaseOrder };
