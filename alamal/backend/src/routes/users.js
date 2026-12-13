const express = require('express');
const bcrypt = require('bcryptjs');
const { pool, query, withTransaction } = require('../db');
const { z } = require('../schemas');
const { conflict, asyncHandler } = require('../errors');
const { roles, authorize } = require('../middleware/auth');
const { validate, parseId } = require('../middleware/validate');
const { updateById } = require('../services/crud');
const { audit } = require('../services/audit');

const router = express.Router();
router.use(authorize(...roles.manager));

const COLUMNS = 'id, username, full_name, role, active, created_at';
const role = z.enum(['cashier', 'pharmacist', 'manager']);

router.get('/', asyncHandler(async (req, res) => {
  const { rows } = await query(`SELECT ${COLUMNS} FROM users ORDER BY username`);
  res.json({ rows });
}));

router.post('/', validate(z.object({
  username: z.string().trim().toLowerCase().min(3).max(40).regex(/^[a-z0-9._-]+$/, 'Letters, digits, dot, dash, underscore only'),
  full_name: z.string().trim().min(1).max(100),
  password: z.string().min(8).max(100),
  role,
})), asyncHandler(async (req, res) => {
  const { username, full_name, password, role: userRole } = req.body;
  const { rows: [user] } = await query(
    `INSERT INTO users (username, full_name, password_hash, role) VALUES ($1, $2, $3, $4) RETURNING ${COLUMNS}`,
    [username, full_name, await bcrypt.hash(password, 10), userRole]
  );
  await audit(pool, req.user.id, 'user.create', 'user', user.id, { role: userRole });
  res.status(201).json(user);
}));

router.patch('/:id', validate(z.object({
  full_name: z.string().trim().min(1).max(100),
  role,
  active: z.boolean(),
  password: z.string().min(8).max(100),
}).partial()), asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const { password, ...fields } = req.body;
  if (id === req.user.id && (fields.active === false || (fields.role && fields.role !== 'manager'))) {
    throw conflict('SELF_LOCKOUT', 'You cannot disable or demote your own account');
  }
  const user = await withTransaction(async (db) => {
    if (password) fields.password_hash = await bcrypt.hash(password, 10);
    const row = await updateById(db, 'users', id, fields, ['full_name', 'role', 'active', 'password_hash']);
    await audit(db, req.user.id, 'user.update', 'user', id, { fields: Object.keys(req.body) });
    return row;
  });
  const { password_hash, ...safe } = user;
  res.json(safe);
}));

module.exports = router;
