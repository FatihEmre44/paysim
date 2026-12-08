import { createClient } from 'redis';

/**
 * Redis bağlantısını kurar.
 * Gateway'de iki iş için kullanılıyor: API key cache'i ve rate limit.
 *
 * Redis bir HIZLANDIRICI ve KORUYUCU, zorunlu değil. Bu yüzden:
 *   - Açılışta Redis yoksa gateway YİNE AÇILIR; bağlantı arka planda denenmeye devam eder.
 *   - Redis yokken cache ve rate limit devre dışı kalır (fail open), istekler çalışır.
 *   - Redis gelince her şey kendiliğinden normale döner.
 */
export function createRedisClient(url, logger) {
  const client = createClient({
    url,
    // Bağlantı kopukken gelen komutları kuyrukta BEKLETME, hemen hata ver.
    // Bekletseydik, Redis çöktüğünde istekler Redis geri gelene kadar asılı kalırdı.
    // Hemen hata alınca cache ve rate limit "Redis yokmuş gibi" davranıp devam ediyor.
    disableOfflineQueue: true,
  });

  // Bağlantı koparsa kütüphane kendisi yeniden bağlanmayı dener; biz sadece logluyoruz.
  // Bu dinleyici OLMAZSA, Redis'teki bir hata bütün servisi çökertir.
  client.on('error', (err) => logger.warn({ err: err.message }, 'redis hatası'));
  client.on('ready', () => logger.info('redis bağlantısı hazır'));

  // `await` YOK: bağlantıyı başlat ama bekleme. Gateway hemen açılsın.
  client.connect().catch((err) => logger.warn({ err: err.message }, "redis'e bağlanılamadı"));

  return client;
}
