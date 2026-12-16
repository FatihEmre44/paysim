/**
 * OUTBOX RELAY (postacı): kutudaki mektuplar Kafka'ya gidiyor mu, Kafka kapalıyken bekliyor mu,
 * "gönderdi ama damgalayamadı" durumunda mektubu KAYBETMEDEN tekrar gönderiyor mu?
 *
 * Veritabanı GERÇEK (payment_test), Kafka SAHTE (helpers/fake-kafka.js).
 */
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { createPaymentSucceeded, Topics } from '@paymentsim/events';
import { createLogger } from '@paymentsim/logger';
import { createOutboxRepository } from '../src/repositories/outbox.repository.js';
import { createOutboxRelay } from '../src/workers/outbox-relay.js';
import { createFakeKafka } from './helpers/fake-kafka.js';
import { createTestPrisma, resetDatabase } from './helpers/test-db.js';
import { waitFor } from './helpers/wait-for.js';

describe('outbox relay', () => {
  let prisma;
  let outboxRepository;
  let relay;

  before(() => {
    prisma = createTestPrisma();
    outboxRepository = createOutboxRepository(prisma);
  });
  beforeEach(() => resetDatabase(prisma));
  // Her testten sonra postacıyı durdur (yoksa bir sonraki testin kutusuna karışır)
  afterEach(() => relay?.stop());
  after(() => prisma.$disconnect());

  function startRelay(kafka, repository = outboxRepository) {
    relay = createOutboxRelay({
      kafka,
      outboxRepository: repository,
      topics: [Topics.PAYMENT_EVENTS],
      logger: createLogger({ service: 'payment-test', level: 'silent' }),
      pollIntervalMs: 10, // gerçekte 1 sn
      retryAfterErrorMs: 10, // gerçekte 5 sn
    });
    relay.start();
  }

  // Kutuya bir "ödeme başarılı" mektubu atar (ödeme servisinin yaptığı gibi), mektubu döner
  async function dropLetter(paymentIntentId) {
    const event = createPaymentSucceeded({
      paymentIntentId,
      merchantId: 'mer_test',
      amount: 4250,
      currency: 'TRY',
    });
    await outboxRepository.add({ topic: Topics.PAYMENT_EVENTS, key: paymentIntentId, event });
    return event;
  }

  const unpublishedCount = () => prisma.outboxEvent.count({ where: { publishedAt: null } });

  it('kutudaki mektuplar Kafka’ya gider ve damgalanır', async () => {
    const kafka = createFakeKafka();
    const letter1 = await dropLetter('pi_1');
    const letter2 = await dropLetter('pi_2');

    startRelay(kafka);
    await waitFor(async () => (await unpublishedCount()) === 0, { what: 'damga' });

    assert.equal(kafka.sent.length, 2);
    assert.deepEqual(
      kafka.sent.map((m) => m.event.eventId),
      [letter1.eventId, letter2.eventId], // en eski mektup önce
    );
    assert.equal(kafka.sent[0].key, 'pi_1'); // key = ödeme ID'si → aynı ödemenin mektupları sırayla
  });

  it('Kafka kapalıyken mektup kutuda BEKLER, açılınca gider', async () => {
    const kafka = createFakeKafka();
    kafka.setDown(true);
    await dropLetter('pi_1');

    startRelay(kafka);
    // Postacı birkaç kez denesin ve başarısız olsun
    await waitFor(() => kafka.failures >= 3, { what: 'Kafka kapalıyken deneme' });

    assert.equal(kafka.sent.length, 0);
    assert.equal(await unpublishedCount(), 1); // mektup kaybolmadı, kutuda duruyor

    kafka.setDown(false); // Kafka geri geldi
    await waitFor(async () => (await unpublishedCount()) === 0, { what: 'damga' });
    assert.equal(kafka.sent.length, 1);
  });

  it('Kafka bağlandıktan SONRA çökerse → mektup damgalanmaz, kutuda bekler', async () => {
    // Bir öncekinden farkı: postacı bağlı, mektubu göndermeye çalışırken Kafka gidiyor.
    // Sıra "önce damga, sonra Kafka" olsaydı mektup burada damgalanıp KAYBOLURDU.
    const kafka = createFakeKafka();
    startRelay(kafka);
    await waitFor(() => kafka.connected, { what: 'bağlantı' });

    kafka.setDown(true);
    await dropLetter('pi_1');
    await waitFor(() => kafka.failures >= 3, { what: 'gönderme denemesi' });

    assert.equal(await unpublishedCount(), 1); // damgasız → kaybolmadı

    kafka.setDown(false);
    await waitFor(async () => (await unpublishedCount()) === 0, { what: 'damga' });
    assert.equal(kafka.sent.length, 1);
  });

  it('gönderdi ama damgalayamadan çöktü → mektubu TEKRAR gönderir (kaybetmez)', async () => {
    const kafka = createFakeKafka();
    const letter = await dropLetter('pi_1');

    // Gerçek repository'yi sar: ilk damga denemesi hata versin (veritabanı koptu / servis çöktü)
    let stampFailed = false;
    const crashingRepository = {
      ...outboxRepository,
      async markPublished(ids) {
        if (!stampFailed) {
          stampFailed = true;
          throw new Error('sahte çökme: damga vurulamadı');
        }
        return outboxRepository.markPublished(ids);
      },
    };

    startRelay(kafka, crashingRepository);
    await waitFor(async () => (await unpublishedCount()) === 0, { what: 'damga' });

    // Kafka aynı mektubu İKİ kez aldı. "Tekrar mı, kayıp mı? Her zaman tekrar."
    // İkincisini account-service'in inbox'ı eventId'den tanıyıp atlayacak (onun testi orada).
    assert.equal(kafka.sent.length, 2);
    assert.equal(kafka.sent[0].event.eventId, letter.eventId);
    assert.equal(kafka.sent[1].event.eventId, letter.eventId);
  });
});
