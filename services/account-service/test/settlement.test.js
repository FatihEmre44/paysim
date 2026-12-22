/**
 * SETTLEMENT (T+1): ödemenin parası önce pending'e girer, tam 24 saat sonra available'a geçer.
 *
 * Korunan kurallar:
 *   - Vakti gelmeyen paraya dokunulmaz
 *   - Aynı para İKİ KEZ taşınmaz (iki işçi aynı anda çalışsa bile)
 *   - Taşırken yarıda çökerse para ne kaybolur ne iki kez taşınır (tek transaction)
 *
 * GERÇEK Postgres (account_test). Saati beklemiyoruz: settleOnce(şimdi) ile "şimdi"yi biz veriyoruz.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import { createLogger } from '@paymentsim/logger';
import { createBalanceRepository } from '../src/repositories/balance.repository.js';
import { createProcessedMessageRepository } from '../src/repositories/processed-message.repository.js';
import { createSettlementRepository } from '../src/repositories/settlement.repository.js';
import { createBalanceService, SETTLEMENT_DELAY_MS } from '../src/services/balance.service.js';
import { createSettlementWorker } from '../src/workers/settlement.worker.js';
import { createMerchant, createTestPrisma, resetDatabase } from './helpers/test-db.js';

const MONDAY_14 = new Date('2026-12-21T14:00:00Z');
const HOUR = 60 * 60 * 1000;
const at = (base, ms) => new Date(base.getTime() + ms);

function event(type, { amount, occurredAt = MONDAY_14, paymentIntentId = `pi_${randomUUID()}` }) {
  const payload = { paymentIntentId, merchantId: 'mer_test', amount, currency: 'TRY' };
  if (type === 'PaymentRefunded') payload.refundId = `ref_${randomUUID()}`;
  return { eventId: randomUUID(), type, version: 1, occurredAt: occurredAt.toISOString(), payload };
}

describe('settlement (T+1)', () => {
  let prisma;
  let service;
  let worker;

  // container.js'teki bağlamanın aynısı; balanceRepository değiştirilebilir (çökme testi için)
  function setup(balanceRepository = createBalanceRepository(prisma)) {
    const settlementRepository = createSettlementRepository(prisma);
    const balanceService = createBalanceService({
      balanceRepository,
      processedMessageRepository: createProcessedMessageRepository(prisma),
      settlementRepository,
      transaction: (fn) => prisma.$transaction(fn),
    });
    const settlementWorker = createSettlementWorker({
      settlementRepository,
      balanceService,
      logger: createLogger({ service: 'account-test', level: 'silent' }),
    });
    return { service: balanceService, worker: settlementWorker };
  }

  before(() => {
    prisma = createTestPrisma();
  });
  beforeEach(async () => {
    await resetDatabase(prisma);
    await createMerchant(prisma);
    ({ service, worker } = setup());
  });
  after(() => prisma.$disconnect());

  const pay = (amount, options = {}) =>
    service.applyPaymentSucceeded(event('PaymentSucceeded', { amount, ...options }));
  const balance = () => service.getBalance('mer_test');

  it('ödeme → pending’e girer, satıra "ödemeden tam 24 saat sonra" yazılır', async () => {
    await pay(10000, { paymentIntentId: 'pi_1' });

    assert.deepEqual(await balance(), { available: 0, pending: 10000, currency: 'TRY' });
    const row = await prisma.settlement.findUnique({ where: { paymentIntentId: 'pi_1' } });
    assert.equal(row.status, 'pending');
    assert.equal(row.availableAt.getTime(), MONDAY_14.getTime() + SETTLEMENT_DELAY_MS);
  });

  it('aynı ödeme için 2. mektup (farklı eventId) → duplicate, pending BİR kez artar', async () => {
    assert.equal(await pay(10000, { paymentIntentId: 'pi_1' }), 'applied');
    assert.equal(await pay(10000, { paymentIntentId: 'pi_1' }), 'duplicate');

    assert.equal((await balance()).pending, 10000);
  });

  it('24 saat dolmadan dokunulmaz, dolunca available’a geçer', async () => {
    await pay(10000);

    assert.equal(await worker.settleOnce(at(MONDAY_14, 23 * HOUR)), 0);
    assert.deepEqual(await balance(), { available: 0, pending: 10000, currency: 'TRY' });

    assert.equal(await worker.settleOnce(at(MONDAY_14, 24 * HOUR)), 1);
    assert.deepEqual(await balance(), { available: 10000, pending: 0, currency: 'TRY' });
  });

  it('sadece vakti gelen kısım taşınır (Pazartesi 100 + Salı 50)', async () => {
    await pay(10000);
    await pay(5000, { occurredAt: at(MONDAY_14, 20 * HOUR) }); // Salı 10:00

    await worker.settleOnce(at(MONDAY_14, 24 * HOUR)); // Salı 14:00

    assert.deepEqual(await balance(), { available: 10000, pending: 5000, currency: 'TRY' });
  });

  it('işçi tekrar çalışırsa aynı para İKİ KEZ taşınmaz', async () => {
    await pay(10000);
    const later = at(MONDAY_14, 25 * HOUR);

    await worker.settleOnce(later);
    assert.equal(await worker.settleOnce(later), 0);

    assert.deepEqual(await balance(), { available: 10000, pending: 0, currency: 'TRY' });
  });

  it('iki işçi AYNI satırı AYNI ANDA taşırsa sadece biri taşır', async () => {
    for (let i = 0; i < 5; i++) {
      await resetDatabase(prisma);
      await createMerchant(prisma);
      await pay(10000, { paymentIntentId: 'pi_yaris' });
      const [row] = await prisma.settlement.findMany();

      const results = await Promise.all([service.settle(row), service.settle(row)]);

      assert.deepEqual(results.toSorted(), [false, true], 'biri true, biri false dönmeli');
      assert.deepEqual(await balance(), { available: 10000, pending: 0, currency: 'TRY' });
    }
  });

  it('taşırken yarıda çökerse hiçbir şey yazılmaz, sonraki tur düzgün taşır', async () => {
    await pay(10000);
    const later = at(MONDAY_14, 25 * HOUR);
    // Bakiye taşınırken çöken bir veritabanı (satır "settled" yapıldıktan SONRA)
    const crashing = setup({
      ...createBalanceRepository(prisma),
      async movePendingToAvailable() {
        throw new Error('💥 bağlantı koptu');
      },
    });

    await assert.rejects(crashing.worker.settleOnce(later), /bağlantı koptu/);

    const [row] = await prisma.settlement.findMany();
    assert.equal(row.status, 'pending', 'satır "settled" kalmamalı, yoksa para hiç taşınmaz');
    assert.deepEqual(await balance(), { available: 0, pending: 10000, currency: 'TRY' });

    assert.equal(await worker.settleOnce(later), 1);
    assert.deepEqual(await balance(), { available: 10000, pending: 0, currency: 'TRY' });
  });

  it('iade para yoldayken gelirse: available eksiye iner, settlement’ta düzelir', async () => {
    const paymentIntentId = 'pi_kek';
    await pay(10000, { paymentIntentId });
    await service.applyPaymentRefunded(event('PaymentRefunded', { amount: 3000, paymentIntentId }));
    assert.deepEqual(await balance(), { available: -3000, pending: 10000, currency: 'TRY' });

    await worker.settleOnce(at(MONDAY_14, 24 * HOUR));

    assert.deepEqual(await balance(), { available: 7000, pending: 0, currency: 'TRY' });
  });

  it('bir turda 50’den fazla ödeme varsa hepsi taşınır', async () => {
    for (let i = 0; i < 55; i++) await pay(100);

    assert.equal(await worker.settleOnce(at(MONDAY_14, 24 * HOUR)), 55);
    assert.deepEqual(await balance(), { available: 5500, pending: 0, currency: 'TRY' });
  });
});
