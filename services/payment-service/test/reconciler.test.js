/**
 * RECONCILIATION: takılı ödemeleri bankaya sorup düzelten işçi.
 *
 * Veritabanı GERÇEK (payment_test), banka SAHTE. Turu beklemiyoruz: reconcileOnce()'u
 * doğrudan çağırıyoruz (gerçekte her 20 saniyede bir çağrılıyor).
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { createLogger } from '@paymentsim/logger';
import { createIdempotency } from '../src/lib/idempotency.js';
import { createOutboxRepository } from '../src/repositories/outbox.repository.js';
import { createPaymentIntentRepository } from '../src/repositories/payment-intent.repository.js';
import { createPaymentIntentService } from '../src/services/payment-intent.service.js';
import { createReconciler } from '../src/workers/reconciler.js';
import { createFakeBank } from './helpers/fake-bank.js';
import { createTestPrisma, resetDatabase } from './helpers/test-db.js';

const MERCHANT = 'mer_test';
const SILENT = createLogger({ service: 'payment-test', level: 'silent' });

describe('reconciliation', () => {
  let prisma;

  before(() => {
    prisma = createTestPrisma();
  });
  beforeEach(() => resetDatabase(prisma));
  after(() => prisma.$disconnect());

  // container.js'teki bağlamanın aynısı; tek fark: banka sahte, loglar sessiz
  function createTestReconciler(bank) {
    return createReconciler({
      paymentIntentRepository: createPaymentIntentRepository(prisma),
      outboxRepository: createOutboxRepository(prisma),
      transaction: (fn) => prisma.$transaction(fn),
      bankClient: bank,
      logger: SILENT,
    });
  }

  // Takılı bir ödeme: ödeme "processing", denemesi "pending" ve `ageMs` önce oluşturulmuş
  // (confirm sırasında bankanın cevabı kaybolmuş gibi)
  let counter = 0;
  async function createStuckPayment({ ageMs = 60_000 } = {}) {
    counter++;
    const createdAt = new Date(Date.now() - ageMs);
    const paymentIntentId = `pi_takili_${counter}`;
    const attemptId = `att_takili_${counter}`;

    await prisma.paymentIntent.create({
      data: {
        id: paymentIntentId,
        merchantId: MERCHANT,
        amount: 4250n,
        status: 'processing',
        attempts: {
          create: { id: attemptId, cardBrand: 'visa', cardLast4: '4242', createdAt },
        },
      },
    });
    return { paymentIntentId, attemptId };
  }

  async function intentOf(id) {
    return prisma.paymentIntent.findUnique({ where: { id } });
  }
  async function attemptOf(id) {
    return prisma.paymentAttempt.findUnique({ where: { id } });
  }

  it('banka "onaylandı" derse → ödeme succeeded + outbox’ta 1 mektup', async () => {
    const { paymentIntentId, attemptId } = await createStuckPayment();
    const bank = createFakeBank(['approve']);

    const settled = await createTestReconciler(bank).reconcileOnce();

    assert.equal(settled, 1);
    assert.deepEqual(bank.calls, [{ reference: attemptId, last4: '4242', amount: 4250 }]);
    assert.equal((await intentOf(paymentIntentId)).status, 'succeeded');

    const attempt = await attemptOf(attemptId);
    assert.equal(attempt.status, 'succeeded');
    assert.equal(attempt.bankAuthorizationId, 'auth_test_1');

    const letters = await prisma.outboxEvent.findMany();
    assert.equal(letters.length, 1);
    assert.equal(letters[0].payload.type, 'PaymentSucceeded');
    assert.deepEqual(letters[0].payload.payload, {
      paymentIntentId,
      merchantId: MERCHANT,
      amount: 4250,
      currency: 'TRY',
    });
  });

  it('banka "reddedildi" derse → kafe aynı ödemeyi tekrar deneyebilir, mektup yok', async () => {
    const { paymentIntentId, attemptId } = await createStuckPayment();

    await createTestReconciler(createFakeBank(['decline:expired_attempt_time'])).reconcileOnce();

    const intent = await intentOf(paymentIntentId);
    assert.equal(intent.status, 'requires_payment_method');
    assert.equal(intent.lastPaymentErrorCode, 'expired_attempt_time');
    assert.equal((await attemptOf(attemptId)).status, 'failed');
    assert.equal(await prisma.outboxEvent.count(), 0, 'para çekilmedi → bakiye mektubu yok');

    // Kafe tekrar deniyor (yeni deneme, yeni reference) → bu sefer onaylanıyor
    const service = createPaymentIntentService({
      paymentIntentRepository: createPaymentIntentRepository(prisma),
      outboxRepository: createOutboxRepository(prisma),
      transaction: (fn) => prisma.$transaction(fn),
      bankClient: createFakeBank(['approve']),
      idempotency: createIdempotency(prisma),
      logger: SILENT,
    });
    const card = { number: '4242424242424242', expMonth: 12, expYear: 2030, cvc: '123' };
    const retry = await service.confirm(MERCHANT, paymentIntentId, card, 'tekrar-1');
    assert.equal(retry.body.status, 'succeeded');
  });

  it('YENİ denemeye dokunmaz (40 saniye dolmadan bankaya sorulmaz)', async () => {
    const { paymentIntentId } = await createStuckPayment({ ageMs: 10_000 });
    const bank = createFakeBank(['approve']);

    const settled = await createTestReconciler(bank).reconcileOnce();

    assert.equal(settled, 0);
    assert.equal(bank.calls.length, 0, 'bankaya hiç sorulmamalı');
    assert.equal((await intentOf(paymentIntentId)).status, 'processing');
  });

  it('banka cevap vermezse hiçbir şey değişmez, sonraki turda düzelir', async () => {
    const first = await createStuckPayment();
    const second = await createStuckPayment();

    // 1. tur: banka kapalı
    const downBank = createFakeBank(['unavailable']);
    assert.equal(await createTestReconciler(downBank).reconcileOnce(), 0);
    assert.equal(downBank.calls.length, 1, 'banka kapalıyken kalanlar boşuna sorulmamalı');
    assert.equal((await intentOf(first.paymentIntentId)).status, 'processing');
    assert.equal((await attemptOf(first.attemptId)).status, 'pending');

    // 2. tur: banka geri geldi → ikisi de düzelir
    assert.equal(await createTestReconciler(createFakeBank(['approve'])).reconcileOnce(), 2);
    assert.equal((await intentOf(first.paymentIntentId)).status, 'succeeded');
    assert.equal((await intentOf(second.paymentIntentId)).status, 'succeeded');
  });

  it('iki kopya aynı ödemeyi AYNI ANDA düzeltirse sadece 1 mektup yazılır', async () => {
    const { paymentIntentId } = await createStuckPayment();

    // Bankanın iki soruya da cevap vermesini, ikisi de sorana kadar bekletiyoruz.
    // Böylece A ve B kesinlikle aynı denemeyi bulmuş ve "onaylandı" cevabını almış olur.
    let release;
    const bothAsked = new Promise((resolve) => (release = resolve));
    let asked = 0;
    const bank = {
      async resolve() {
        asked++;
        if (asked === 2) release();
        await bothAsked;
        return { approved: true, authorizationId: 'auth_ortak' };
      },
    };

    const [a, b] = await Promise.all([
      createTestReconciler(bank).reconcileOnce(),
      createTestReconciler(bank).reconcileOnce(),
    ]);

    assert.equal(a + b, 1, 'sadece bir kopya düzeltmiş sayılmalı');
    assert.equal(
      await prisma.outboxEvent.count(),
      1,
      'iki mektup = kafenin bakiyesi iki kez artar',
    );
    assert.equal((await intentOf(paymentIntentId)).status, 'succeeded');
  });
});
