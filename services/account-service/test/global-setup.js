/**
 * Bütün testlerden ÖNCE bir kez çalışır (package.json → node --test-global-setup).
 *
 * Test veritabanını hazırlar: yoksa oluşturur, migration'ları uygular.
 * Yeni bir migration eklediğinde test veritabanı da kendiliğinden güncellenir.
 */
import { execSync } from 'node:child_process';
import { testDatabaseUrl } from './helpers/test-db.js';

export function globalSetup() {
  try {
    execSync('pnpm exec prisma migrate deploy', {
      // Prisma'ya test adresini ver (prisma.config.js .env'i okusa da bunu ezmez)
      env: { ...process.env, DATABASE_URL: testDatabaseUrl() },
      stdio: 'pipe', // başarılıysa sessiz kal
    });
  } catch (err) {
    // Başarısızsa Prisma'nın ne dediğini göster (çoğunlukla: Docker/Postgres kapalı)
    throw new Error(`Test veritabanı hazırlanamadı:\n${err.stdout}${err.stderr}`, { cause: err });
  }
}
