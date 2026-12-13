const { pool } = require('../db');
const { dayRange } = require('../sql');
const { getSettings } = require('./settings');
const { getExpiringBatches } = require('./stock');

async function salesReport({ from, to }) {
  const { rows } = await pool.query(
    `SELECT COALESCE(a.day, r.day) AS day,
            COALESCE(a.invoices, 0)::int AS invoices,
            COALESCE(a.subtotal, 0) AS subtotal,
            COALESCE(a.discount, 0) AS discount,
            COALESCE(a.total, 0) AS total,
            COALESCE(r.refunds, 0) AS refunds,
            COALESCE(a.total, 0) - COALESCE(r.refunds, 0) AS net
     FROM (SELECT created_at::date AS day, COUNT(*) AS invoices, SUM(subtotal) AS subtotal,
                  SUM(discount) AS discount, SUM(total) AS total
           FROM sales WHERE ${dayRange('created_at', '$1', '$2')} GROUP BY 1) a
     FULL JOIN (SELECT created_at::date AS day, SUM(refund_amount) AS refunds
                FROM returns WHERE ${dayRange('created_at', '$1', '$2')} GROUP BY 1) r ON a.day = r.day
     ORDER BY day`,
    [from, to]
  );
  return rows;
}

async function inventoryReport() {
  const { rows } = await pool.query(
    `SELECT d.id, d.name, d.form, d.strength, d.reorder_level,
            COALESCE(SUM(b.quantity) FILTER (WHERE b.expiry_date >= CURRENT_DATE), 0)::int AS stock,
            COALESCE(SUM(b.quantity) FILTER (WHERE b.expiry_date < CURRENT_DATE), 0)::int AS expired_qty,
            COALESCE(SUM(b.quantity * b.cost_price) FILTER (WHERE b.expiry_date >= CURRENT_DATE), 0) AS cost_value,
            COALESCE(SUM(b.quantity) FILTER (WHERE b.expiry_date >= CURRENT_DATE), 0) * d.unit_price AS retail_value
     FROM drugs d LEFT JOIN batches b ON b.drug_id = d.id AND b.quantity > 0
     WHERE d.active GROUP BY d.id ORDER BY d.name`
  );
  return rows;
}

async function expiryReport(days) {
  const window = days ?? (await getSettings()).near_expiry_days;
  return getExpiringBatches(pool, window);
}

async function topSelling({ from, to }, limit = 20) {
  const { rows } = await pool.query(
    `SELECT d.id, d.name, d.form, d.strength,
            SUM(si.quantity - si.returned_qty)::int AS units,
            SUM(si.unit_price * (si.quantity - si.returned_qty)) AS revenue
     FROM sale_items si
     JOIN sales s ON s.id = si.sale_id
     JOIN drugs d ON d.id = si.drug_id
     WHERE ${dayRange('s.created_at', '$1', '$2')}
     GROUP BY d.id HAVING SUM(si.quantity - si.returned_qty) > 0
     ORDER BY units DESC, d.name LIMIT $3`,
    [from, to, limit]
  );
  return rows;
}

async function controlledRegister({ from, to }) {
  const { rows } = await pool.query(
    `SELECT r.id, r.created_at, r.entry_type, d.name AS drug, d.strength, b.batch_number, r.quantity,
            r.patient_name, r.doctor_name, r.prescription_id, s.invoice_no, u.full_name AS dispensed_by
     FROM controlled_drug_register r
     JOIN drugs d ON d.id = r.drug_id
     JOIN batches b ON b.id = r.batch_id
     JOIN sales s ON s.id = r.sale_id
     JOIN users u ON u.id = r.user_id
     WHERE ${dayRange('r.created_at', '$1', '$2')}
     ORDER BY r.created_at, r.id`,
    [from, to]
  );
  return rows;
}

module.exports = { salesReport, inventoryReport, expiryReport, topSelling, controlledRegister };
