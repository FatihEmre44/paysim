import { paymentEventSchema, Topics } from '@paymentsim/events';
import { ensureTopics } from '@paymentsim/kafka';

/**
 * CONSUMER: payment.events topic'indeki mektupları alır, kafenin bakiyesini artırır.
 *
 *   her mektup için:
 *     1. JSON + Zod kontrolü → bozuksa: bozuk mektup kutusuna (dead-letter) at, devam et
 *     2. balanceService.applyPaymentSucceeded → TEK transaction: inbox kaydı + bakiye artışı
 *          'duplicate'          → zaten işlenmiş (en az bir kez teslimat), atla
 *          'merchant_not_found' → bozuk mektup kutusuna at (S2 kararı: a)
 *     3. Beklenmeyen hata (veritabanı kapalı vs.) → 5 sn bekle, hata fırlat
 *        → kütüphane AYNI mektubu tekrar verir. Mektup asla atlanmaz.
 *
 * Kafka'ya "bu mektubu işledim" (offset) ancak 2. adım BAŞARIYLA bitince kaydedilir.
 * Servis arada çökerse mektup tekrar gelir → inbox onu 'duplicate' diye ayıklar.
 */
const GROUP_ID = 'account-service';
const RETRY_AFTER_ERROR_MS = 5000;

export function createPaymentEventsConsumer({ kafka, balanceService, logger }) {
  const consumer = kafka.consumer({
    kafkaJS: {
      groupId: GROUP_ID,
      // Grup ilk kez açılıyorsa topic'in EN BAŞINDAN oku (servis yokken gelen mektuplar kaçmasın)
      fromBeginning: true,
    },
  });
  const deadLetterProducer = kafka.producer();
  let running = false;
  let connected = false;
  let timer = null;

  // Mektubu olduğu gibi bozuk mektup kutusuna koyar; nedenini başlığa (header) yazar
  async function sendToDeadLetter(message, reason, details) {
    await deadLetterProducer.send({
      topic: Topics.PAYMENT_EVENTS_DLQ,
      messages: [
        {
          key: message.key,
          value: message.value,
          headers: { reason, 'original-topic': Topics.PAYMENT_EVENTS },
        },
      ],
    });
    logger.error(
      { reason, details, key: message.key?.toString() },
      'mektup işlenemedi, bozuk mektup kutusuna atıldı',
    );
  }

  async function handleMessage(message) {
    // 1) Sözleşmeye uyuyor mu? (JSON değilse ya da Zod şemasına uymuyorsa bozuk)
    let event;
    try {
      event = paymentEventSchema.parse(JSON.parse(message.value.toString()));
    } catch (err) {
      return sendToDeadLetter(message, 'invalid_message', err.message);
    }

    // 2) Türe göre işle. (Şimdilik tek tür var; yeni tür eklenince buraya bir case gelir.)
    switch (event.type) {
      case 'PaymentSucceeded': {
        const result = await balanceService.applyPaymentSucceeded(event);
        if (result === 'merchant_not_found') {
          return sendToDeadLetter(message, 'merchant_not_found', event.payload.merchantId);
        }
        logger.info(
          {
            eventId: event.eventId,
            merchantId: event.payload.merchantId,
            amount: event.payload.amount,
            result,
          },
          result === 'duplicate' ? 'mektup zaten işlenmiş, atlandı' : 'bakiye artırıldı',
        );
        return;
      }
    }
  }

  async function connect() {
    await ensureTopics(kafka, [Topics.PAYMENT_EVENTS, Topics.PAYMENT_EVENTS_DLQ], { logger });
    await deadLetterProducer.connect();
    await consumer.connect();
    await consumer.subscribe({ topics: [Topics.PAYMENT_EVENTS] });

    await consumer.run({
      eachMessage: async ({ message }) => {
        try {
          await handleMessage(message);
        } catch (err) {
          // Geçici bir sorun olabilir (veritabanı kapalı vs.). Hemen fırlatırsak kütüphane
          // mektubu ANINDA tekrar verir → saniyede binlerce deneme. Önce biraz bekle.
          logger.error({ err: err.message }, 'mektup işlenirken hata, tekrar denenecek');
          await new Promise((resolve) => setTimeout(resolve, RETRY_AFTER_ERROR_MS));
          throw err; // → aynı mektup tekrar gelir
        }
      },
    });

    connected = true;
    logger.info(`Kafka'ya bağlandı, ${Topics.PAYMENT_EVENTS} dinleniyor`);
  }

  // Kafka kapalıysa API (bakiye okuma vs.) çalışmaya devam eder; bağlanana kadar tekrar dene
  async function connectWithRetry() {
    try {
      await connect();
    } catch (err) {
      logger.error({ err: err.message }, "Kafka'ya bağlanılamadı, tekrar denenecek");
      if (running) timer = setTimeout(connectWithRetry, RETRY_AFTER_ERROR_MS);
    }
  }

  return {
    start() {
      running = true;
      connectWithRetry();
    },

    // Graceful shutdown: consumer elindeki mektubu bitirir, gruptan ayrılır
    async stop() {
      running = false;
      clearTimeout(timer);
      if (connected) {
        await consumer.disconnect();
        await deadLetterProducer.disconnect();
      }
    },
  };
}
