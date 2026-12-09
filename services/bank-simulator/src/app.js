import express from 'express';
import { createErrorHandler, createRequestLogger, notFoundHandler } from '@paymentsim/http';
import { createHealthRouter } from './routes/health.routes.js';
import { createInternalRouter } from './routes/internal.routes.js';

/**
 * Express uygulamasını kurar ama dinlemeye başlamaz (listen main.js'te).
 * account-service'teki app.js ile aynı yapı.
 */
export function createApp({ logger, config, container }) {
  const app = express();

  app.disable('x-powered-by');

  app.use(createRequestLogger(logger));
  app.use(express.json({ limit: '100kb' }));

  app.use(createHealthRouter());
  app.use(
    '/internal',
    createInternalRouter({
      internalToken: config.INTERNAL_TOKEN,
      authorizationController: container.authorizationController,
    }),
  );

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));

  return app;
}
