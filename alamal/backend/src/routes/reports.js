const express = require('express');
const { z, dateRange } = require('../schemas');
const { asyncHandler } = require('../errors');
const { roles, authorize } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const { sendRows } = require('../csv');
const reports = require('../services/reports');

const router = express.Router();
const format = z.enum(['json', 'csv']).default('json');

router.get('/sales', authorize(...roles.manager), validate(dateRange, 'query'),
  asyncHandler(async (req, res) => sendRows(res, await reports.salesReport(req.query), req.query.format, 'sales-report')));

router.get('/top-selling', authorize(...roles.manager), validate(dateRange, 'query'),
  asyncHandler(async (req, res) => sendRows(res, await reports.topSelling(req.query), req.query.format, 'top-selling')));

router.get('/inventory', authorize(...roles.manager), validate(z.object({ format }), 'query'),
  asyncHandler(async (req, res) => sendRows(res, await reports.inventoryReport(), req.query.format, 'inventory-report')));

router.get('/expiry', authorize(...roles.clinical), validate(z.object({ format, days: z.coerce.number().int().min(1).max(730).optional() }), 'query'),
  asyncHandler(async (req, res) => sendRows(res, await reports.expiryReport(req.query.days), req.query.format, 'expiry-report')));

router.get('/controlled-register', authorize(...roles.clinical), validate(dateRange, 'query'),
  asyncHandler(async (req, res) => sendRows(res, await reports.controlledRegister(req.query), req.query.format, 'controlled-drug-register')));

module.exports = router;
