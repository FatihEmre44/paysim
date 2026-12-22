import { createLogger } from '@paymentsim/logger';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { createContainer } from './container.js';
import { createPrismaClient } from './db.js';

/**
 * Servisin giriş noktası. Sırasıyla:
 *   1. ayarları oku ve kontrol et
 *   2. logger'ı oluştur
 *   3. uygulamayı kur ve portu dinlemeye başla
 *   4. kapatma sinyallerini dinle (graceful shutdown)
 */
const config = loadConfig();
const logger = createLogger({ service: 'account', level: config.LOG_LEVEL });
const prisma = createPrismaClient(config.DATABASE_URL);

const container = createContainer({ prisma, logger, config });
const app = createApp({ logger, config, container });

// Express 5: port açılamazsa (örn. başka bir süreç kullanıyor → EADDRINUSE) hata FIRLATILMAZ,
// bu callback'e verilir. Kontrol etmezsek servis "çalışıyor" yazar ama hiçbir isteği dinlemez.
const server = app.listen(config.PORT, (err) => {
  if (err) {
    logger.error({ err: err.message }, `account-service ${config.PORT} portunu açamadı, kapanıyor`);
    process.exit(1);
  }
  logger.info(`account-service ${config.PORT} portunda çalışıyor`);
});

// Ödeme mektuplarını dinlemeye başla. Kafka kapalıysa beklemiyoruz: API açılır, consumer tekrar dener.
container.paymentEventsConsumer.start();
// Settlement: 3 dakikada bir vakti gelen parayı available'a taşır
container.settlementWorker.start();

/**
 * Graceful shutdown (nazikçe kapanma):
 * Ctrl+C (SIGINT) veya Docker'ın durdurma sinyali (SIGTERM) gelince
 * yeni istek almayı bırak, yarıdaki istekleri bitir, sonra çık.
 */
function shutdown(signal) {
  logger.info(`${signal} alındı, kapanıyor...`);

  server.close(async () => {
    // Sıra önemli: önce işçiler (veritabanını kullanıyorlar), sonra veritabanı
    await container.paymentEventsConsumer.stop();
    await container.settlementWorker.stop();
    await prisma.$disconnect(); // veritabanı bağlantılarını düzgünce kapat
    logger.info('kapandı');
    process.exit(0); // 0 = "sorunsuz kapandım"
  });

  // 10 saniyede kapanamazsa zorla çık
  setTimeout(() => {
    logger.error('zamanında kapanamadı, zorla çıkılıyor');
    process.exit(1);
  }, 10_000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
