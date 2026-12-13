const express = require('express');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const config = require('../config');
const { query } = require('../db');
const { z } = require('../schemas');
const { AppError, asyncHandler } = require('../errors');
const { authenticate, signToken } = require('../middleware/auth');
const { validate } = require('../middleware/validate');

const router = express.Router();
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10); // equalises timing for unknown usernames

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: config.env === 'test' ? 10000 : 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { code: 'TOO_MANY_ATTEMPTS', message: 'Too many login attempts, try again later' } },
});

const publicUser = (u) => ({ id: u.id, username: u.username, full_name: u.full_name, role: u.role });

router.post('/login', loginLimiter, validate(z.object({ username: z.string().trim().toLowerCase().min(1), password: z.string().min(1) })),
  asyncHandler(async (req, res) => {
    const { rows: [user] } = await query('SELECT * FROM users WHERE username = $1', [req.body.username]);
    const ok = await bcrypt.compare(req.body.password, user ? user.password_hash : DUMMY_HASH);
    if (!user || !ok || !user.active) throw new AppError(401, 'INVALID_CREDENTIALS', 'Wrong username or password');
    res.json({ token: signToken(user), user: publicUser(user) });
  }));

router.get('/me', authenticate, (req, res) => res.json({ user: { id: req.user.id, username: req.user.username, full_name: req.user.fullName, role: req.user.role } }));

router.post('/change-password', authenticate,
  validate(z.object({ current_password: z.string().min(1), new_password: z.string().min(8).max(100) })),
  asyncHandler(async (req, res) => {
    const { rows: [user] } = await query('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
    if (!(await bcrypt.compare(req.body.current_password, user.password_hash))) {
      throw new AppError(400, 'WRONG_PASSWORD', 'Current password is incorrect');
    }
    await query('UPDATE users SET password_hash = $1 WHERE id = $2', [await bcrypt.hash(req.body.new_password, 10), req.user.id]);
    res.status(204).end();
  }));

module.exports = router;
