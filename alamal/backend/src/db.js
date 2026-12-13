const { Pool, types } = require('pg');
const config = require('./config');

// Keep DATE as 'YYYY-MM-DD' (no timezone shifting), NUMERIC as exact strings, COUNT/SUM(bigint) as numbers.
types.setTypeParser(1082, (v) => v);
types.setTypeParser(1700, (v) => v);
types.setTypeParser(20, (v) => parseInt(v, 10));

const pool = new Pool({ connectionString: config.databaseUrl, max: 10 });
pool.on('error', (err) => console.error('Unexpected PostgreSQL pool error', err));

const query = (text, params) => pool.query(text, params);

/** Runs fn(client) inside one transaction: commit on success, rollback on any error. */
async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { pool, query, withTransaction };
