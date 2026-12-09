// Prisma CLI'ın ayar dosyası (prisma migrate, prisma generate komutları bunu okur).
// Servisin kendisi bu dosyayı kullanmaz; servis bağlantıyı src/db.js'te kurar.
import { existsSync } from 'node:fs';
import { defineConfig } from 'prisma/config';

// Prisma CLI .env dosyasını kendisi okumaz; varsa biz yüklüyoruz
if (existsSync('.env')) process.loadEnvFile('.env');

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    // `prisma migrate reset` veritabanını sıfırladıktan sonra bunu çalıştırır → kartlar geri gelir
    seed: 'node --env-file-if-exists=.env prisma/seed.js',
  },
  datasource: {
    url: process.env.DATABASE_URL,
  },
});
