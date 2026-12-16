/**
 * Test veritabanı yardımcıları (account-service'teki ile aynı fikir).
 *
 * Testler GERÇEK Postgres'e bağlanır ama geliştirme verine (payment_db) DEĞİL,
 * ayrı bir veritabanına (payment_test). Çünkü her testten önce tabloları boşaltıyoruz.
 */
import { createPrismaClient } from '../../src/db.js';

export const TEST_DB_NAME = 'payment_test';

// .env'deki adresi al, sadece veritabanı adını değiştir:
//   postgresql://payment_user:...@localhost:5433/payment_db  →  .../payment_test
export function testDatabaseUrl() {
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL yok. .env dosyası var mı? (cp .env.example .env)');
  }
  const url = new URL(process.env.DATABASE_URL);
  url.pathname = `/${TEST_DB_NAME}`;
  return url.href;
}

export function createTestPrisma() {
  return createPrismaClient(testDatabaseUrl());
}

// Her testten önce: bütün tabloları boşalt → her test temiz bir sayfayla başlar
export async function resetDatabase(prisma) {
  // Emniyet kemeri: yanlışlıkla geliştirme veritabanını boşaltmayalım
  const [{ db }] = await prisma.$queryRaw`SELECT current_database() AS db`;
  if (db !== TEST_DB_NAME) {
    throw new Error(`resetDatabase sadece ${TEST_DB_NAME} üzerinde çalışır, bağlı olunan: ${db}`);
  }

  // CASCADE: payment_intents'e bağlı payment_attempts da boşalır
  await prisma.$executeRaw`TRUNCATE payment_intents, idempotency_keys, outbox_events CASCADE`;
}
