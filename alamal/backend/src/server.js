const config = require('./config');
const { pool } = require('./db');
const { createApp } = require('./app');

const server = createApp().listen(config.port, () => console.log(`Al-Amal Pharmacy API listening on :${config.port} (${config.env})`));

function shutdown(signal) {
  console.log(`${signal} received, shutting down`);
  server.close(() => pool.end().then(() => process.exit(0)));
  setTimeout(() => process.exit(1), 10000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
