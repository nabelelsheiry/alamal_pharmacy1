// "AI-enabled" features (AI-01, 02, 04, 05). They are transparent statistical models, not black boxes:
// every suggestion carries `factors` + a plain-language `reason`, and the human always decides.
const { pool } = require('../db');
const { AVAILABLE_STOCK_SQL } = require('../sql');
const { getSettings } = require('./settings');
const { badRequest } = require('../errors');

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const stddev = (xs) => {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((acc, x) => acc + (x - m) ** 2, 0) / (xs.length - 1));
};
const round1 = (n) => Math.round(n * 10) / 10;

/** True when `value` is more than `z` standard deviations above the historical samples. */
function isOutlier(value, samples, { z = 3, minSamples = 5 } = {}) {
  if (samples.length < minSamples) return false;
  const sd = stddev(samples);
  if (sd === 0) return value > mean(samples);
  return (value - mean(samples)) / sd > z;
}

// ---------- AI-01 demand forecasting ----------

/** `weekly` is units sold per week, oldest first. Recent weeks weigh more (linear weights). */
function forecastFromWeekly(weekly) {
  const n = weekly.length;
  const weights = weekly.map((_, i) => i + 1);
  const expected = weekly.reduce((acc, u, i) => acc + u * weights[i], 0) / weights.reduce((a, b) => a + b, 0);
  const half = Math.floor(n / 2);
  let trendPct = 0;
  if (half > 0) {
    const prior = mean(weekly.slice(0, half));
    const recent = mean(weekly.slice(n - half));
    trendPct = prior > 0 ? Math.round(((recent - prior) / prior) * 100) : recent > 0 ? null : 0;
  }
  return { expected_weekly: round1(expected), trend_pct: trendPct };
}

function suggestOrderQuantity({ expectedWeekly, targetWeeks, reorderLevel, stock, onOrder }) {
  const target = Math.max(Math.ceil(expectedWeekly * targetWeeks), reorderLevel);
  return {
    suggested_qty: Math.max(0, target - stock - onOrder),
    weeks_of_cover: expectedWeekly > 0 ? round1(stock / expectedWeekly) : null,
  };
}

async function demandForecast() {
  const settings = await getSettings();
  const weeks = settings.forecast_weeks;
  const [sales, drugs, onOrder] = await Promise.all([
    pool.query(
      `SELECT si.drug_id, ((CURRENT_DATE - s.created_at::date) / 7)::int AS weeks_ago,
              SUM(si.quantity - si.returned_qty)::int AS units
       FROM sale_items si JOIN sales s ON s.id = si.sale_id
       WHERE s.created_at::date > CURRENT_DATE - ($1::int * 7) GROUP BY 1, 2`,
      [weeks]
    ),
    pool.query(`SELECT d.id, d.name, d.form, d.strength, d.reorder_level, ${AVAILABLE_STOCK_SQL} AS stock FROM drugs d WHERE d.active`),
    pool.query(
      `SELECT i.drug_id, SUM(i.quantity_ordered - i.quantity_received)::int AS qty
       FROM purchase_order_items i JOIN purchase_orders po ON po.id = i.po_id
       WHERE po.status IN ('sent', 'partially_received') GROUP BY i.drug_id`
    ),
  ]);

  const series = new Map();
  for (const r of sales.rows) {
    if (!series.has(r.drug_id)) series.set(r.drug_id, new Array(weeks).fill(0));
    series.get(r.drug_id)[weeks - 1 - r.weeks_ago] = r.units;
  }
  const onOrderBy = new Map(onOrder.rows.map((r) => [r.drug_id, r.qty]));

  const suggestions = [];
  for (const drug of drugs.rows) {
    const { expected_weekly, trend_pct } = forecastFromWeekly(series.get(drug.id) || new Array(weeks).fill(0));
    const on_order = onOrderBy.get(drug.id) || 0;
    const { suggested_qty, weeks_of_cover } = suggestOrderQuantity({
      expectedWeekly: expected_weekly, targetWeeks: settings.target_cover_weeks,
      reorderLevel: drug.reorder_level, stock: drug.stock, onOrder: on_order,
    });
    if (suggested_qty === 0) continue;
    const trend = trend_pct === null ? ', newly selling' : trend_pct !== 0 ? `, ${trend_pct > 0 ? 'up' : 'down'} ${Math.abs(trend_pct)}% recently` : '';
    suggestions.push({
      drug_id: drug.id, name: drug.name, form: drug.form, strength: drug.strength,
      stock: drug.stock, on_order, reorder_level: drug.reorder_level,
      expected_weekly, trend_pct, weeks_of_cover, suggested_qty,
      reason: `Average demand ${expected_weekly}/week${trend}; stock ${drug.stock}${on_order ? ` + ${on_order} on order` : ''} ` +
        `covers ${weeks_of_cover ?? 'n/a'} weeks; target is ${settings.target_cover_weeks} weeks.`,
    });
  }
  return suggestions.sort((a, b) => (a.weeks_of_cover ?? Infinity) - (b.weeks_of_cover ?? Infinity));
}

