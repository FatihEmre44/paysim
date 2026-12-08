import express from 'express';
import { createErrorHandler, createRequestLogger, notFoundHandler } from '@paymentsim/http';
import { createServiceProxy } from './proxy.js';

/**
 * Gateway'in yönlendirme tablosu.
 *
 *   Dışarıdan gelen                    API key?  →  Gittiği servis
 *   POST /v1/merchants                 hayır     →  account-service  POST /merchants
 *   GET  /v1/merchants/me/balance      EVET      →  account-service  GET  /merchants/me/balance
 *
 * Burada OLMAYAN hiçbir yol dışarıya açık değildir. Örneğin account-service'in
 * /internal/... endpoint'leri bu tabloda yok → gateway'den erişilemez (404).
 */
export function createApp({ logger, config, requireApiKey }) {
  const app = express();

  app.disable('x-powered-by');

  app.use(createRequestLogger(logger));

  app.get('/health', (_req, res) => res.json({ status: 'ok' }));

  const accountProxy = createServiceProxy({
    target: config.ACCOUNT_SERVICE_URL,
    serviceName: 'account-service',
    internalToken: config.INTERNAL_TOKEN,
    logger,
  });

  // Herkese açık
  app.post('/v1/merchants', accountProxy);

  // API key gerekli: önce requireApiKey (kimlik), sonra proxy (iletme)
  app.get('/v1/merchants/me/balance', requireApiKey, accountProxy);

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));

  return app;
}
