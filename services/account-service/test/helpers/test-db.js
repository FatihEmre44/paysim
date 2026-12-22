/**
 * Test veritabanı yardımcıları.
 *
 * Testler GERÇEK Postgres'e bağlanır ama geliştirme verine (account_db) DEĞİL,
 * ayrı bir veritabanına (account_test). Çünkü her testten önce tabloları boşaltıyoruz.
 */
import { createPrismaClient } from '../../src/db.js';

export const TEST_DB_NAME = 'account_test';

// .env'deki adresi al, sadece veritabanı adını değiştir:
//   postgresql://account_user:...@localhost:5433/account_db  →  .../account_test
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

// Her testten önce çağrılır: bütün tabloları boşaltır → her test temiz bir sayfayla başlar.
// Böylece testler birbirinin verisinden etkilenmez (sıraları değişse de sonuç aynı olur).
export async function resetDatabase(prisma) {
  // Emniyet kemeri: yanlışlıkla geliştirme veritabanını boşaltmayalım
  const [{ db }] = await prisma.$queryRaw`SELECT current_database() AS db`;
  if (db !== TEST_DB_NAME) {
    throw new Error(`resetDatabase sadece ${TEST_DB_NAME} üzerinde çalışır, bağlı olunan: ${db}`);
  }

  // CASCADE: merchants'a bağlı tablolar (balances, api_keys, settlements) da boşalır
  await prisma.$executeRaw`TRUNCATE merchants, processed_messages, settlements CASCADE`;
}

// Bakiye satırıyla birlikte bir test kafesi oluşturur, id'sini döner
export async function createMerchant(prisma, { id = 'mer_test', available = 0 } = {}) {
  await prisma.merchant.create({
    data: {
      id,
      name: 'Test Kafe',
      email: `${id}@test.local`,
      balance: { create: { available: BigInt(available) } },
    },
  });
  return id;
}
