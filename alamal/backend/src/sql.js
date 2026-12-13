// Shared SQL fragments (kept in one place so stock/date logic is never re-implemented).

/** Units of drug `d` that can actually be sold today (excludes expired batches). */
const AVAILABLE_STOCK_SQL = `COALESCE((SELECT SUM(b.quantity) FROM batches b WHERE b.drug_id = d.id AND b.expiry_date >= CURRENT_DATE), 0)::int`;

/** Inclusive calendar-day range filter on a timestamptz column; params are $from and $to placeholders. */
const dayRange = (column, fromParam, toParam) =>
  `${column} >= ${fromParam}::date AND ${column} < (${toParam}::date + 1)`;

module.exports = { AVAILABLE_STOCK_SQL, dayRange };
