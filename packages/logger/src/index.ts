import { pino, type Logger } from 'pino';

export type { Logger };

export interface CreateLoggerOptions {
  /** Logun hangi servisten geldiği. Her log satırına `service` alanı olarak eklenir. */
  service: string;
  /** Varsayılan: LOG_LEVEL ortam değişkeni, o da yoksa 'info'. */
  level?: string;
}

/**
 * Servis için bir logger oluşturur.
 *
 * Geliştirmede (NODE_ENV !== 'production'): renkli, okunaklı çıktı (pino-pretty)
 *   10:15:02 INFO (account): bakiye artırıldı  merchantId: "mer_42"
 *
 * Production'da: her satır tek bir JSON objesi (log toplama araçları bunu okur)
 *   {"level":30,"time":...,"service":"account","merchantId":"mer_42","msg":"bakiye artırıldı"}
 */
export function createLogger({ service, level }: CreateLoggerOptions): Logger {
  const isProduction = process.env.NODE_ENV === 'production';

  return pino({
    level: level ?? process.env.LOG_LEVEL ?? 'info',
    base: { service },
    // Kazara loglanırsa bu alanların değeri "[REDACTED]" olarak yazılır.
    // Ödeme sisteminde kart numarası, CVV veya API key ASLA loga düşmemeli.
    redact: {
      paths: ['*.cardNumber', '*.cvv', '*.apiKey', 'req.headers.authorization'],
      censor: '[REDACTED]',
    },
    transport: isProduction
      ? undefined
      : {
          target: 'pino-pretty',
          options: { colorize: true, translateTime: 'HH:MM:ss', ignore: 'pid,hostname' },
        },
  });
}
