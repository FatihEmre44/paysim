import { pinoHttp } from 'pino-http';

/**
 * Her isteği tek satır olarak loglayan middleware:
 *
 *   [12:21:08] INFO: POST /merchants 201 — 191ms
 *
 * originalUrl: Express, alt router'lara ('/internal' gibi) girerken req.url'in başını keser;
 * originalUrl ise her zaman tam yolu tutar.
 */
export function createRequestLogger(logger) {
  return pinoHttp({
    logger,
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
  });
}
