const express = require('express');
const { pool } = require('../db');
const { z } = require('../schemas');
const { asyncHandler } = require('../errors');
const { roles, authorize } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { getSettings, updateSettings } = require('../services/settings');
const { audit } = require('../services/audit');

const router = express.Router();

router.get('/', asyncHandler(async (req, res) => res.json(await getSettings())));

router.put('/', authorize(...roles.manager), validate(z.object({
  pharmacy_name: z.string().trim().min(1).max(150),
  pharmacy_phone: z.string().trim().max(40),
  pharmacy_address: z.string().trim().max(300),
  invoice_footer: z.string().trim().max(300),
  near_expiry_days: z.number().int().min(1).max(365),
  forecast_weeks: z.number().int().min(4).max(52),
  target_cover_weeks: z.number().int().min(1).max(26),
}).partial()), asyncHandler(async (req, res) => {
  const result = await updateSettings(pool, req.body);
  await audit(pool, req.user.id, 'settings.update', 'settings', null, { keys: Object.keys(req.body) });
  res.json(result);
}));

module.exports = router;
