const express = require('express');
const { pool, query } = require('../db');
const { z, positiveInt, dateString, todayString, pagination } = require('../schemas');
const { notFound, asyncHandler } = require('../errors');
const { roles, authorize } = require('../middleware/auth');
const { validate, parseId } = require('../middleware/validate');

const router = express.Router();
router.use(authorize(...roles.clinical));

router.get('/', validate(pagination.extend({ q: z.string().trim().max(100).optional() }), 'query'), asyncHandler(async (req, res) => {
  const { q, page, limit } = req.query;
  const { rows } = await query(
    `SELECT p.*, u.full_name AS pharmacist_name FROM prescriptions p JOIN users u ON u.id = p.pharmacist_id
     WHERE $1::text IS NULL OR p.patient_name ILIKE '%' || $1 || '%' OR p.doctor_name ILIKE '%' || $1 || '%'
     ORDER BY p.created_at DESC LIMIT $2 OFFSET $3`,
    [q ?? null, limit, (page - 1) * limit]
  );
  res.json({ rows });
}));

router.get('/:id', asyncHandler(async (req, res) => {
  const { rows: [row] } = await query('SELECT * FROM prescriptions WHERE id = $1', [parseId(req.params.id)]);
  if (!row) throw notFound('Prescription');
  res.json(row);
}));

router.post('/', validate(z.object({
  patient_name: z.string().trim().min(1).max(150),
  customer_id: positiveInt.nullish(),
  doctor_name: z.string().trim().min(1).max(150),
  doctor_license: z.string().trim().max(60).nullish(),
  issued_date: dateString.refine((d) => d <= todayString(), 'A prescription cannot be dated in the future'),
  notes: z.string().trim().max(1000).default(''),
})), asyncHandler(async (req, res) => {
  const p = req.body;
  const { rows: [row] } = await pool.query(
    `INSERT INTO prescriptions (patient_name, customer_id, doctor_name, doctor_license, issued_date, notes, pharmacist_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
    [p.patient_name, p.customer_id ?? null, p.doctor_name, p.doctor_license ?? null, p.issued_date, p.notes, req.user.id]
  );
  res.status(201).json(row);
}));

module.exports = router;
