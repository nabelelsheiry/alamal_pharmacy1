const express = require('express');
const { pool } = require('../db');
const { z, positiveInt } = require('../schemas');
const { asyncHandler } = require('../errors');
const { roles, authorize } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const ai = require('../services/ai');
const { checkInteractions } = require('../services/interactions');

const router = express.Router();

router.get('/forecast', authorize(...roles.manager), asyncHandler(async (req, res) => res.json({ rows: await ai.demandForecast() })));

router.get('/expiry-risk', authorize(...roles.clinical), asyncHandler(async (req, res) => res.json({ rows: await ai.expiryRisk() })));

router.get('/anomalies', authorize(...roles.manager), validate(z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }), 'query'),
  asyncHandler(async (req, res) => res.json({ rows: await ai.detectAnomalies(req.query.days) })));

router.post('/interaction-check', authorize(...roles.clinical), validate(z.object({
  items: z.array(z.object({ drug_id: positiveInt, quantity: positiveInt })).min(1).max(100),
  customer_id: positiveInt.nullish(),
})), asyncHandler(async (req, res) => res.json(await checkInteractions(req.body))));

// Traceability: every suggestion + the human decision on it is recorded.
router.post('/decisions', authorize(...roles.clinical), validate(z.object({
  feature: z.enum(['forecast', 'expiry_risk', 'interaction', 'search', 'anomaly']),
  subject_ref: z.string().trim().min(1).max(100),
  suggestion: z.record(z.any()),
  decision: z.enum(['accepted', 'rejected', 'ignored']),
})), asyncHandler(async (req, res) => {
  const { feature, subject_ref, suggestion, decision } = req.body;
  const { rows: [row] } = await pool.query(
    `INSERT INTO ai_decision_log (feature, subject_ref, suggestion, decision, user_id) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [feature, subject_ref, JSON.stringify(suggestion), decision, req.user.id]
  );
  res.status(201).json(row);
}));

router.get('/decisions', authorize(...roles.manager), asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT l.*, u.full_name AS user_name FROM ai_decision_log l JOIN users u ON u.id = l.user_id ORDER BY l.created_at DESC LIMIT 200`);
  res.json({ rows });
}));

module.exports = router;
