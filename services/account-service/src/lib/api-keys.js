import { createHash, randomBytes } from 'node:crypto';

const API_KEY_PREFIX = 'sk_test_';

/**
 * Yeni bir API key üretir.
 *
 *   "sk_test_" + 32 rastgele byte (64 hex karakter)
 *
 * 32 byte rastgelelik = 2^256 ihtimal. Tahmin etmek imkânsız; bu yüzden
 * şifrelerdeki gibi yavaş bir hash'e (bcrypt) gerek yok, SHA-256 yeterli.
 */
export function generateApiKey() {
  return API_KEY_PREFIX + randomBytes(32).toString('hex');
}

/**
 * API key'in SHA-256 hash'i. Veritabanına SADECE bu yazılır.
 *
 * Hash tek yönlüdür: key'den hash üretilir, hash'ten key geri ELDE EDİLEMEZ.
 * Veritabanı çalınsa bile saldırgan key'leri göremez.
 *
 * Aynı key her zaman aynı hash'i verir → doğrulamada gelen key'i hash'leyip
 * veritabanında `WHERE key_hash = ...` ile arayabiliriz.
 */
export function hashApiKey(apiKey) {
  return createHash('sha256').update(apiKey).digest('hex');
}

/** Ekranda "sk_test_...a1b2" gibi göstermek için son 4 karakter. */
export function last4(apiKey) {
  return apiKey.slice(-4);
}
