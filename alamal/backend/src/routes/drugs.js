const express = require('express');
const { pool, withTransaction } = require('../db');
const { z, id, money, pagination, positiveInt } = require('../schemas');
const { notFound, asyncHandler } = require('../errors');
const { roles, authorize } = require('../middleware/auth');
const { validate, parseId } = require('../middleware/validate');
const { AVAILABLE_STOCK_SQL } = require('../sql');
const { updateById } = require('../services/crud');
const { audit } = require('../services/audit');
const { smartSearch, findAlternatives } = require('../services/ai');

const router = express.Router();

const text = (max) => z.string().trim().min(1).max(max);
const base = z.object({
  barcode: z.string().trim().min(1).max(64).nullish(),
  name: text(200),
  active_ingredient: text(200),
  form: text(60),
  strength: text(60),
  unit_price: money,
  reorder_level: z.number().int().min(0).max(100000),
  max_qty_per_sale: positiveInt.nullish(),
  is_controlled: z.boolean(),
  requires_prescription: z.boolean(),
  active: z.boolean(),
});
const createSchema = base
  .partial({ barcode: true, reorder_level: true, max_qty_per_sale: true, is_controlled: true, requires_prescription: true, active: true })
  .transform((d) => ({
    reorder_level: 10, is_controlled: false, requires_prescription: false, active: true, barcode: null, max_qty_per_sale: null, ...d,
    requires_prescription: d.requires_prescription || d.is_controlled || false, // controlled drugs always need a prescription
  }));
const COLUMNS = ['barcode', 'name', 'active_ingredient', 'form', 'strength', 'unit_price', 'reorder_level', 'max_qty_per_sale', 'is_controlled', 'requires_prescription', 'active'];

router.get('/', validate(pagination.extend({ q: z.string().trim().max(100).optional(), active: z.enum(['true', 'false', 'all']).default('true') }), 'query'),
  asyncHandler(async (req, res) => {
    const { q, active, page, limit } = req.query;
    const { rows } = await pool.query(
      `SELECT d.*, ${AVAILABLE_STOCK_SQL} AS stock FROM drugs d
       WHERE ($1::text = 'all' OR d.active = ($1::text = 'true'))
         AND ($2::text IS NULL OR d.name ILIKE '%' || $2 || '%' OR d.active_ingredient ILIKE '%' || $2 || '%' OR d.barcode = $2)
       ORDER BY d.name LIMIT $3 OFFSET $4`,
      [active, q ?? null, limit, (page - 1) * limit]
    );
    res.json({ rows });
  }));

router.get('/search', validate(z.object({ q: z.string().trim().min(1).max(100), limit: z.coerce.number().int().min(1).max(50).default(15) }), 'query'),
  asyncHandler(async (req, res) => res.json({ rows: await smartSearch(req.query.q, req.query.limit) })));

router.get('/:id/alternatives', asyncHandler(async (req, res) => res.json({ rows: await findAlternatives(parseId(req.params.id)) })));

router.get('/:id', asyncHandler(async (req, res) => {
  const drugId = parseId(req.params.id);
  const { rows: [drug] } = await pool.query(`SELECT d.*, ${AVAILABLE_STOCK_SQL} AS stock FROM drugs d WHERE d.id = $1`, [drugId]);
  if (!drug) throw notFound('Drug');
  const { rows: batches } = await pool.query(
    'SELECT id, batch_number, expiry_date, quantity, cost_price FROM batches WHERE drug_id = $1 AND quantity > 0 ORDER BY expiry_date', [drugId]);
  res.json({ ...drug, batches });
}));

router.post('/', authorize(...roles.manager), validate(createSchema), asyncHandler(async (req, res) => {
  const d = req.body;
  const { rows: [drug] } = await pool.query(
    `INSERT INTO drugs (${COLUMNS.join(', ')}) VALUES (${COLUMNS.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`,
    COLUMNS.map((c) => d[c])
  );
  await audit(pool, req.user.id, 'drug.create', 'drug', drug.id, { name: drug.name });
  res.status(201).json(drug);
}));

router.patch('/:id', authorize(...roles.manager), validate(base.partial().refine((d) => Object.keys(d).length > 0, 'At least one field is required')), asyncHandler(async (req, res) => {
  const drugId = parseId(req.params.id);
  const drug = await withTransaction(async (db) => {
    const { rows: [before] } = await db.query('SELECT unit_price FROM drugs WHERE id = $1 FOR UPDATE', [drugId]);
    if (!before) throw notFound('Drug');
    const row = await updateById(db, 'drugs', drugId, { ...req.body, updated_at: new Date() }, [...COLUMNS, 'updated_at']);
    if (req.body.unit_price !== undefined && req.body.unit_price !== before.unit_price) {
      await audit(db, req.user.id, 'drug.price_change', 'drug', drugId, { old: before.unit_price, new: req.body.unit_price });
    }
    return row;
  });
  res.json(drug);
}));

module.exports = router;
