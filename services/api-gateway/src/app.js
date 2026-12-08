import express from 'express';
import { createErrorHandler, createRequestLogger, notFoundHandler } from '@paymentsim/http';
import { createServiceProxy } from './proxy.js';

/**
 * Gateway'in yönlendirme tablosu.
 *
 *   Dışarıdan gelen               →  Gittiği servis
 *   POST /v1/merchants            →  account-service  POST /merchants   (herkese açık: kayıt)
 *
 * Burada OLMAYAN hiçbir yol dışarıya açık değildir. Örneğin account-service'in
 * /internal/... endpoint'leri bu tabloda yok → gateway'den erişilemez (404).
 */
export function createApp({ logger, config }) {
  const app = express();

  app.disable('x-powered-by');

  app.use(createRequestLogger(logger));

  app.get('/health', (_req, res) => res.json({ status: 'ok' }));

  const accountProxy = createServiceProxy({
    target: config.ACCOUNT_SERVICE_URL,
    serviceName: 'account-service',
    logger,
  });

  app.post('/v1/merchants', accountProxy);

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));

  return app;
}
