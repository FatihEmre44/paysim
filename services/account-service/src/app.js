import express from 'express';
import { pinoHttp } from 'pino-http';
import { createErrorHandler, notFoundHandler } from './http/errors.js';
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

  app.use(
    pinoHttp({
      logger,
      // Her istek için tek satır: "POST /merchants 201 — 12ms"
      // originalUrl: Express, alt router'lara ('/internal' gibi) girerken req.url'in başını keser;
      // originalUrl ise her zaman tam yolu tutar.
      customSuccessMessage: (req, res, responseTime) =>
        `${req.method} ${req.originalUrl} ${res.statusCode} — ${Math.round(responseTime)}ms`,
      customErrorMessage: (req, res) => `${req.method} ${req.originalUrl} ${res.statusCode}`,
      // Sağlık kontrolleri sık gelir, logları boğmasın
      autoLogging: { ignore: (req) => req.url === '/health' },
      // Logda isteğin/cevabın tamamı yerine sadece gerekli kısım
      serializers: {
        req: (req) => ({ method: req.method, url: req.originalUrl ?? req.url }),
        res: (res) => ({ statusCode: res.statusCode }),
      },
    }),
  );

  app.use(express.json({ limit: '100kb' }));

  app.use(createHealthRouter());
  app.use(createMerchantRouter({ merchantController: container.merchantController }));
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
