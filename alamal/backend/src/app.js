const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const config = require('./config');
const { query } = require('./db');
const { authenticate } = require('./middleware/auth');
const { notFoundHandler, errorHandler } = require('./middleware/errorHandler');

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors({ origin: config.corsOrigin.split(','), credentials: false }));
  app.use(express.json({ limit: '100kb' }));

  app.get('/api/health', async (req, res) => {
    try {
      await query('SELECT 1');
      res.json({ status: 'ok' });
    } catch {
      res.status(503).json({ status: 'database_unavailable' });
    }
  });

  app.use('/api/auth', require('./routes/auth'));

  // Everything below requires a valid, active user.
  app.use('/api', authenticate);
  app.use('/api/users', require('./routes/users'));
  app.use('/api/drugs', require('./routes/drugs'));
  app.use('/api/customers', require('./routes/customers'));
  app.use('/api/suppliers', require('./routes/suppliers'));
  app.use('/api/inventory', require('./routes/inventory'));
  app.use('/api/sales', require('./routes/sales'));
  app.use('/api/prescriptions', require('./routes/prescriptions'));
  app.use('/api/purchase-orders', require('./routes/purchaseOrders'));
  app.use('/api/reports', require('./routes/reports'));
  app.use('/api/settings', require('./routes/settings'));
  app.use('/api/ai', require('./routes/ai'));

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

module.exports = { createApp };
