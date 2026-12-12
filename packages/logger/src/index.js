import { pino } from 'pino';

/**
 * Servis için bir logger oluşturur.
 *
 *   const logger = createLogger({ service: 'account' });
 *   logger.info({ merchantId: 'mer_42' }, 'bakiye artırıldı');
 *
 * service → her log satırına eklenir; hangi servisten geldiği belli olur
 * level   → bu seviyenin altındaki loglar basılmaz (debug < info < warn < error)
 *
 * Geliştirmede: renkli, okunaklı çıktı (pino-pretty)
 *   [10:15:02] INFO: bakiye artırıldı
 *       service: "account"
 *       merchantId: "mer_42"
 *
 * Production'da: her satır tek bir JSON objesi (log toplama araçları bunu okur)
 *   {"level":30,"time":...,"service":"account","merchantId":"mer_42","msg":"bakiye artırıldı"}
 */
export function createLogger({ service, level }) {
  const isProduction = process.env.NODE_ENV === 'production';

  return pino({
    level: level ?? process.env.LOG_LEVEL ?? 'info',
    base: { service },

    // Kazara loglanırsa bu alanların değeri "[REDACTED]" olarak yazılır.
    // Ödeme sisteminde kart numarası, CVV veya API key ASLA loga düşmemeli.
    // Not: '*.cardNumber' sadece bir seviye derindeki alanı yakalar — bu bir yedek önlem,
    // asıl kural kart verisini hiç loglamamak.
    redact: {
      paths: [
        '*.cardNumber',
        '*.cvv',
        '*.cvc',
        // confirm isteğindeki { card: { number, cvc } }
        '*.card.number',
        '*.card.cvc',
        '*.apiKey',
        'req.headers.authorization',
        // express.json() hataları ham istek gövdesini err.body'de taşır
        'err.body',
      ],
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
