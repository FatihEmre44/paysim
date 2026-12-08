import { createHash } from 'node:crypto';

/**
 * "API key → merchantId" cevaplarını Redis'te kısa süre saklar.
 *
 * Redis'e key'in KENDİSİNİ değil, hash'ini yazıyoruz:
 *   apikey:9f2c...  →  mer_44003482...
 * Redis'e erişen biri (yanlış ayar, sızıntı) çalışan key'leri göremesin.
 *
 * Cache bir HIZLANDIRMA, zorunluluk değil: Redis çalışmazsa hata fırlatmak yerine
 * "cache'te yok" gibi davranıyoruz → istek account-service'e sorularak yine çalışır.
 */
export function createApiKeyCache({ redis, ttlSeconds, logger }) {
  const keyFor = (apiKey) => `apikey:${createHash('sha256').update(apiKey).digest('hex')}`;

  return {
    async get(apiKey) {
      try {
        return await redis.get(keyFor(apiKey)); // yoksa null
      } catch (err) {
        logger.warn({ err: err.message }, "cache okunamadı, account-service'e sorulacak");
        return null;
      }
    },

    async set(apiKey, merchantId) {
      try {
        // expiration: ttlSeconds saniye sonra Redis bu kaydı KENDİSİ siler
        await redis.set(keyFor(apiKey), merchantId, {
          expiration: { type: 'EX', value: ttlSeconds },
        });
      } catch (err) {
        logger.warn({ err: err.message }, 'cache yazılamadı');
      }
    },
  };
}
