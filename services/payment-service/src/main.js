import { createLogger } from '@paymentsim/logger';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { createContainer } from './container.js';
import { createPrismaClient } from './db.js';

// account-service'teki main.js ile aynı akış: ayarlar → logger → veritabanı → uygulama
const config = loadConfig();
const logger = createLogger({ service: 'payment', level: config.LOG_LEVEL });
const prisma = createPrismaClient(config.DATABASE_URL);

const container = createContainer({ prisma, logger, config });
const app = createApp({ logger, config, container });

// Express 5: port açılamazsa (örn. başka bir süreç kullanıyor → EADDRINUSE) hata FIRLATILMAZ,
// bu callback'e verilir. Kontrol etmezsek servis "çalışıyor" yazar ama hiçbir isteği dinlemez.
const server = app.listen(config.PORT, (err) => {
  if (err) {
    logger.error({ err: err.message }, `payment-service ${config.PORT} portunu açamadı, kapanıyor`);
    process.exit(1);
  }
  logger.info(`payment-service ${config.PORT} portunda çalışıyor`);
});

// Postacıyı başlat. Kafka kapalıysa beklemiyoruz: API açılır, postacı arka planda tekrar dener.
container.outboxRelay.start();
// Mutabakatçıyı başlat. Banka kapalıysa o da beklemez, sonraki turda tekrar dener.
container.reconciler.start();
// Süresi dolan blokeleri iptal eden ve capture/void'leri bankaya ileten işçiler
container.captureExpirer.start();
container.bankSync.start();
// Bekleyen iadeleri bankaya gönderen işçi
container.refundSender.start();

// Graceful shutdown — account-service'teki ile aynı mantık
function shutdown(signal) {
  logger.info(`${signal} alındı, kapanıyor...`);

  server.close(async () => {
    // Sıra önemli: önce işçiler (veritabanını kullanıyorlar), sonra veritabanı.
    // Mutabakatçı önce: düzelttiği ödemenin mektubunu postacı hâlâ götürebilsin.
    // Yarım kalan banka işi kaybolmaz: işaret veritabanında, bir sonraki açılışta gönderilir.
    await container.reconciler.stop();
    await container.captureExpirer.stop();
    await container.bankSync.stop();
    await container.refundSender.stop();
    await container.outboxRelay.stop();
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
