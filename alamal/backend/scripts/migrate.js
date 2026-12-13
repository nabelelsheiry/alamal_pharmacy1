const { pool } = require('../src/db');
const { migrate } = require('../src/migrate');

migrate(pool)
  .then((ran) => console.log(ran.length ? `Applied migrations: ${ran.join(', ')}` : 'Database is up to date'))
  .catch((err) => { console.error(err.message); process.exitCode = 1; })
  .finally(() => pool.end());
