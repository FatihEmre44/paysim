import { createLogger } from '@paymentsim/logger';
import { createApp } from './app.js';
import { loadConfig } from './config.js';

/**
 * Servisin giriş noktası. Sırasıyla:
 *   1. ayarları oku ve kontrol et
 *   2. logger'ı oluştur
 *   3. uygulamayı kur ve portu dinlemeye başla
 *   4. kapatma sinyallerini dinle (graceful shutdown)
 */
const config = loadConfig();
const logger = createLogger({ service: 'account', level: config.LOG_LEVEL });

const app = createApp({ logger });

const server = app.listen(config.PORT, () => {
  logger.info(`account-service ${config.PORT} portunda çalışıyor`);
});

/**
 * Graceful shutdown (nazikçe kapanma):
 * Ctrl+C (SIGINT) veya Docker'ın durdurma sinyali (SIGTERM) gelince
 * yeni istek almayı bırak, yarıdaki istekleri bitir, sonra çık.
 * İleride veritabanı ve Kafka bağlantılarını da burada kapatacağız.
 */
function shutdown(signal) {
  logger.info(`${signal} alındı, kapanıyor...`);

  server.close(() => {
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
