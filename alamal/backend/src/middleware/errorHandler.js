const { AppError } = require('../errors');

function notFoundHandler(req, res, next) {
  next(new AppError(404, 'NOT_FOUND', `Route ${req.method} ${req.path} not found`));
}

// Maps PostgreSQL error codes to safe client-facing responses (never leaks SQL details).
const PG_ERRORS = {
  '23505': [409, 'DUPLICATE', 'A record with the same unique value already exists'],
  '23503': [409, 'REFERENCE_ERROR', 'A referenced record does not exist or is still in use'],
  '23514': [409, 'CONSTRAINT_VIOLATION', 'The operation violates a data integrity rule'],
};

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  if (err instanceof AppError) {
    return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
  }
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: { code: 'INVALID_JSON', message: 'Request body is not valid JSON' } });
  }
  if (PG_ERRORS[err.code]) {
    const [status, code, message] = PG_ERRORS[err.code];
    return res.status(status).json({ error: { code, message } });
  }
  console.error(err);
  return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Unexpected server error' } });
}

module.exports = { notFoundHandler, errorHandler };
