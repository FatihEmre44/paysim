import { createLogger } from '@paymentsim/logger';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { createContainer } from './container.js';
import { createPrismaClient } from './db.js';

// account-service'teki main.js ile aynı akış: ayarlar → logger → veritabanı → uygulama
const config = loadConfig();
const logger = createLogger({ service: 'bank', level: config.LOG_LEVEL });
const prisma = createPrismaClient(config.DATABASE_URL);

const container = createContainer({ prisma, logger });
const app = createApp({ logger, config, container });

// Express 5: port açılamazsa (örn. başka bir süreç kullanıyor → EADDRINUSE) hata FIRLATILMAZ,
// bu callback'e verilir. Kontrol etmezsek servis "çalışıyor" yazar ama hiçbir isteği dinlemez.
const server = app.listen(config.PORT, (err) => {
  if (err) {
    logger.error({ err: err.message }, `bank-simulator ${config.PORT} portunu açamadı, kapanıyor`);
    process.exit(1);
  }
  logger.info(`bank-simulator ${config.PORT} portunda çalışıyor`);
});

// Graceful shutdown — account-service'teki ile aynı mantık
function shutdown(signal) {
  logger.info(`${signal} alındı, kapanıyor...`);

  server.close(async () => {
    await prisma.$disconnect();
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
