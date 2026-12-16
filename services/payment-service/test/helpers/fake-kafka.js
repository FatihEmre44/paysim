/**
 * SAHTE KAFKA: postacının (outbox relay) kullandığı kadarını taklit eder.
 *
 *   kafka.sent        → Kafka'nın "kaydettim" dediği mesajlar: { topic, key, event }
 *   kafka.setDown(true/false) → Kafka'yı kapat / aç
 *   kafka.failures    → Kafka kapalıyken kaç kez denendi
 *   kafka.connected   → postacı bağlandı mı
 */
export function createFakeKafka() {
  const sent = [];
  let down = false;
  let failures = 0;
  let connected = false;

  // Kafka kapalıysa her işlem hata fırlatır (gerçekte bağlantı hatası olurdu)
  function failIfDown() {
    if (down) {
      failures += 1;
      throw new Error('sahte Kafka: kapalı');
    }
  }

  const producer = {
    async connect() {
      failIfDown();
      connected = true;
    },
    async send({ topic, messages }) {
      failIfDown();
      for (const message of messages) {
        sent.push({ topic, key: message.key, event: JSON.parse(message.value) });
      }
    },
    async disconnect() {},
  };

  const admin = {
    async connect() {
      failIfDown();
    },
    async createTopics() {
      return false; // "topic zaten vardı"
    },
    async disconnect() {},
  };

  return {
    sent,
    get failures() {
      return failures;
    },
    get connected() {
      return connected;
    },
    setDown(value) {
      down = value;
    },
    producer: () => producer,
    admin: () => admin,
  };
}
