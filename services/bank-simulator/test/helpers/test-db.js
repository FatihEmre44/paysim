/**
 * Test veritabanı yardımcıları (account-service'tekiyle aynı mantık).
 *
 * Testler GERÇEK Postgres'e bağlanır ama geliştirme verine (bank_db) DEĞİL,
 * ayrı bir veritabanına (bank_test). Çünkü her testten önce tabloları boşaltıyoruz.
 */
import { createPrismaClient } from '../../src/db.js';

export const TEST_DB_NAME = 'bank_test';

// .env'deki adresi al, sadece veritabanı adını değiştir:
//   postgresql://bank_user:...@localhost:5433/bank_db  →  .../bank_test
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
export async function resetDatabase(prisma) {
  // Emniyet kemeri: yanlışlıkla geliştirme veritabanını boşaltmayalım
  const [{ db }] = await prisma.$queryRaw`SELECT current_database() AS db`;
  if (db !== TEST_DB_NAME) {
    throw new Error(`resetDatabase sadece ${TEST_DB_NAME} üzerinde çalışır, bağlı olunan: ${db}`);
  }

  await prisma.$executeRaw`TRUNCATE cards, authorizations, refunds CASCADE`;
}

// Test kartı oluşturur. Varsayılan: 4242..., 12/2030, CVC 123, limit 100 TL (10000 kuruş)
export async function createCard(
  prisma,
  { number = '4242424242424242', availableLimit = 10000 } = {},
) {
  return prisma.card.create({
    data: {
      id: `card_${number.slice(-4)}`,
      number,
      expMonth: 12,
      expYear: 2030,
      cvc: '123',
      availableLimit: availableLimit === null ? null : BigInt(availableLimit),
    },
  });
}
