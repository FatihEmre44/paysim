import { createLogger } from '@paymentsim/logger';
import { createApp } from './app.js';
import { loadConfig } from './config.js';

const config = loadConfig();
const logger = createLogger({ service: 'gateway', level: config.LOG_LEVEL });

const app = createApp({ logger, config });

const server = app.listen(config.PORT, () => {
  logger.info(`api-gateway ${config.PORT} portunda çalışıyor`);
});

// Graceful shutdown — account-service'teki ile aynı mantık
function shutdown(signal) {
  logger.info(`${signal} alındı, kapanıyor...`);

  server.close(() => {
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
