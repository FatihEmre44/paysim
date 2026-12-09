import { Prisma } from '../../generated/prisma/index.js';
import { AppError } from '@paymentsim/http';
import { generateApiKey, hashApiKey, last4 } from '../lib/api-keys.js';
import { newId } from '../lib/ids.js';

/**
 * SERVICE katmanı: iş kuralları burada.
 *
 * HTTP'yi bilmez (req, res yok) ve veritabanını bilmez (Prisma sorgusu yok).
 * Sadece "kayıt olurken ne olmalı?" sorusunun cevabı burada.
 */
export function createMerchantService({ merchantRepository }) {
  return {
    async register({ name, email }) {
      // 1) Key'i üret. Düz halini SADECE kafeye bir kez döneceğiz,
      //    veritabanına hash'ini yazacağız.
      const apiKey = generateApiKey();

      const merchant = { id: newId('mer'), name, email };
      const apiKeyRecord = { id: newId('key'), keyHash: hashApiKey(apiKey), last4: last4(apiKey) };

      // 2) Kaydet
      let created;
      try {
        created = await merchantRepository.createWithApiKey({ merchant, apiKey: apiKeyRecord });
      } catch (err) {
        // P2002 = Prisma'nın "unique kuralı ihlal edildi" hata kodu.
        // merchants tablosunda unique olan alan email (id ve key_hash rastgele, çakışmazlar).
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          throw new AppError(
            409,
            'email_already_exists',
            'Bu e-posta ile kayıtlı bir merchant var',
          );
        }
        throw err; // beklenmeyen hata → hata yakalayıcı 500 döner
      }

      // 3) Sonucu döndür. apiKey burada DÜZ hâliyle var — bu, onu görebilecekleri tek an.
      return {
        id: created.id,
        name: created.name,
        email: created.email,
        createdAt: created.createdAt,
        apiKey,
      };
    },
  };
}
