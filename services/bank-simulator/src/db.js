import { PrismaClient } from '../generated/prisma/index.js';
import { PrismaPg } from '@prisma/adapter-pg';

/**
 * Veritabanı bağlantısını kurar.
 *
 * Prisma 7'de bağlantıyı bir "adapter" üzerinden veriyoruz:
 * PrismaPg, Node'un standart PostgreSQL sürücüsünü (pg) kullanır.
 *
 * Servis boyunca TEK bir PrismaClient kullanılır — her istekte yenisini açmak
 * veritabanı bağlantılarını hızla tüketir.
 */
export function createPrismaClient(databaseUrl) {
  const adapter = new PrismaPg({ connectionString: databaseUrl });
  return new PrismaClient({ adapter });
}
