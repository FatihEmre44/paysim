import { z } from 'zod';

/**
 * Servisin ihtiyaç duyduğu bütün ortam değişkenleri (.env) burada tanımlanır ve
 * servis AÇILIRKEN bir kez kontrol edilir.
 *
 * Neden? Eksik/yanlış bir ayar varsa servis hemen ve net bir hatayla kapanmalı;
 * yarım saat sonra ilk istekte "undefined" hatasıyla değil. (fail fast)
 */
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  // .env'deki her şey metin ("3001") gelir; coerce onu sayıya (3001) çevirir
  PORT: z.coerce.number().int().positive().default(3002),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  // Varsayılanı YOK: veritabanı adresi olmadan servis açılmamalı
  DATABASE_URL: z.url(),
  // Servisler arası gizli parola (/internal/... endpoint'leri için). Kısa olursa tahmin edilebilir.
  // bank-simulator'ın adresi (confirm'de kart sorgusu için)
  BANK_SERVICE_URL: z.url(),
  INTERNAL_TOKEN: z.string().min(32, 'INTERNAL_TOKEN en az 32 karakter olmalı'),
  // Kafka (Redpanda) adresleri, virgülle ayrılmış: "host1:19092,host2:19092" → ['host1:19092', 'host2:19092']
  KAFKA_BROKERS: z
    .string()
    .default('localhost:19092')
    .transform((value) => value.split(',').map((broker) => broker.trim())),
});

export function loadConfig() {
  const result = envSchema.safeParse(process.env);

  if (!result.success) {
    // Logger'ı burada kullanamıyoruz: logger LOG_LEVEL'a ihtiyaç duyuyor,
    // o da tam şu an kontrol ediliyor. Bu yüzden düz console.error.
    console.error('❌ Geçersiz ortam değişkenleri:');
    console.error(z.prettifyError(result.error));
    process.exit(1); // 1 = "hatayla kapandım"
  }

  return result.data;
}
