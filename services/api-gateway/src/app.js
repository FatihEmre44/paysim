import { fileURLToPath } from 'node:url';
import express from 'express';
import { createErrorHandler, createRequestLogger, notFoundHandler } from '@paymentsim/http';
import { createServiceProxy } from './proxy.js';
import { createRateLimiter } from './rate-limit.js';

/**
 * Gateway'in yönlendirme tablosu.
 *
 *   Dışarıdan gelen                    API key?  Limit             →  Gittiği servis
 *   POST /v1/merchants                 hayır     IP başına 10/dk   →  account-service
 *   GET  /v1/merchants/me/balance      EVET      kafe başına 100/dk →  account-service
 *   POST /v1/payment-intents           EVET      kafe başına 100/dk →  payment-service
 *   GET  /v1/payment-intents/:id       EVET      kafe başına 100/dk →  payment-service
 *   POST /v1/payment-intents/:id/confirm EVET    kafe başına 100/dk →  payment-service
 *   POST /v1/payment-intents/:id/capture EVET    kafe başına 100/dk →  payment-service
 *   POST /v1/payment-intents/:id/cancel  EVET    kafe başına 100/dk →  payment-service
 *   POST /v1/refunds                   EVET      kafe başına 100/dk →  payment-service
 *   GET  /v1/refunds/:id               EVET      kafe başına 100/dk →  payment-service
 *   GET  /playground                   hayır     yok               →  test arayüzü (SADECE geliştirmede)
 *
 * Burada OLMAYAN hiçbir yol dışarıya açık değildir. Örneğin account-service'in
 * /internal/... endpoint'leri bu tabloda yok → gateway'den erişilemez (404).
 */
export function createApp({ logger, config, redis, requireApiKey }) {
  const app = express();

  app.disable('x-powered-by');

  app.use(createRequestLogger(logger));

  app.get('/health', (_req, res) => res.json({ status: 'ok' }));

  // --- Rate limit'ler ---
  // API key'li istekler: kafe başına say (aynı kafenin bütün istekleri aynı sayaca)
  const merchantLimit = createRateLimiter({
    redis,
    logger,
    name: 'merchant',
    limit: config.RATE_LIMIT_PER_MINUTE,
    identify: (req) => req.merchantId, // requireApiKey'den SONRA çalışmalı
  });
  // API key'siz kayıt: kim olduğunu bilmiyoruz → IP adresine göre say
  const signupLimit = createRateLimiter({
    redis,
    logger,
    name: 'signup',
    limit: config.SIGNUP_RATE_LIMIT_PER_MINUTE,
    identify: (req) => req.ip,
  });

  // --- Servisler ---
  const accountProxy = createServiceProxy({
    target: config.ACCOUNT_SERVICE_URL,
    serviceName: 'account-service',
    internalToken: config.INTERNAL_TOKEN,
    logger,
  });
  const paymentProxy = createServiceProxy({
    target: config.PAYMENT_SERVICE_URL,
    serviceName: 'payment-service',
    internalToken: config.INTERNAL_TOKEN,
    logger,
  });

  // --- Yönlendirme tablosu ---
  // Middleware'ler soldan sağa sırayla çalışır.

  // Herkese açık: limit → ilet
  app.post('/v1/merchants', signupLimit, accountProxy);

  // API key gerekli: kimlik → limit → ilet
  app.get('/v1/merchants/me/balance', requireApiKey, merchantLimit, accountProxy);
  app.post('/v1/payment-intents', requireApiKey, merchantLimit, paymentProxy);
  app.get('/v1/payment-intents/:id', requireApiKey, merchantLimit, paymentProxy);
  app.post('/v1/payment-intents/:id/confirm', requireApiKey, merchantLimit, paymentProxy);
  app.post('/v1/payment-intents/:id/capture', requireApiKey, merchantLimit, paymentProxy);
  app.post('/v1/payment-intents/:id/cancel', requireApiKey, merchantLimit, paymentProxy);
  app.post('/v1/refunds', requireApiKey, merchantLimit, paymentProxy);
  app.get('/v1/refunds/:id', requireApiKey, merchantLimit, paymentProxy);

  // Test arayüzü (playground/index.html): http://localhost:3000/playground
  // SADECE geliştirmede. Production'da bu yol hiç yok → 404 (dışarıya açık test sayfası olmamalı).
  // Sayfa ile API aynı adreste olduğu için tarayıcının CORS engeli de çıkmaz.
  if (config.NODE_ENV !== 'production') {
    app.use(
      '/playground',
      express.static(fileURLToPath(new URL('../playground', import.meta.url))),
    );
  }

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));

  return app;
}
