import express from 'express';
import { createErrorHandler, createRequestLogger, notFoundHandler } from '@paymentsim/http';
import { createBalanceRouter } from './routes/balance.routes.js';
import { createHealthRouter } from './routes/health.routes.js';
import { createInternalRouter } from './routes/internal.routes.js';
import { createMerchantRouter } from './routes/merchant.routes.js';

/**
 * Express uygulamasını kurar ama DİNLEMEYE BAŞLAMAZ (listen yok).
 * Böylece ileride testlerde uygulamayı port açmadan kullanabiliriz.
 *
 * Middleware sırası önemli — istek yukarıdan aşağı akar:
 *   1. istek logu  2. JSON body okuma  3. route'lar  4. 404  5. hata yakalayıcı
 */
export function createApp({ logger, config, container }) {
  const app = express();

  app.disable('x-powered-by'); // "Express kullanıyorum" bilgisini saldırgana verme

  app.use(createRequestLogger(logger));
  app.use(express.json({ limit: '100kb' }));

  app.use(createHealthRouter());
  app.use(createMerchantRouter({ merchantController: container.merchantController }));
  app.use(
    createBalanceRouter({
      internalToken: config.INTERNAL_TOKEN,
      balanceController: container.balanceController,
    }),
  );
  app.use(
    '/internal',
    createInternalRouter({
      internalToken: config.INTERNAL_TOKEN,
      apiKeyController: container.apiKeyController,
    }),
  );

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));

  return app;
}
