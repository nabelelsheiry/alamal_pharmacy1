const express = require('express');
const { z, positiveInt, money, dateRange, pagination } = require('../schemas');
const { forbidden, asyncHandler } = require('../errors');
const { roles, authorize } = require('../middleware/auth');
const { validate, parseId } = require('../middleware/validate');
const { pool } = require('../db');
const { createSale, getInvoice, listSales, processReturn } = require('../services/sales');

const router = express.Router();

router.post('/', validate(z.object({
  items: z.array(z.object({ drug_id: positiveInt, quantity: positiveInt.max(10000) })).min(1).max(100),
  customer_id: positiveInt.nullish(),
  prescription_id: positiveInt.nullish(),
  payment_method: z.enum(['cash', 'card']).default('cash'),
  discount: money.optional(),
})), asyncHandler(async (req, res) => {
  // Discounts change the price, so they are reserved for pharmacists and managers.
  if (req.body.discount && Number(req.body.discount) > 0 && !roles.clinical.includes(req.user.role)) {
    throw forbidden('FORBIDDEN', 'Only a pharmacist or manager can apply a discount');
  }
  res.status(201).json(await createSale(req.user, req.body));
}));

router.get('/', validate(dateRange.and(pagination), 'query'), asyncHandler(async (req, res) => {
  res.json({ rows: await listSales(req.user, req.query) });
}));

router.get('/:id', asyncHandler(async (req, res) => {
  const invoice = await getInvoice(pool, parseId(req.params.id));
  if (req.user.role === 'cashier' && invoice.cashier_id !== req.user.id) throw forbidden('FORBIDDEN', 'You can only view your own invoices');
  res.json(invoice);
}));

router.post('/:id/return', authorize(...roles.clinical), validate(z.object({
  items: z.array(z.object({ sale_item_id: positiveInt, quantity: positiveInt })).min(1).max(100),
  reason: z.string().trim().min(3).max(300),
  restock: z.boolean().default(true),
})), asyncHandler(async (req, res) => res.status(201).json(await processReturn(req.user, parseId(req.params.id), req.body))));

module.exports = router;
