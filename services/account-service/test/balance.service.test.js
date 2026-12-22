/**
 * Kafka'dan gelen "ödeme başarılı" mektubu kafenin bakiyesini artırıyor, "iade" mektubu
 * düşürüyor mu, ve inbox (processed_messages) aynı mektubun İKİ KERE işlenmesini gerçekten engelliyor mu?
 *
 * GERÇEK Postgres ile (account_test). Tx geri alma ve P2002 (unique ihlali) Postgres'in
 * kendi davranışı; sahte bir veritabanıyla test edilemezdi.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import { createBalanceRepository } from '../src/repositories/balance.repository.js';
import { createProcessedMessageRepository } from '../src/repositories/processed-message.repository.js';
import { createSettlementRepository } from '../src/repositories/settlement.repository.js';
import { createBalanceService } from '../src/services/balance.service.js';
import { createMerchant, createTestPrisma, resetDatabase } from './helpers/test-db.js';

// Kafka'dan gelen mektubun aynısı (packages/events'teki PaymentSucceeded zarfı)
function paymentSucceeded({ merchantId, amount, eventId = randomUUID(), paymentIntentId }) {
  return {
    eventId,
    type: 'PaymentSucceeded',
    version: 1,
    occurredAt: new Date().toISOString(),
    payload: {
      paymentIntentId: paymentIntentId ?? `pi_${eventId}`,
      merchantId,
      amount,
      currency: 'TRY',
    },
  };
}

function paymentRefunded({ merchantId, amount, eventId = randomUUID() }) {
  return {
    eventId,
    type: 'PaymentRefunded',
    version: 1,
    occurredAt: new Date().toISOString(),
    payload: {
      refundId: 'ref_test',
      paymentIntentId: 'pi_test',
      merchantId,
      amount,
      currency: 'TRY',
    },
  };
}

describe('ödeme mektupları → bakiye', () => {
  let prisma;
  let balanceService;

  // Dosyadaki testlerden önce BİR kez: bağlan, servisi kur
  before(() => {
    prisma = createTestPrisma();
    // container.js'teki bağlamanın aynısı: gerçek repository'ler, gerçek transaction
    balanceService = createBalanceService({
      balanceRepository: createBalanceRepository(prisma),
      processedMessageRepository: createProcessedMessageRepository(prisma),
      settlementRepository: createSettlementRepository(prisma),
      transaction: (fn) => prisma.$transaction(fn),
    });
  });

  // HER testten önce: temiz sayfa
  beforeEach(() => resetDatabase(prisma));

  // Bütün testlerden sonra: bağlantıyı kapat (yoksa süreç açık kalır)
  after(() => prisma.$disconnect());

  async function balanceOf(merchantId) {
    const { available } = await balanceService.getBalance(merchantId);
    return available;
  }
  // Ödemenin parası önce buraya girer, 24 saat sonra available'a geçer (settlement.test.js)
  async function pendingOf(merchantId) {
    const { pending } = await balanceService.getBalance(merchantId);
    return pending;
  }

  it('ilk mektup → para pending’e girer (24 saat sonra kullanılabilir)', async () => {
    const merchantId = await createMerchant(prisma);

    const result = await balanceService.applyPaymentSucceeded(
      paymentSucceeded({ merchantId, amount: 4250 }),
    );

    assert.equal(result, 'applied');
    assert.equal(await pendingOf(merchantId), 4250);
    assert.equal(await balanceOf(merchantId), 0, 'henüz kullanılamaz');
  });

  it('aynı mektup 2. kez gelirse → duplicate, bakiye BİR kez artar', async () => {
    const merchantId = await createMerchant(prisma);
    const event = paymentSucceeded({ merchantId, amount: 4250 });

    assert.equal(await balanceService.applyPaymentSucceeded(event), 'applied');
    assert.equal(await balanceService.applyPaymentSucceeded(event), 'duplicate');

    assert.equal(await pendingOf(merchantId), 4250); // 8500 DEĞİL
    assert.equal(await prisma.processedMessage.count(), 1);
  });

  it('farklı mektuplar (farklı eventId) → hepsi eklenir', async () => {
    // Inbox fazla hevesli olmamalı: aynı tutar ≠ aynı mektup
    const merchantId = await createMerchant(prisma);

    await balanceService.applyPaymentSucceeded(paymentSucceeded({ merchantId, amount: 4250 }));
    await balanceService.applyPaymentSucceeded(paymentSucceeded({ merchantId, amount: 4250 }));

    assert.equal(await pendingOf(merchantId), 8500);
  });

  it('aynı mektup AYNI ANDA 2 kez gelirse → yine BİR kez artar', async () => {
    // İki mektup yarışıyor: ikisi de "bu eventId daha önce yok" görüyor.
    // Postgres ikinci INSERT'i birincinin paketi bitene kadar bekletir, sonra P2002 verir.
    const merchantId = await createMerchant(prisma);
    const event = paymentSucceeded({ merchantId, amount: 4250 });

    const results = await Promise.all([
      balanceService.applyPaymentSucceeded(event),
      balanceService.applyPaymentSucceeded(event),
    ]);

    // Hangisinin önce bittiği belli değil → sıralayıp karşılaştır
    assert.deepEqual(results.toSorted(), ['applied', 'duplicate']);
    assert.equal(await pendingOf(merchantId), 4250);
  });

  it('bilinmeyen kafe → merchant_not_found, inbox kaydı da geri alınır', async () => {
    // HAZIRLA: createMerchant ÇAĞIRMIYORUZ → böyle bir kafe yok
    const event = paymentSucceeded({ merchantId: 'mer_yok', amount: 4250 });

    // YAP
    const result = await balanceService.applyPaymentSucceeded(event);

    // KONTROL ET 1: consumer bu cevaba bakıp mektubu bozuk mektup kutusuna (DLQ) atıyor
    assert.equal(result, 'merchant_not_found');

    // KONTROL ET 2: inbox'a yazılan kayıt da tx ile birlikte geri alınmış olmalı.
    // Kalsaydı: kafe sonradan açılıp mektup DLQ'dan tekrar işlendiğinde 'duplicate' sayılırdı
    // ve kafenin parası hiç yatmazdı.
    assert.equal(await prisma.processedMessage.count(), 0);
  });

  it('iade mektubu → AVAILABLE iade tutarı kadar düşer (para yoldayken bile)', async () => {
    const merchantId = await createMerchant(prisma);
    await balanceService.applyPaymentSucceeded(paymentSucceeded({ merchantId, amount: 10000 }));

    const result = await balanceService.applyPaymentRefunded(
      paymentRefunded({ merchantId, amount: 3000 }),
    );

    assert.equal(result, 'applied');
    assert.equal(await balanceOf(merchantId), -3000, 'settlement’ta 100 gelince 70 olacak');
    assert.equal(await pendingOf(merchantId), 10000);
  });

  it('bakiye yetmezse iade yine işlenir → bakiye EKSİYE düşer (kafenin borcu)', async () => {
    const merchantId = await createMerchant(prisma); // bakiye 0

    await balanceService.applyPaymentRefunded(paymentRefunded({ merchantId, amount: 3000 }));

    assert.equal(await balanceOf(merchantId), -3000);
  });

  it('aynı iade mektubu AYNI ANDA 2 kez gelirse → bakiye BİR kez düşer', async () => {
    const merchantId = await createMerchant(prisma);
    const event = paymentRefunded({ merchantId, amount: 3000 });

    const results = await Promise.all([
      balanceService.applyPaymentRefunded(event),
      balanceService.applyPaymentRefunded(event),
    ]);

    assert.deepEqual(results.toSorted(), ['applied', 'duplicate']);
    assert.equal(await balanceOf(merchantId), -3000); // -6000 DEĞİL
  });

  it('bilinmeyen kafenin iadesi → merchant_not_found, inbox kaydı da geri alınır', async () => {
    const result = await balanceService.applyPaymentRefunded(
      paymentRefunded({ merchantId: 'mer_yok', amount: 3000 }),
    );

    assert.equal(result, 'merchant_not_found');
    assert.equal(await prisma.processedMessage.count(), 0);
  });
});
