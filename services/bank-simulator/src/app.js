import express from 'express';
import { createErrorHandler, createRequestLogger, notFoundHandler } from '@paymentsim/http';
import { createHealthRouter } from './routes/health.routes.js';

/**
 * Express uygulamasını kurar ama dinlemeye başlamaz (listen main.js'te).
 * account-service'teki app.js ile aynı yapı.
 *
 * Şimdilik sadece /health var. Asıl endpoint (POST /internal/authorize)
 * bir sonraki adımda eklenecek.
 */
export function createApp({ logger }) {
  const app = express();

  app.disable('x-powered-by');

  app.use(createRequestLogger(logger));
  app.use(express.json({ limit: '100kb' }));

  app.use(createHealthRouter());

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));

  return app;
}
