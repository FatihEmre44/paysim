import { z } from 'zod';

/**
 * Gateway'in ayarları — account-service'teki config.js ile aynı mantık:
 * servis açılırken bir kez kontrol edilir, hatalıysa servis hiç açılmaz.
 */
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  ACCOUNT_SERVICE_URL: z.url(),
  PAYMENT_SERVICE_URL: z.url(),
  INTERNAL_TOKEN: z.string().min(32, 'INTERNAL_TOKEN en az 32 karakter olmalı'),
  REDIS_URL: z.url(),
  // "API key → merchantId" cevabı Redis'te kaç saniye saklansın?
  // Kısa = iptal edilen key çabuk etkisiz kalır. Uzun = account-service'e daha az istek.
  API_KEY_CACHE_TTL_SECONDS: z.coerce.number().int().positive().default(30),
  // Bir kafe (API key) dakikada en fazla kaç istek atabilir?
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(100),
  // Kayıt endpoint'i API key istemiyor → IP adresine göre, daha sıkı limit
  SIGNUP_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(10),
});

export function loadConfig() {
  const result = envSchema.safeParse(process.env);

  if (!result.success) {
    console.error('❌ Geçersiz ortam değişkenleri:');
    console.error(z.prettifyError(result.error));
    process.exit(1);
  }

  return result.data;
}
