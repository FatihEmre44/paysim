/**
 * Otel modeli (payment-service tarafı): manual ödeme → bloke (requires_capture) → capture / cancel.
 *
 * Korunan kurallar:
 *   - Kafenin bakiyesi blokede DEĞİL, capture'da artar (mektup capture'da yazılır)
 *   - capture ile cancel aynı anda gelirse sadece biri kazanır
 *   - Banka kapalıysa karar kaybolmaz, bank-sync sonra iletir
 *   - 5 günde capture gelmezse otomatik iptal
 *
 * Veritabanı GERÇEK (payment_test), banka SAHTE.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { createLogger } from '@paymentsim/logger';
import { CAPTURE_WINDOW_MS } from '../src/lib/capture.js';
import { createIdempotency } from '../src/lib/idempotency.js';
import { createOutboxRepository } from '../src/repositories/outbox.repository.js';
import { createPaymentIntentRepository } from '../src/repositories/payment-intent.repository.js';
import { createPaymentIntentService } from '../src/services/payment-intent.service.js';
import { createBankSync } from '../src/workers/bank-sync.js';
import { createCaptureExpirer } from '../src/workers/capture-expirer.js';
import { createReconciler } from '../src/workers/reconciler.js';
import { createFakeBank } from './helpers/fake-bank.js';
import { createTestPrisma, resetDatabase } from './helpers/test-db.js';

const MERCHANT = 'mer_test';
const CARD = { number: '4242424242424242', expMonth: 12, expYear: 2030, cvc: '123' };
const SILENT = createLogger({ service: 'payment-test', level: 'silent' });

describe('capture / cancel (otel modeli)', () => {
  let prisma;

  before(() => {
    prisma = createTestPrisma();
  });
  beforeEach(() => resetDatabase(prisma));
  after(() => prisma.$disconnect());

  // container.js'teki bağlamanın aynısı; tek fark: banka sahte, loglar sessiz
  function setup(bank) {
    const paymentIntentRepository = createPaymentIntentRepository(prisma);
    const bankSync = createBankSync({ paymentIntentRepository, bankClient: bank, logger: SILENT });
    const service = createPaymentIntentService({
      paymentIntentRepository,
      outboxRepository: createOutboxRepository(prisma),
      transaction: (fn) => prisma.$transaction(fn),
      bankClient: bank,
      bankSync,
      idempotency: createIdempotency(prisma),
      logger: SILENT,
    });
    const expirer = createCaptureExpirer({ paymentIntentRepository, logger: SILENT });
    return { service, bankSync, expirer };
  }

  // Bloke edilmiş (requires_capture) 42,50 TL'lik bir ödeme
  async function heldPayment(service) {
    const { body } = await service.create(
      MERCHANT,
      { amount: 4250, captureMethod: 'manual' },
      `create-${Math.random()}`,
    );
    await service.confirm(MERCHANT, body.id, CARD, `confirm-${Math.random()}`);
    return body.id;
  }

  async function intentOf(id) {
    return prisma.paymentIntent.findUnique({ where: { id } });
  }

  const letterCount = () => prisma.outboxEvent.count();
  const bankActions = (bank, action) => bank.calls.filter((c) => c.action === action);

  it('manual: banka onayı = sadece bloke → requires_capture, 5 gün süre, mektup YOK', async () => {
    const bank = createFakeBank(['approve']);
    const { service } = setup(bank);

    const id = await heldPayment(service);

    const intent = await intentOf(id);
    assert.equal(intent.status, 'requires_capture');
    assert.equal(bank.calls[0].capture, false, 'bankaya "sadece bloke et" denmeli');

    const remaining = intent.captureBefore.getTime() - Date.now();
    assert.ok(Math.abs(remaining - CAPTURE_WINDOW_MS) < 60_000, 'süre ~5 gün olmalı');
    assert.equal(await letterCount(), 0, 'bakiye blokede artmaz');
  });

  it('automatic (varsayılan): eskisi gibi hemen çekilir', async () => {
    const bank = createFakeBank(['approve']);
    const { service } = setup(bank);
    const { body } = await service.create(MERCHANT, { amount: 4250 }, 'create-1');

    const result = await service.confirm(MERCHANT, body.id, CARD, 'confirm-1');

    assert.equal(result.body.status, 'succeeded');
    assert.equal(result.body.captureMethod, 'automatic');
    assert.equal(bank.calls[0].capture, true);
    assert.equal(await letterCount(), 1);
  });

  it('capture → succeeded, 1 mektup, bankaya capture gider', async () => {
    const bank = createFakeBank(['approve']);
    const { service } = setup(bank);
    const id = await heldPayment(service);

    const result = await service.capture(MERCHANT, id);

    assert.equal(result.status, 'succeeded');
    assert.equal(result.captureBefore, null);
    assert.equal(await letterCount(), 1, 'bakiye capture’da artar');

    const [sent] = bankActions(bank, 'capture');
    const attempt = await prisma.paymentAttempt.findFirst({ where: { paymentIntentId: id } });
    assert.equal(sent.reference, attempt.id, 'reference = onaylanan denemenin ID’si');
    assert.equal((await intentOf(id)).pendingBankAction, null, 'iletildi → işaret kalktı');
  });

  it('capture iki kez → ikincisi aynı cevap, mektup ve banka çağrısı BİR kez', async () => {
    const bank = createFakeBank(['approve']);
    const { service } = setup(bank);
    const id = await heldPayment(service);

    const first = await service.capture(MERCHANT, id);
    const again = await service.capture(MERCHANT, id);

    assert.deepEqual(again, first);
    assert.equal(await letterCount(), 1);
    assert.equal(bankActions(bank, 'capture').length, 1);
  });

  it('capture sırasında banka kapalı → kafeye yine 200, bank-sync sonra iletir', async () => {
    // 1. authorize: onay, 2. capture: banka kapalı, 3. bank-sync turu: banka açıldı
    const bank = createFakeBank(['approve', 'unavailable', 'approve']);
    const { service, bankSync } = setup(bank);
    const id = await heldPayment(service);

    const result = await service.capture(MERCHANT, id);

    assert.equal(result.status, 'succeeded', 'karar bizim veritabanında verildi');
    assert.equal((await intentOf(id)).pendingBankAction, 'capture', 'işaret kalmalı');

    const sent = await bankSync.syncOnce();

    assert.equal(sent, 1);
    assert.equal((await intentOf(id)).pendingBankAction, null);
    assert.equal(bankActions(bank, 'capture').length, 2, 'ilki başarısız, ikincisi gitti');
  });

  it('cancel (void): bloke kalkar → canceled, bankaya void, mektup YOK', async () => {
    const bank = createFakeBank(['approve']);
    const { service } = setup(bank);
    const id = await heldPayment(service);

    const result = await service.cancel(MERCHANT, id);

    assert.equal(result.status, 'canceled');
    assert.equal(bankActions(bank, 'void').length, 1);
    assert.equal(await letterCount(), 0, 'void bakiyeyi değiştirmez');
  });

  it('iptal edilmiş ödeme capture edilemez; çekilmiş ödeme iptal edilemez (409)', async () => {
    const { service } = setup(createFakeBank(['approve']));
    const canceled = await heldPayment(service);
    const captured = await heldPayment(service);
    await service.cancel(MERCHANT, canceled);
    await service.capture(MERCHANT, captured);

    await assert.rejects(service.capture(MERCHANT, canceled), { status: 409 });
    await assert.rejects(service.cancel(MERCHANT, captured), { status: 409 });
  });

  it('automatic ödeme capture edilemez (409)', async () => {
    const { service } = setup(createFakeBank(['approve']));
    const { body } = await service.create(MERCHANT, { amount: 4250 }, 'create-1');
    await service.confirm(MERCHANT, body.id, CARD, 'confirm-1');

    await assert.rejects(service.capture(MERCHANT, body.id), { status: 409 });
  });

  it('capture ve cancel AYNI ANDA → sadece biri kazanır, bankaya tek iş gider', async () => {
    for (let i = 0; i < 5; i++) {
      await resetDatabase(prisma);
      const bank = createFakeBank(['approve']);
      const { service } = setup(bank);
      const id = await heldPayment(service);

      const [captured, canceled] = await Promise.allSettled([
        service.capture(MERCHANT, id),
        service.cancel(MERCHANT, id),
      ]);

      const winners = [captured, canceled].filter((r) => r.status === 'fulfilled');
      assert.equal(winners.length, 1, 'tam olarak biri kazanmalı');

      const captureWon = captured.status === 'fulfilled';
      assert.equal(await letterCount(), captureWon ? 1 : 0, 'mektup sadece capture kazanırsa');
      assert.equal(bankActions(bank, 'capture').length + bankActions(bank, 'void').length, 1);
    }
  });

  it('5 gün dolunca otomatik iptal; süresi dolmayana dokunulmaz', async () => {
    const bank = createFakeBank(['approve']);
    const { service, bankSync, expirer } = setup(bank);
    const old = await heldPayment(service);
    const fresh = await heldPayment(service);
    // `old`un süresi dolmuş olsun
    await prisma.paymentIntent.update({
      where: { id: old },
      data: { captureBefore: new Date(Date.now() - 1000) },
    });

    const expired = await expirer.expireOnce();

    assert.equal(expired, 1);
    assert.equal((await intentOf(old)).status, 'canceled');
    assert.equal((await intentOf(old)).pendingBankAction, 'void');
    assert.equal((await intentOf(fresh)).status, 'requires_capture');

    // Bankaya void'i bank-sync götürür
    await bankSync.syncOnce();
    assert.equal(bankActions(bank, 'void').length, 1);
    assert.equal((await intentOf(old)).pendingBankAction, null);
  });

  it('reconciliation: takılı manual ödeme onaylanmışsa → requires_capture, mektup YOK', async () => {
    const bank = createFakeBank(['approve']);
    await prisma.paymentIntent.create({
      data: {
        id: 'pi_takili',
        merchantId: MERCHANT,
        amount: 4250n,
        status: 'processing',
        captureMethod: 'manual',
        attempts: {
          create: {
            id: 'att_takili',
            cardBrand: 'visa',
            cardLast4: '4242',
            createdAt: new Date(Date.now() - 60_000),
          },
        },
      },
    });
    const reconciler = createReconciler({
      paymentIntentRepository: createPaymentIntentRepository(prisma),
      outboxRepository: createOutboxRepository(prisma),
      transaction: (fn) => prisma.$transaction(fn),
      bankClient: bank,
      logger: SILENT,
    });

    await reconciler.reconcileOnce();

    assert.equal((await intentOf('pi_takili')).status, 'requires_capture');
    assert.equal(await letterCount(), 0);
  });
});
