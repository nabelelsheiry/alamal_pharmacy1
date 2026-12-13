const jwt = require('jsonwebtoken');
const config = require('../config');
const { query } = require('../db');
const { AppError } = require('../errors');

const roles = {
  all: ['cashier', 'pharmacist', 'manager'],
  clinical: ['pharmacist', 'manager'],
  manager: ['manager'],
};

/** Verifies the bearer token AND re-checks the account is still active in the database. */
async function authenticate(req, res, next) {
  try {
    const [scheme, token] = (req.headers.authorization || '').split(' ');
    if (scheme !== 'Bearer' || !token) throw new AppError(401, 'UNAUTHENTICATED', 'Missing bearer token');

    let payload;
    try {
      payload = jwt.verify(token, config.jwtSecret);
    } catch {
      throw new AppError(401, 'INVALID_TOKEN', 'Invalid or expired token');
    }

    const { rows } = await query(
      'SELECT id, username, full_name, role, active FROM users WHERE id = $1',
      [payload.sub]
    );
    const user = rows[0];
    if (!user || !user.active) throw new AppError(401, 'INVALID_TOKEN', 'Account not found or disabled');

    req.user = { id: user.id, username: user.username, fullName: user.full_name, role: user.role };
    next();
  } catch (err) {
    next(err);
  }
}

const authorize = (...allowed) => (req, res, next) =>
  allowed.includes(req.user.role)
    ? next()
    : next(new AppError(403, 'FORBIDDEN', 'Your role is not allowed to perform this action'));

const signToken = (user) =>
  jwt.sign({ sub: user.id, role: user.role }, config.jwtSecret, { expiresIn: config.jwtExpiresIn });

module.exports = { roles, authenticate, authorize, signToken };
