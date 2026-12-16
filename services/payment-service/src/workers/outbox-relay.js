/**
 * OUTBOX RELAY (postacı): outbox_events'teki gönderilmemiş mektupları Kafka'ya götürür.
 *
 *   her saniye:
 *     1. gönderilmemiş mektupları oku (published_at = null, en eskiden başla)
 *     2. Kafka'ya gönder
 *     3. Kafka "aldım" deyince → published_at = şimdi
 *
 * "En az bir kez" teslimat (S1 kararı: a): 2. adımdan sonra, 3. adımdan önce servis çökerse
 * mektup tekrar gönderilir. Alıcı (account-service) eventId ile tekrarı ayıklar.
 *
 * Kafka kapalıysa ödeme API'si ÇALIŞMAYA DEVAM EDER: mektuplar kutuda birikir,
 * postacı Kafka gelene kadar tekrar dener. Outbox'ın bütün amacı bu.
 */
import { ensureTopics } from '@paymentsim/kafka';

const BATCH_SIZE = 100;

export function createOutboxRelay({
  kafka,
  outboxRepository,
  topics,
  logger,
  // Bekleme süreleri. Servis varsayılanları kullanır; testler kısaltır (saniyelerce beklemesin diye).
  pollIntervalMs = 1000, // kutu boşsa bir sonraki bakışa kadar
  retryAfterErrorMs = 5000, // hata olunca (Kafka kapalı vb.) tekrar denemeden önce
}) {
  const producer = kafka.producer();
  let connected = false;
  let running = false;
  let timer = null;
  let currentRound = null; // şu an çalışan tur (kapanırken bitmesini bekleriz)

  // Topic'ler yoksa açar (S2 kararı: a), sonra producer'ı bağlar
  async function connect() {
    await ensureTopics(kafka, topics, { logger });
    await producer.connect();
    connected = true;
    logger.info("outbox relay Kafka'ya bağlandı");
  }

  // Bir paket mektubu götürür; kaç tane götürdüğünü döner
  async function publishBatch() {
    const events = await outboxRepository.findUnpublished(BATCH_SIZE);
    if (events.length === 0) return 0;

    // Mektupları topic'e göre grupla (şimdilik hepsi payment.events, ama ileride başkaları da olabilir)
    const byTopic = Map.groupBy(events, (event) => event.topic);

    for (const [topic, group] of byTopic) {
      // send() ancak Kafka mesajları kaydedince biter → ondan SONRA damga vuruyoruz
      await producer.send({
        topic,
        messages: group.map((event) => ({
          key: event.key, // paymentIntentId → aynı ödemenin mesajları aynı partition'a, sırayla
          value: JSON.stringify(event.payload),
        })),
      });
      await outboxRepository.markPublished(group.map((event) => event.id));
    }

    logger.info({ count: events.length }, "outbox: mektuplar Kafka'ya gönderildi");
    return events.length;
  }

  // Bir tur: bağlı değilse bağlan, bir paket götür, sonraki turu planla
  async function round() {
    let delay = pollIntervalMs;
    try {
      if (!connected) await connect();
      const sent = await publishBatch();
      // Paket doluysa kutuda daha mektup var demektir → beklemeden devam et
      if (sent === BATCH_SIZE) delay = 0;
    } catch (err) {
      logger.error({ err: err.message }, 'outbox relay hatası, tekrar denenecek');
      delay = retryAfterErrorMs;
    }

    // setInterval değil: bir tur uzun sürerse ikinci tur onun üstüne binmesin
    if (running) timer = setTimeout(startRound, delay);
  }

  function startRound() {
    currentRound = round();
  }

  return {
    start() {
      running = true;
      startRound();
    },

    // Graceful shutdown: yeni tur başlatma, çalışan turun bitmesini bekle, Kafka'dan ayrıl
    async stop() {
      running = false;
      clearTimeout(timer);
      await currentRound;
      if (connected) await producer.disconnect();
    },
  };
}
