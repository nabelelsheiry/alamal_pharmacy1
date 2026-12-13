const { badRequest, notFound } = require('../errors');

/**
 * Generic partial UPDATE. `table` and `allowed` are internal constants (never user input);
 * only keys present in `allowed` are written, and values are always parameterised.
 */
async function updateById(db, table, id, fields, allowed) {
  const keys = Object.keys(fields).filter((k) => allowed.includes(k));
  if (!keys.length) throw badRequest('NO_FIELDS', 'No updatable fields were provided');
  const sets = keys.map((k, i) => `${k} = $${i + 2}`).join(', ');
  const { rows: [row] } = await db.query(`UPDATE ${table} SET ${sets} WHERE id = $1 RETURNING *`, [id, ...keys.map((k) => fields[k])]);
  if (!row) throw notFound(table.replace(/s$/, ''));
  return row;
}

module.exports = { updateById };
