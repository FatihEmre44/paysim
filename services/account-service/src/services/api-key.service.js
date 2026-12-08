import { AppError } from '../http/errors.js';
import { hashApiKey } from '../lib/api-keys.js';

export function createApiKeyService({ apiKeyRepository }) {
  return {
    /**
     * "Bu API key kimin?" → merchantId döner.
     *
     * Veritabanında key'in kendisi yok, sadece hash'i var. Bu yüzden gelen key'i
     * AYNI yöntemle hash'leyip hash'i arıyoruz. Aynı key → aynı hash → eşleşme.
     */
    async verify(apiKey) {
      const record = await apiKeyRepository.findByHash(hashApiKey(apiKey));

      // Key hiç yok VEYA iptal edilmiş → ikisine de AYNI cevap.
      // "Bu key iptal edilmiş" demek, saldırgana "bu key bir zamanlar geçerliydi" bilgisini verir.
      if (!record || record.revokedAt !== null) {
        throw new AppError(401, 'invalid_api_key', 'API key geçersiz');
      }

      return { merchantId: record.merchantId, apiKeyId: record.id };
    },
  };
}