// ---------- AI-02 expiry-risk prediction ----------

function assessBatchRisk({ qty, aheadQty, dailyRate, daysToExpiry }) {
  const projectedSold = dailyRate * daysToExpiry;
  const unitsAtRisk = Math.min(qty, Math.ceil(Math.max(0, aheadQty + qty - projectedSold)));
  if (unitsAtRisk === 0) return null;
  let action = 'sell_first';
  if (daysToExpiry > 30 && (dailyRate === 0 || unitsAtRisk / qty > 0.5)) action = 'return_to_supplier';
  else if (daysToExpiry <= 30) action = 'discount';
  return { units_at_risk: unitsAtRisk, projected_sold: round1(projectedSold), action };
}

async function expiryRisk(horizonDays = 180) {
  const { forecast_weeks: weeks } = await getSettings();
  const [rates, batches] = await Promise.all([
    pool.query(
      `SELECT si.drug_id, SUM(si.quantity - si.returned_qty)::float / ($1::int * 7) AS per_day
       FROM sale_items si JOIN sales s ON s.id = si.sale_id
       WHERE s.created_at::date > CURRENT_DATE - ($1::int * 7) GROUP BY 1`,
      [weeks]
    ),
    pool.query(
      `SELECT * FROM (
         SELECT b.id AS batch_id, b.drug_id, d.name, d.strength, b.batch_number, b.expiry_date, b.quantity,
                (b.expiry_date - CURRENT_DATE)::int AS days_left,
                COALESCE(SUM(b.quantity) OVER (PARTITION BY b.drug_id ORDER BY b.expiry_date, b.id
                         ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0)::int AS ahead_qty
         FROM batches b JOIN drugs d ON d.id = b.drug_id
         WHERE b.quantity > 0 AND b.expiry_date >= CURRENT_DATE
       ) x WHERE days_left <= $1::int ORDER BY days_left`,
      [horizonDays]
    ),
  ]);
  const rateBy = new Map(rates.rows.map((r) => [r.drug_id, r.per_day]));

  const out = [];
  for (const b of batches.rows) {
    const dailyRate = rateBy.get(b.drug_id) || 0;
    const risk = assessBatchRisk({ qty: b.quantity, aheadQty: b.ahead_qty, dailyRate, daysToExpiry: b.days_left });
    if (!risk) continue;
    out.push({
      ...b, ...risk, daily_rate: round1(dailyRate),
      reason: `${b.days_left} days left; expected to sell ~${risk.projected_sold} units (incl. ${b.ahead_qty} ahead in FEFO order) ` +
        `but ${b.quantity + b.ahead_qty} are in stock, so ~${risk.units_at_risk} of this batch may expire unsold.`,
    });
  }
  return out;
}

// ---------- AI-04 smart search & alternatives ----------

const escapeLike = (s) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

async function smartSearch(rawQuery, limit = 15) {
  const q = rawQuery.trim().toLowerCase();
  if (!q) throw badRequest('VALIDATION_ERROR', 'Search text is required');
  const { rows } = await pool.query(
    `SELECT * FROM (
       SELECT d.id, d.barcode, d.name, d.form, d.strength, d.active_ingredient, d.unit_price,
              d.is_controlled, d.requires_prescription, d.max_qty_per_sale, ${AVAILABLE_STOCK_SQL} AS stock,
              (d.barcode = $1) AS barcode_hit,
              (lower(d.name) LIKE $2) AS name_hit,
              (lower(d.active_ingredient) LIKE $2) AS ingredient_hit,
              GREATEST(word_similarity($1, lower(d.name)), word_similarity($1, lower(d.active_ingredient))) AS score
       FROM drugs d WHERE d.active
     ) x
     WHERE barcode_hit OR name_hit OR ingredient_hit OR score >= 0.4
     ORDER BY barcode_hit DESC, name_hit DESC, ingredient_hit DESC, score DESC, name
     LIMIT $3`,
    [q, `%${escapeLike(q)}%`, limit]
  );
  return rows.map(({ barcode_hit, name_hit, ingredient_hit, score, ...drug }) => ({
    ...drug,
    match_reason: barcode_hit ? 'barcode' : name_hit ? 'name' : ingredient_hit ? 'active_ingredient' : 'similar_spelling',
  }));
}

async function findAlternatives(drugId) {
  const { rows } = await pool.query(
    `SELECT * FROM (
       SELECT d.id, d.name, d.form, d.strength, d.unit_price, ${AVAILABLE_STOCK_SQL} AS stock
       FROM drugs d JOIN drugs src ON src.id = $1
       WHERE d.active AND d.id <> src.id AND lower(d.active_ingredient) = lower(src.active_ingredient)
         AND lower(d.strength) = lower(src.strength)
     ) x WHERE stock > 0 ORDER BY unit_price, name`,
    [drugId]
  );
  return rows;
}

