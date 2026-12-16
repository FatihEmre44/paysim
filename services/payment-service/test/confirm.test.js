/**
 * confirm: ödemeyi kartla onaylama. Burada korunan en önemli kural:
 *   PARA ASLA İKİ KERE ÇEKİLMEZ (aynı etiket, aynı anda iki istek, cevabı kaybolan banka...)
 *
 * Veritabanı GERÇEK (payment_test), banka SAHTE (helpers/fake-bank.js).
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { createLogger } from '@paymentsim/logger';
import { createIdempotency } from '../src/lib/idempotency.js';
import { createOutboxRepository } from '../src/repositories/outbox.repository.js';
import { createPaymentIntentRepository } from '../src/repositories/payment-intent.repository.js';
import { createPaymentIntentService } from '../src/services/payment-intent.service.js';
import { createFakeBank } from './helpers/fake-bank.js';
import { createTestPrisma, resetDatabase } from './helpers/test-db.js';

const MERCHANT = 'mer_test';
const CARD = { number: '4242424242424242', expMonth: 12, expYear: 2030, cvc: '123' };

describe('confirm', () => {
  let prisma;

  before(() => {
    prisma = createTestPrisma();
  });
  beforeEach(() => resetDatabase(prisma));
  after(() => prisma.$disconnect());

  // container.js'teki bağlamanın aynısı; tek fark: banka sahte, loglar sessiz
  function createService(bank) {
    return createPaymentIntentService({
      paymentIntentRepository: createPaymentIntentRepository(prisma),
      outboxRepository: createOutboxRepository(prisma),
      transaction: (fn) => prisma.$transaction(fn),
      bankClient: bank,
      idempotency: createIdempotency(prisma),
      logger: createLogger({ service: 'payment-test', level: 'silent' }),
    });
  }

  // 42,50 TL'lik bir ödeme oluşturur, id'sini döner
  async function createPayment(service) {
    const { body } = await service.create(MERCHANT, { amount: 4250 }, `create-${Math.random()}`);
    return body.id;
  }

  async function statusOf(id) {
    const row = await prisma.paymentIntent.findUnique({ where: { id } });
    return row.status;
  }

  it('banka onaylarsa → succeeded, outbox’ta 1 mektup', async () => {
    const service = createService(createFakeBank(['approve']));
    const id = await createPayment(service);

    const result = await service.confirm(MERCHANT, id, CARD, 'key-1');

    assert.equal(result.status, 200);
    assert.equal(result.body.status, 'succeeded');

    // Mektup kutuda, henüz gönderilmemiş (postacıyı bekliyor)
    const letters = await prisma.outboxEvent.findMany();
    assert.equal(letters.length, 1);
    assert.equal(letters[0].payload.type, 'PaymentSucceeded');
    assert.equal(letters[0].payload.payload.amount, 4250);
    assert.equal(letters[0].publishedAt, null);
  });

  it('aynı Idempotency-Key ile 2. kez → banka BİR kez sorulur, aynı cevap döner', async () => {
    const bank = createFakeBank(['approve']);
    const service = createService(bank);
    const id = await createPayment(service);

    const first = await service.confirm(MERCHANT, id, CARD, 'key-1');
    const second = await service.confirm(MERCHANT, id, CARD, 'key-1'); // kafe ağ hatası sandı, tekrar yolladı

    assert.equal(bank.calls.length, 1); // para bir kez çekildi
    assert.equal(second.replayed, true);
    assert.deepEqual(second.body, JSON.parse(JSON.stringify(first.body))); // birebir aynı cevap
    assert.equal(await prisma.outboxEvent.count(), 1); // bakiye de bir kez artacak
  });

  it('aynı ödemeye AYNI ANDA iki confirm → banka BİR kez sorulur', async () => {
    const bank = createFakeBank(['approve']);
    const service = createService(bank);
    const id = await createPayment(service);

    // Kafe düğmeye iki kez bastı. Hangisinin kazanacağı belli değil; önemli olan banka sayısı.
    await Promise.allSettled([
      service.confirm(MERCHANT, id, CARD, 'key-1'),
      service.confirm(MERCHANT, id, CARD, 'key-1'),
    ]);

    assert.equal(bank.calls.length, 1);
    assert.equal(await statusOf(id), 'succeeded');
    assert.equal(await prisma.outboxEvent.count(), 1);
  });

  it('banka reddederse → tekrar denenebilir durumda kalır, mektup YOK', async () => {
    const service = createService(createFakeBank(['decline:insufficient_funds']));
    const id = await createPayment(service);

    const result = await service.confirm(MERCHANT, id, CARD, 'key-1');

    assert.equal(result.status, 200); // ret de "tamamlanmış işlem"
    assert.equal(result.body.status, 'requires_payment_method');
    assert.equal(result.body.lastPaymentError.code, 'insufficient_funds');
    assert.equal(await prisma.outboxEvent.count(), 0); // para yok → kafeye mektup yok
  });

  it('bankaya hiç ulaşılamazsa → 502 bank_unavailable, ödeme geri alınır, tekrar denenebilir', async () => {
    const service = createService(createFakeBank(['unavailable', 'approve']));
    const id = await createPayment(service);

    await assert.rejects(service.confirm(MERCHANT, id, CARD, 'key-1'), {
      status: 502,
      code: 'bank_unavailable',
    });
    // Para KESİN çekilmedi → ödeme "processing"te takılı kalmamalı
    assert.equal(await statusOf(id), 'requires_payment_method');

    // Banka düzeldi, kafe yeni etiketle tekrar dener → başarılı
    const retry = await service.confirm(MERCHANT, id, CARD, 'key-2');
    assert.equal(retry.body.status, 'succeeded');
  });

  it('cevap bir kez kaybolursa → AYNI reference ile tekrar sorulur', async () => {
    const bank = createFakeBank(['unknown', 'approve']);
    const service = createService(bank);
    const id = await createPayment(service);

    const result = await service.confirm(MERCHANT, id, CARD, 'key-1');

    assert.equal(result.body.status, 'succeeded');
    assert.equal(bank.calls.length, 2);
    // Aynı reference → banka "bunu zaten çektim" der, ikinci kez çekmez
    assert.equal(bank.calls[0].reference, bank.calls[1].reference);
  });

  it('cevap iki kez kaybolursa → 502 bank_result_unknown, processing’te kalır', async () => {
    const service = createService(createFakeBank(['unknown']));
    const id = await createPayment(service);

    await assert.rejects(service.confirm(MERCHANT, id, CARD, 'key-1'), {
      status: 502,
      code: 'bank_result_unknown',
    });

    // Para çekilmiş OLABİLİR → geri almıyoruz (geri alsak kafe tekrar dener, iki kez çekilebilir).
    // Senin playground'daki 42,50 TL'lik ödemenin başına gelen tam olarak bu.
    assert.equal(await statusOf(id), 'processing');
    assert.equal(await prisma.outboxEvent.count(), 0);
  });

  // ↓ SENİN SIRAN (istersen): güvenlik kuralının testi
  it.todo('kart numarasının tamamı ve CVC veritabanında hiçbir yerde saklanmaz');
});
