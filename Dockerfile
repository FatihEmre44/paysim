# syntax=docker/dockerfile:1
#
# BÜTÜN servisler için TEK imaj tarifi. Hangi servisin imajı olacağını SERVICE belirler:
#
#   docker build --build-arg SERVICE=payment-service -t paymentsim/payment-service .
#
# (Normalde bunu elle çalıştırmazsın; docker-compose.yml her servis için kendisi yapar.)
#
# Monorepo olduğu için servis tek başına kurulamaz: packages/* altındaki ortak paketlere
# (logger, http, events, kafka) ihtiyacı var. Bu yüzden build, repo kökünden yapılır.

# 1) Temel: Node 24, Debian'ın küçük sürümü ("slim").
#    Alpine (daha küçük) değil: Kafka kütüphanesinin hazır derlenmiş dosyası glibc istiyor, Alpine'de yok.
FROM node:24-slim

# Prisma'nın migration aracı openssl'e ihtiyaç duyuyor. Paket listesini silerek imajı küçültüyoruz.
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

# Bilgisayarındakiyle aynı pnpm sürümü (package.json → packageManager)
RUN npm install -g pnpm@12.26.0

WORKDIR /app

# 2) Hangi servis? (docker-compose.yml'deki build.args'tan gelir)
ARG SERVICE

# 3) Kurulum için gerekenleri kopyala: kök ayarlar + ortak paketler + SADECE bu servis.
#    Diğer servislerin kodu bu imaja girmez.
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json ./
COPY packages ./packages
COPY services/${SERVICE} ./services/${SERVICE}

# 4) Paketleri kur: bu servis + onun ihtiyaç duyduğu ortak paketler.
#    "@paymentsim/x..." → sondaki "..." = "bağımlılıklarıyla birlikte" (logger, kafka vs. de kurulur).
#    (Klasör yoluyla "./services/x..." yazınca ortak paketler kurulmuyor; paket adı şart.)
#    --frozen-lockfile: pnpm-lock.yaml'daki sürümlerin AYNISI kurulur, hiçbir şey güncellenmez.
#    --mount=type=cache: indirilen paketler build'ler arasında saklanır → ikinci build çok daha hızlı.
#    Kurulumun sonunda servisin postinstall'u "prisma generate" çalıştırır (veritabanı kodu üretilir).
RUN --mount=type=cache,id=pnpm-store,target=/pnpm-store \
  pnpm install --frozen-lockfile --store-dir /pnpm-store --filter "@paymentsim/${SERVICE}..."

# 5) Servisin klasöründe, production modunda, root OLMAYAN kullanıcıyla çalış.
#    (Biri servisi ele geçirse bile container'ın içinde yönetici yetkisi olmasın.)
WORKDIR /app/services/${SERVICE}
ENV NODE_ENV=production
USER node

CMD ["node", "src/main.js"]
