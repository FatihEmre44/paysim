import { createClient } from 'redis';

/**
 * Redis bağlantısını kurar.
 * Gateway'de iki iş için kullanılıyor: API key cache'i ve (sonraki parçada) rate limit.
 */
export async function createRedisClient(url, logger) {
  const client = createClient({ url });

  // Bağlantı koparsa kütüphane kendisi yeniden bağlanmayı dener; biz sadece logluyoruz.
  // Bu dinleyici OLMAZSA, Redis'teki bir hata bütün servisi çökertir.
  client.on('error', (err) => logger.warn({ err: err.message }, 'redis hatası'));

  await client.connect();
  return client;
}
