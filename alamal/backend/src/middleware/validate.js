const { AppError, badRequest } = require('../errors');

/** validate(schema, 'body' | 'query') replaces req[source] with the parsed (typed, defaulted) value. */
const validate = (schema, source = 'body') => (req, res, next) => {
  const result = schema.safeParse(req[source]);
  if (!result.success) {
    const details = result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
    return next(new AppError(400, 'VALIDATION_ERROR', 'Invalid request', details));
  }
  req[source] = result.data;
  next();
};

/** Parses a numeric :param, rejecting anything that is not a positive integer. */
function parseId(value, label = 'id') {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw badRequest('VALIDATION_ERROR', `Invalid ${label}`);
  return n;
}

module.exports = { validate, parseId };
