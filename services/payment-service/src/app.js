import express from 'express';
import { createErrorHandler, createRequestLogger, notFoundHandler } from '@paymentsim/http';
import { createHealthRouter } from './routes/health.routes.js';
import { createPaymentIntentRouter } from './routes/payment-intent.routes.js';
import { createRefundRouter } from './routes/refund.routes.js';

/**
 * Express uygulamasını kurar ama dinlemeye başlamaz (listen main.js'te).
 */
export function createApp({ logger, config, container }) {
  const app = express();

  app.disable('x-powered-by');

  app.use(createRequestLogger(logger));
  app.use(express.json({ limit: '100kb' }));

  app.use(createHealthRouter());
  app.use(
    '/payment-intents',
    createPaymentIntentRouter({
      internalToken: config.INTERNAL_TOKEN,
      paymentIntentController: container.paymentIntentController,
    }),
  );

  app.use(
    '/refunds',
    createRefundRouter({
      internalToken: config.INTERNAL_TOKEN,
      refundController: container.refundController,
    }),
  );

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));

  return app;
}
