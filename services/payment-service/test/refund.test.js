/**
 * İade (refund). Korunan kurallar:
 *   - İadelerin toplamı ödemeyi AŞAMAZ (aynı anda gelseler bile)
 *   - Banka kapalıysa iade kaybolmaz; tekrar AYNI refundId ile gönderilir (iki kez iade olmaz)
 *   - Banka kesin reddederse ayrılan pay geri bırakılır (telafi)
 *   - "Bakiyeden düş" mektubu sadece banka iadeyi YAPINCA, bir kez yazılır
 *
 * Veritabanı GERÇEK (payment_test), banka SAHTE.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { paymentRefundedSchema } from '@paymentsim/events';
import { createLogger } from '@paymentsim/logger';
import { createIdempotency } from '../src/lib/idempotency.js';
import { createOutboxRepository } from '../src/repositories/outbox.repository.js';
import { createPaymentIntentRepository } from '../src/repositories/payment-intent.repository.js';
import { createRefundRepository } from '../src/repositories/refund.repository.js';
import { createRefundService } from '../src/services/refund.service.js';
import { createRefundSender } from '../src/workers/refund-sender.js';
import { createFakeBank } from './helpers/fake-bank.js';
import { createTestPrisma, resetDatabase } from './helpers/test-db.js';

const MERCHANT = 'mer_test';
const PAYMENT = 'pi_1';
const SILENT = createLogger({ service: 'payment-test', level: 'silent' });

describe('refund', () => {
  let prisma;

  before(() => {
    prisma = createTestPrisma();
  });
  beforeEach(async () => {
    await resetDatabase(prisma);
    await createPayment();
  });
  after(() => prisma.$disconnect());

  // container.js'teki bağlamanın aynısı; tek fark: banka sahte, loglar sessiz
  function setup(bank) {
    const refundRepository = createRefundRepository(prisma);
    const refundSender = createRefundSender({
      refundRepository,
      outboxRepository: createOutboxRepository(prisma),
      transaction: (fn) => prisma.$transaction(fn),
      bankClient: bank,
      logger: SILENT,
    });
    const service = createRefundService({
      refundRepository,
      paymentIntentRepository: createPaymentIntentRepository(prisma),
      refundSender,
      idempotency: createIdempotency(prisma),
      logger: SILENT,
    });
    return { service, refundSender };
  }

  // Çekilmiş, 100 TL'lik ödeme
  async function createPayment(overrides = {}) {
    await prisma.paymentIntent.create({
      data: {
        id: PAYMENT,
        merchantId: MERCHANT,
        amount: 10000n,
        status: 'succeeded',
        attempts: {
          create: { id: 'att_1', cardBrand: 'visa', cardLast4: '4242', status: 'succeeded' },
        },
        ...overrides,
      },
    });
  }

  let keyCounter = 0;
  function refund(service, amount, key = `key-${++keyCounter}`) {
    return service.create(MERCHANT, { paymentIntentId: PAYMENT, amount }, key);
  }

  const intent = () => prisma.paymentIntent.findUnique({ where: { id: PAYMENT } });
  const letters = () => prisma.outboxEvent.findMany();

  it('kısmi iade → succeeded, ödeme succeeded kalır, sözleşmeye uygun 1 mektup', async () => {
    const bank = createFakeBank(['approve']);
    const { service } = setup(bank);

    const result = await refund(service, 3000);

    assert.equal(result.status, 201);
    assert.equal(result.body.status, 'succeeded');
    assert.deepEqual(bank.calls, [
      { action: 'refund', reference: 'att_1', refundId: result.body.id, amount: 3000 },
    ]);
    assert.equal((await intent()).status, 'succeeded');
    assert.equal((await intent()).amountRefunded, 3000n);

    const [letter, ...others] = await letters();
    assert.equal(others.length, 0);
    assert.equal(letter.key, PAYMENT);
    const { payload } = paymentRefundedSchema.parse(letter.payload);
    assert.deepEqual(payload, {
      refundId: result.body.id,
      paymentIntentId: PAYMENT,
      merchantId: MERCHANT,
      amount: 3000, // ödemenin tamamı (10000) DEĞİL
      currency: 'TRY',
    });
  });

  it('tutar yazılmazsa KALANIN tamamı iade edilir', async () => {
    const { service } = setup(createFakeBank(['approve']));
    await refund(service, 3000);

    const result = await refund(service, undefined);

    assert.equal(result.body.amount, 7000);
    assert.equal((await intent()).amountRefunded, 10000n);
    await assert.rejects(refund(service, undefined), { code: 'refund_amount_exceeds_remaining' });
  });

  it('kalanı aşan iade → 409, bankaya gidilmez, iz bırakmaz', async () => {
    const bank = createFakeBank(['approve']);
    const { service } = setup(bank);
    await refund(service, 3000);

    await assert.rejects(refund(service, 7001), {
      status: 409,
      code: 'refund_amount_exceeds_remaining',
    });

    assert.equal(bank.calls.length, 1);
    assert.equal(await prisma.refund.count(), 1);
    assert.equal((await intent()).amountRefunded, 3000n);
  });

  it('iki FARKLI iade aynı anda, toplamı aşıyor → sadece biri geçer', async () => {
    for (let i = 0; i < 5; i++) {
      await resetDatabase(prisma);
      await createPayment();
      const { service } = setup(createFakeBank(['approve']));

      const results = await Promise.allSettled([refund(service, 6000), refund(service, 6000)]);

      const loser = results.filter((r) => r.status === 'rejected');
      assert.equal(loser.length, 1);
      assert.equal(loser[0].reason.code, 'refund_amount_exceeds_remaining');
      assert.equal((await intent()).amountRefunded, 6000n);
    }
  });

  it('koşul veritabanında: ödeme okunduktan sonra başka iade araya girerse yine 409', async () => {
    const { service } = setup(createFakeBank(['approve']));
    await refund(service, 6000);
    const staleRead = { ...(await intent()), amountRefunded: 0n };
    const staleService = createRefundService({
      refundRepository: createRefundRepository(prisma),
      paymentIntentRepository: { findForMerchant: async () => staleRead }, // eski bilgi
      refundSender: { sendNow: async () => {} },
      idempotency: createIdempotency(prisma),
      logger: SILENT,
    });

    await assert.rejects(refund(staleService, 6000), { code: 'refund_amount_exceeds_remaining' });
    assert.equal((await intent()).amountRefunded, 6000n);
  });

  it('aynı Idempotency-Key ile tekrar → yeni iade açılmaz', async () => {
    const bank = createFakeBank(['approve']);
    const { service } = setup(bank);

    const first = await refund(service, 3000, 'ayni');
    const again = await refund(service, 3000, 'ayni');

    assert.equal(again.replayed, true);
    assert.deepEqual(again.body, first.body);
    assert.equal(bank.calls.length, 1);
    assert.equal((await letters()).length, 1);
  });

  it('aynı Idempotency-Key AYNI ANDA, tam iade → ikisi de aynı iadeyi görür (409 değil)', async () => {
    for (let i = 0; i < 5; i++) {
      await resetDatabase(prisma);
      await createPayment();
      const { service } = setup(createFakeBank(['approve']));

      const [a, b] = await Promise.all([
        refund(service, 10000, 'ayni'),
        refund(service, 10000, 'ayni'),
      ]);

      assert.equal(a.body.id, b.body.id);
      assert.equal(await prisma.refund.count(), 1);
      assert.equal((await letters()).length, 1);
    }
  });

  for (const failure of ['unavailable', 'unknown']) {
    it(`banka cevap vermezse (${failure}) → pending; işçi AYNI refundId ile tekrar dener`, async () => {
      const bank = createFakeBank([failure, 'approve']);
      const { service, refundSender } = setup(bank);

      const result = await refund(service, 3000);
      assert.equal(result.body.status, 'pending');
      assert.equal((await intent()).amountRefunded, 3000n, 'pay ayrılmış kalmalı');
      assert.equal((await letters()).length, 0, 'banka yapmadan bakiye düşmez');

      assert.equal(await refundSender.sendOnce(), 1);

      assert.equal((await service.get(MERCHANT, result.body.id)).status, 'succeeded');
      assert.equal(bank.calls[0].refundId, bank.calls[1].refundId);
      assert.equal((await letters()).length, 1);
    });
  }

  it('banka KESİN reddederse → failed, pay geri bırakılır, mektup yok, tekrar iade edilebilir', async () => {
    const { service, refundSender } = setup(createFakeBank(['decline:card_closed', 'approve']));

    const result = await refund(service, 10000);

    assert.equal(result.body.status, 'failed');
    assert.equal(result.body.failureCode, 'card_closed');
    assert.equal((await intent()).amountRefunded, 0n);
    assert.equal((await letters()).length, 0);
    assert.equal(await refundSender.sendOnce(), 0, 'kesin ret tekrar denenmez');

    assert.equal((await refund(service, 10000)).body.status, 'succeeded');
  });

  for (const [answer, reserved, letterCount] of [
    ['approve', 3000n, 1],
    ['decline:card_closed', 0n, 0],
  ]) {
    it(`iki işçi aynı iadeyi AYNI ANDA sonuçlandırırsa (${answer}) etkisi bir kez`, async () => {
      const { service } = setup(createFakeBank(['unavailable']));
      await refund(service, 3000);

      // İki işçi de bankadan cevabı alana kadar bekler, sonra birlikte yazmaya çalışırlar
      const bank = createFakeBank([answer]);
      let waiting = 0;
      let open;
      const bothArrived = new Promise((resolve) => (open = resolve));
      const barrierBank = {
        async refund(request) {
          const response = await bank.refund(request);
          if (++waiting === 2) open();
          await bothArrived;
          return response;
        },
      };
      await Promise.all([
        setup(barrierBank).refundSender.sendOnce(),
        setup(barrierBank).refundSender.sendOnce(),
      ]);

      assert.equal((await letters()).length, letterCount);
      assert.equal((await intent()).amountRefunded, reserved);
    });
  }

  it('capture bankaya henüz iletilmediyse iade bekler (yoksa banka kalıcı reddederdi)', async () => {
    const bank = createFakeBank(['approve']);
    const { service, refundSender } = setup(bank);
    await prisma.paymentIntent.update({
      where: { id: PAYMENT },
      data: { pendingBankAction: 'capture' },
    });

    const result = await refund(service, 3000);
    await refundSender.sendOnce();
    assert.equal(result.body.status, 'pending');
    assert.equal(bank.calls.length, 0, 'bankaya gidilmemeli');

    // bank-sync capture'ı iletti → iade artık gidebilir
    await prisma.paymentIntent.update({
      where: { id: PAYMENT },
      data: { pendingBankAction: null },
    });
    await refundSender.sendOnce();
    assert.equal((await service.get(MERCHANT, result.body.id)).status, 'succeeded');
  });

  it('para çekilmemişse 409; başka kafenin ödemesi/iadesi 404', async () => {
    const { service } = setup(createFakeBank(['approve']));
    const mine = await refund(service, 1000);

    const asOther = service.create('mer_baska', { paymentIntentId: PAYMENT }, 'k');
    await assert.rejects(asOther, { code: 'payment_intent_not_found' });
    await assert.rejects(service.get('mer_baska', mine.body.id), { code: 'refund_not_found' });

    await prisma.paymentIntent.update({
      where: { id: PAYMENT },
      data: { status: 'requires_capture' },
    });
    await assert.rejects(refund(service, 1000), { code: 'payment_intent_unexpected_state' });
  });
});
