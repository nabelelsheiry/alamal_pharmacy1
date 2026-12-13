const express = require('express');
const { pool } = require('../db');
const { z, id, positiveInt, money, dateString } = require('../schemas');
const { asyncHandler } = require('../errors');
const { roles, authorize } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { getAlerts, createBatch, adjustBatch } = require('../services/stock');

const router = express.Router();

router.get('/alerts', asyncHandler(async (req, res) => res.json(await getAlerts())));

router.get('/batches', authorize(...roles.clinical), validate(z.object({ drug_id: id.optional() }), 'query'), asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT b.id, b.drug_id, d.name, d.form, d.strength, b.batch_number, b.expiry_date, b.quantity, b.cost_price,
            (b.expiry_date - CURRENT_DATE)::int AS days_left
     FROM batches b JOIN drugs d ON d.id = b.drug_id
     WHERE b.quantity > 0 AND ($1::int IS NULL OR b.drug_id = $1)
     ORDER BY d.name, b.expiry_date`,
    [req.query.drug_id ?? null]
  );
  res.json({ rows });
}));

router.post('/batches', authorize(...roles.manager), validate(z.object({
  drug_id: positiveInt, batch_number: z.string().trim().min(1).max(60), expiry_date: dateString,
  quantity: positiveInt, cost_price: money, supplier_id: positiveInt.nullish(),
})), asyncHandler(async (req, res) => res.status(201).json(await createBatch(req.user, req.body))));

router.get('/adjustments', authorize(...roles.clinical), asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT a.*, d.name, b.batch_number, u.full_name AS user_name
     FROM stock_adjustments a JOIN batches b ON b.id = a.batch_id JOIN drugs d ON d.id = b.drug_id JOIN users u ON u.id = a.user_id
     ORDER BY a.created_at DESC LIMIT 200`
  );
  res.json({ rows });
}));

router.post('/adjustments', authorize(...roles.clinical), validate(z.object({
  batch_id: positiveInt,
  delta: z.number().int().refine((n) => n !== 0, 'delta must not be zero'),
  reason: z.enum(['damage', 'expired_writeoff', 'count_correction', 'theft_loss', 'other']),
  note: z.string().trim().max(500).default(''),
})), asyncHandler(async (req, res) => res.status(201).json(await adjustBatch(req.user, req.body))));

module.exports = router;
