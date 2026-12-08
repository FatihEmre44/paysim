#!/bin/sh
# Postgres container'ı İLK KEZ açıldığında (veri klasörü boşken) bir kez çalışır.
# Her servis için ayrı bir veritabanı + o veritabanına sahip ayrı bir kullanıcı oluşturur.
#
# Sonuç:
#   payment_user  → sadece payment_db'ye bağlanabilir
#   account_user  → sadece account_db'ye bağlanabilir
#   bank_user     → sadece bank_db'ye bağlanabilir
set -eu

create_service_db() {
  db="$1"
  user="$2"
  password="$3"

  echo "→ $db veritabanı ve $user kullanıcısı oluşturuluyor"

  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres <<EOSQL
-- CREATEDB: Prisma 'migrate dev' geçici bir "shadow" veritabanı açtığı için gerekli (sadece geliştirme)
CREATE USER $user WITH PASSWORD '$password' CREATEDB;
CREATE DATABASE $db OWNER $user;

-- Varsayılan olarak her kullanıcı her veritabanına bağlanabilir. Bunu kapatıyoruz:
REVOKE CONNECT ON DATABASE $db FROM PUBLIC;
GRANT CONNECT ON DATABASE $db TO $user;
EOSQL
}

create_service_db payment_db payment_user "$PAYMENT_DB_PASSWORD"
create_service_db account_db account_user "$ACCOUNT_DB_PASSWORD"
create_service_db bank_db    bank_user    "$BANK_DB_PASSWORD"

echo "✓ Servis veritabanları hazır"
