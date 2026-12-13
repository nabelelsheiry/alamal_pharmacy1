const express = require('express');
const { pool, query } = require('../db');
const { z } = require('../schemas');
const { asyncHandler } = require('../errors');
const { roles, authorize } = require('../middleware/auth');
const { validate, parseId } = require('../middleware/validate');
const { updateById } = require('../services/crud');

const router = express.Router();
const body = z.object({
  name: z.string().trim().min(1).max(150),
  phone: z.string().trim().max(30).nullish(),
  email: z.string().trim().email().max(150).nullish(),
  address: z.string().trim().max(300).nullish(),
  active: z.boolean(),
});

router.get('/', authorize(...roles.clinical), asyncHandler(async (req, res) => {
  const { rows } = await query('SELECT * FROM suppliers ORDER BY name');
  res.json({ rows });
}));

router.post('/', authorize(...roles.manager), validate(body.partial({ phone: true, email: true, address: true, active: true })), asyncHandler(async (req, res) => {
  const { name, phone = null, email = null, address = null } = req.body;
  const { rows: [row] } = await pool.query('INSERT INTO suppliers (name, phone, email, address) VALUES ($1, $2, $3, $4) RETURNING *', [name, phone, email, address]);
  res.status(201).json(row);
}));

router.patch('/:id', authorize(...roles.manager), validate(body.partial()), asyncHandler(async (req, res) => {
  res.json(await updateById(pool, 'suppliers', parseId(req.params.id), req.body, ['name', 'phone', 'email', 'address', 'active']));
}));

module.exports = router;
