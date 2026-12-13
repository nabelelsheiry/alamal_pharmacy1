const express = require('express');
const { pool } = require('../db');
const { z, positiveInt, money, dateString } = require('../schemas');
const { asyncHandler } = require('../errors');
const { roles, authorize } = require('../middleware/auth');
const { validate, parseId } = require('../middleware/validate');
const svc = require('../services/purchasing');
const { demandForecast } = require('../services/ai');

const router = express.Router();
router.use(authorize(...roles.manager));

router.get('/', validate(z.object({ status: z.enum(['draft', 'sent', 'partially_received', 'received', 'cancelled']).optional() }), 'query'),
  asyncHandler(async (req, res) => res.json({ rows: await svc.listPurchaseOrders(req.query.status) })));

// AI-01: suggested purchase quantities (suggestions only; nothing is ordered automatically).
router.get('/suggestions', asyncHandler(async (req, res) => res.json({ rows: await demandForecast() })));

router.get('/:id', asyncHandler(async (req, res) => res.json(await svc.getPurchaseOrder(pool, parseId(req.params.id)))));

router.post('/', validate(z.object({
  supplier_id: positiveInt,
  notes: z.string().trim().max(500).default(''),
  items: z.array(z.object({ drug_id: positiveInt, quantity: positiveInt.max(1000000), unit_cost: money })).min(1).max(200)
    .refine((items) => new Set(items.map((i) => i.drug_id)).size === items.length, 'Each drug may appear only once per purchase order'),
})), asyncHandler(async (req, res) => res.status(201).json(await svc.createPurchaseOrder(req.user, req.body))));

router.patch('/:id/status', validate(z.object({ status: z.enum(['sent', 'cancelled']) })),
  asyncHandler(async (req, res) => res.json(await svc.setPurchaseOrderStatus(req.user, parseId(req.params.id), req.body.status))));

router.post('/:id/receive', validate(z.object({
  items: z.array(z.object({
    po_item_id: positiveInt, batch_number: z.string().trim().min(1).max(60), expiry_date: dateString,
    quantity: positiveInt, cost_price: money.optional(),
  })).min(1).max(200),
})), asyncHandler(async (req, res) => res.json(await svc.receivePurchaseOrder(req.user, parseId(req.params.id), req.body))));

module.exports = router;
