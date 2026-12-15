import { createLogger } from '@paymentsim/logger';
import { createApp } from './app.js';
import { createAccountClient } from './auth/account-client.js';
import { createApiKeyCache } from './auth/api-key-cache.js';
import { createRequireApiKey } from './auth/require-api-key.js';
import { loadConfig } from './config.js';
import { createRedisClient } from './redis.js';

const config = loadConfig();
const logger = createLogger({ service: 'gateway', level: config.LOG_LEVEL });

const redis = createRedisClient(config.REDIS_URL, logger);

// API key kontrolü için parçaları birbirine bağla
const accountClient = createAccountClient({
  baseUrl: config.ACCOUNT_SERVICE_URL,
  internalToken: config.INTERNAL_TOKEN,
});
const apiKeyCache = createApiKeyCache({
  redis,
  ttlSeconds: config.API_KEY_CACHE_TTL_SECONDS,
  logger,
});
const requireApiKey = createRequireApiKey({ apiKeyCache, accountClient, logger });

const app = createApp({ logger, config, redis, requireApiKey });

// Express 5: port açılamazsa (örn. başka bir süreç kullanıyor → EADDRINUSE) hata FIRLATILMAZ,
// bu callback'e verilir. Kontrol etmezsek servis "çalışıyor" yazar ama hiçbir isteği dinlemez.
const server = app.listen(config.PORT, (err) => {
  if (err) {
    logger.error({ err: err.message }, `api-gateway ${config.PORT} portunu açamadı, kapanıyor`);
    process.exit(1);
  }
  logger.info(`api-gateway ${config.PORT} portunda çalışıyor`);
});

// Graceful shutdown — account-service'teki ile aynı mantık
function shutdown(signal) {
  logger.info(`${signal} alındı, kapanıyor...`);

  server.close(async () => {
    // Redis bağlantısını düzgünce kapat. Redis zaten yoksa close() hata verir — önemli değil.
    await redis.close().catch(() => {});
    logger.info('kapandı');
    process.exit(0);
  });

  setTimeout(() => {
    logger.error('zamanında kapanamadı, zorla çıkılıyor');
    process.exit(1);
  }, 10_000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
