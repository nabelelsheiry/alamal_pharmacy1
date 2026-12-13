const express = require('express');
const { pool, query } = require('../db');
const { z, pagination } = require('../schemas');
const { notFound, forbidden, asyncHandler } = require('../errors');
const { roles } = require('../middleware/auth');
const { validate, parseId } = require('../middleware/validate');
const { updateById } = require('../services/crud');

const router = express.Router();

const body = z.object({
  name: z.string().trim().min(1).max(150),
  phone: z.string().trim().min(5).max(30).nullish(),
  allergies: z.string().trim().max(500),
  notes: z.string().trim().max(1000),
});

/** Allergy data is clinical: only pharmacists and managers may change it. */
function guardAllergies(req, res, next) {
  if (req.body.allergies !== undefined && !roles.clinical.includes(req.user.role)) {
    return next(forbidden('FORBIDDEN', 'Only a pharmacist can edit allergy information'));
  }
  next();
}

router.get('/', validate(pagination.extend({ q: z.string().trim().max(100).optional() }), 'query'), asyncHandler(async (req, res) => {
  const { q, page, limit } = req.query;
  const { rows } = await query(
    `SELECT * FROM customers WHERE $1::text IS NULL OR name ILIKE '%' || $1 || '%' OR phone ILIKE '%' || $1 || '%'
     ORDER BY name LIMIT $2 OFFSET $3`,
    [q ?? null, limit, (page - 1) * limit]
  );
  res.json({ rows });
}));

router.get('/:id', asyncHandler(async (req, res) => {
  const customerId = parseId(req.params.id);
  const { rows: [customer] } = await query('SELECT * FROM customers WHERE id = $1', [customerId]);
  if (!customer) throw notFound('Customer');
  const { rows: recent_sales } = await query(
    'SELECT id, invoice_no, total, status, created_at FROM sales WHERE customer_id = $1 ORDER BY created_at DESC LIMIT 10', [customerId]);
  res.json({ ...customer, recent_sales });
}));

router.post('/', validate(body.partial({ phone: true, allergies: true, notes: true })), guardAllergies, asyncHandler(async (req, res) => {
  const { name, phone = null, allergies = '', notes = '' } = req.body;
  const { rows: [customer] } = await pool.query(
    'INSERT INTO customers (name, phone, allergies, notes) VALUES ($1, $2, $3, $4) RETURNING *', [name, phone, allergies, notes]);
  res.status(201).json(customer);
}));

router.patch('/:id', validate(body.partial()), guardAllergies, asyncHandler(async (req, res) => {
  res.json(await updateById(pool, 'customers', parseId(req.params.id), req.body, ['name', 'phone', 'allergies', 'notes']));
}));

module.exports = router;
