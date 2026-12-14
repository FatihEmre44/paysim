import { KafkaJS } from '@confluentinc/kafka-javascript';

/**
 * Kafka (Redpanda) bağlantı nesnesini oluşturur.
 * Bundan producer (mesaj gönderen) ve admin (topic açan) üretilir.
 *
 *   const kafka = createKafka({ brokers: ['localhost:19092'], clientId: 'payment-service', logger });
 *   const producer = kafka.producer();
 */
export function createKafka({ brokers, clientId, logger }) {
  return new KafkaJS.Kafka({
    kafkaJS: { brokers, clientId, logger: toKafkaLogger(logger) },
  });
}

/**
 * Kütüphane kendi loglarını console'a basıyor. Bunları bizim pino logger'ımıza yönlendiriyoruz,
 * böylece bütün loglar aynı formatta ve aynı yerde olur.
 *
 * Kütüphanenin beklediği şekil: info/warn/error/debug(message, extra) + namespace + setLogLevel
 * Pino'nun şekli:               info(extra, message)  → sıra ters, o yüzden çeviriyoruz
 */
function toKafkaLogger(logger) {
  const log = logger.child({ component: 'kafka' });

  const adapter = {
    debug: (message, extra) => log.debug(extra ?? {}, message),
    info: (message, extra) => log.info(extra ?? {}, message),
    warn: (message, extra) => log.warn(extra ?? {}, message),
    error: (message, extra) => log.error(extra ?? {}, message),
    // Seviye ayarını pino'nun LOG_LEVEL'ı yönetiyor; kütüphanenin isteklerini yok sayıyoruz
    namespace: () => adapter,
    setLogLevel: () => {},
  };

  return adapter;
}
