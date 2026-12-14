import { KafkaJS } from '@confluentinc/kafka-javascript';

/**
 * Bütün servislerin ortak Kafka (Redpanda) kodu. Sadece ALTYAPI burada durur
 * (bağlantı, log, topic açma); iş mantığı her servisin kendisinde kalır.
 *
 *   const kafka = createKafka({ brokers: ['localhost:19092'], clientId: 'payment-service', logger });
 *   const producer = kafka.producer();
 *   const consumer = kafka.consumer({ kafkaJS: { groupId: 'account-service' } });
 */
export function createKafka({ brokers, clientId, logger }) {
  return new KafkaJS.Kafka({
    kafkaJS: { brokers, clientId, logger: toKafkaLogger(logger) },
  });
}

/**
 * Topic'ler yoksa açar; varsa dokunmaz. Servisler açılırken çağırır.
 * Kafka'ya ulaşılamazsa hata fırlatır (çağıran tekrar dener).
 */
export async function ensureTopics(kafka, topics, { partitions = 3, logger } = {}) {
  const admin = kafka.admin();
  await admin.connect();
  try {
    const created = await admin.createTopics({
      topics: topics.map((topic) => ({ topic, numPartitions: partitions })),
    });
    if (created) logger?.info({ topics }, "Kafka topic'leri oluşturuldu");
  } finally {
    await admin.disconnect();
  }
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
