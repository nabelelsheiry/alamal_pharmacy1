const { pool } = require('../db');

const NUMERIC_KEYS = ['near_expiry_days', 'forecast_weeks', 'target_cover_weeks'];

async function getSettings(db = pool) {
  const { rows } = await db.query('SELECT key, value FROM settings');
  const settings = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  for (const key of NUMERIC_KEYS) settings[key] = Number(settings[key]);
  return settings;
}

async function updateSettings(db, updates) {
  for (const [key, value] of Object.entries(updates)) {
    await db.query(
      'INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
      [key, String(value)]
    );
  }
  return getSettings(db);
}

module.exports = { getSettings, updateSettings };