// ---------- AI-05 anomaly detection ----------

const ANOMALY_RULES = { controlledZ: 3, returnsPerUser7d: 5, priceChangePct: 30, adjustmentMinUnits: 10, adjustmentMinShare: 0.5 };

async function detectAnomalies(days = 30) {
  const found = [];
  const [dispenses, history, returns, prices, adjustments] = await Promise.all([
    pool.query(
      `SELECT r.id, r.drug_id, d.name, r.quantity, r.created_at, d.max_qty_per_sale
       FROM controlled_drug_register r JOIN drugs d ON d.id = r.drug_id
       WHERE r.entry_type = 'dispense' AND r.created_at >= now() - ($1::int * interval '1 day')`,
      [days]
    ),
    pool.query(
      `SELECT drug_id, array_agg(quantity) AS qs FROM controlled_drug_register
       WHERE entry_type = 'dispense' AND created_at < now() - ($1::int * interval '1 day') GROUP BY drug_id`,
      [days]
    ),
    pool.query(
      `SELECT r.user_id, u.full_name, COUNT(*)::int AS n FROM returns r JOIN users u ON u.id = r.user_id
       WHERE r.created_at >= now() - interval '7 days' GROUP BY 1, 2 HAVING COUNT(*) >= $1`,
      [ANOMALY_RULES.returnsPerUser7d]
    ),
    pool.query(
      `SELECT a.id, a.entity_id, a.details, a.created_at, d.name FROM audit_log a JOIN drugs d ON d.id = a.entity_id
       WHERE a.action = 'drug.price_change' AND a.created_at >= now() - ($1::int * interval '1 day')`,
      [days]
    ),
    pool.query(
      `SELECT s.id, s.delta, s.quantity_before, s.reason, s.created_at, d.name
       FROM stock_adjustments s JOIN batches b ON b.id = s.batch_id JOIN drugs d ON d.id = b.drug_id
       WHERE s.created_at >= now() - ($1::int * interval '1 day')`,
      [days]
    ),
  ]);

  const samples = new Map(history.rows.map((r) => [r.drug_id, r.qs]));
  for (const r of dispenses.rows) {
    const tooMany = r.max_qty_per_sale && r.quantity > r.max_qty_per_sale;
    if (tooMany || isOutlier(r.quantity, samples.get(r.drug_id) || [], { z: ANOMALY_RULES.controlledZ })) {
      found.push({ type: 'controlled_sale', severity: 'high', subject_ref: `register:${r.id}`, occurred_at: r.created_at,
        message: `Unusually large controlled-drug sale: ${r.quantity} x ${r.name}`,
        factors: { quantity: r.quantity, usual_max: r.max_qty_per_sale, history_mean: round1(mean(samples.get(r.drug_id) || [])) } });
    }
  }
  for (const r of returns.rows) {
    found.push({ type: 'frequent_returns', severity: 'medium', subject_ref: `user:${r.user_id}:returns`, occurred_at: new Date().toISOString(),
      message: `${r.full_name} processed ${r.n} returns in the last 7 days`, factors: { returns_7d: r.n, limit: ANOMALY_RULES.returnsPerUser7d } });
  }
  for (const r of prices.rows) {
    const oldPrice = Number(r.details.old), newPrice = Number(r.details.new);
    const pct = oldPrice === 0 ? 100 : Math.round((Math.abs(newPrice - oldPrice) / oldPrice) * 100);
    if (pct >= ANOMALY_RULES.priceChangePct) {
      found.push({ type: 'price_change', severity: 'medium', subject_ref: `audit:${r.id}`, occurred_at: r.created_at,
        message: `Price of ${r.name} changed from ${r.details.old} to ${r.details.new} (${pct}%)`, factors: { old: r.details.old, new: r.details.new, change_pct: pct } });
    }
  }
  for (const r of adjustments.rows) {
    const loss = -r.delta;
    const large = loss >= ANOMALY_RULES.adjustmentMinUnits && loss >= ANOMALY_RULES.adjustmentMinShare * r.quantity_before;
    if (r.reason === 'theft_loss' || large) {
      found.push({ type: 'stock_adjustment', severity: r.reason === 'theft_loss' ? 'high' : 'medium', subject_ref: `adjustment:${r.id}`, occurred_at: r.created_at,
        message: `Stock of ${r.name} adjusted by ${r.delta} (${r.reason}, was ${r.quantity_before})`, factors: { delta: r.delta, before: r.quantity_before, reason: r.reason } });
    }
  }
  return found.sort((a, b) => new Date(b.occurred_at) - new Date(a.occurred_at));
}

module.exports = {
  mean, stddev, isOutlier, forecastFromWeekly, suggestOrderQuantity, demandForecast,
  assessBatchRisk, expiryRisk, smartSearch, findAlternatives, detectAnomalies, ANOMALY_RULES,
};
