/**
 * Otel modeli: bloke (authorize capture:false) → çek (capture) / bırak (void) → geri ver (refund)
 *
 * Gerçek Postgres (bank_test) ile çalışır — koşullu UPDATE'ler, unique kuralı ve
 * transaction'lar gerçekten devrede.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { createLogger } from '@paymentsim/logger';
import { createAuthorizationRepository } from '../src/repositories/authorization.repository.js';
import { createCardRepository } from '../src/repositories/card.repository.js';
import { createAuthorizationService } from '../src/services/authorization.service.js';
import { createCard, createTestPrisma, resetDatabase } from './helpers/test-db.js';

const CARD = { cardNumber: '4242424242424242', expMonth: 12, expYear: 2030, cvc: '123' };
const LIMIT = 10000; // test kartının limiti: 100 TL

describe('capture / void / refund', () => {
  let prisma;
  let service;

  before(() => {
    prisma = createTestPrisma();
    service = createAuthorizationService({
      cardRepository: createCardRepository(prisma),
      authorizationRepository: createAuthorizationRepository(prisma),
      logger: createLogger({ service: 'bank-test', level: 'silent' }),
    });
  });

  after(async () => {
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    await createCard(prisma, { availableLimit: LIMIT });
  });

  async function cardLimit() {
    const card = await prisma.card.findUnique({ where: { number: CARD.cardNumber } });
    return Number(card.availableLimit);
  }

  async function hold(reference, amount = 4000) {
    return service.authorize({ ...CARD, reference, amount, capture: false });
  }

  async function charge(reference, amount = 4000) {
    return service.authorize({ ...CARD, reference, amount }); // capture belirtilmedi → hemen çekilir
  }

  describe('capture ve void', () => {
    it('capture:false → bloke (held), limit yine de düşer', async () => {
      await hold('att_1');

      const row = await prisma.authorization.findUnique({ where: { reference: 'att_1' } });
      assert.equal(row.holdStatus, 'held');
      assert.equal(await cardLimit(), LIMIT - 4000);
    });

    it('capture belirtilmezse eskisi gibi hemen çekilir (captured)', async () => {
      await charge('att_1');

      const row = await prisma.authorization.findUnique({ where: { reference: 'att_1' } });
      assert.equal(row.holdStatus, 'captured');
    });

    it('capture: held → captured; tekrar gelirse aynı cevap', async () => {
      const { authorizationId } = await hold('att_1');

      const first = await service.capture('att_1');
      const again = await service.capture('att_1');

      assert.deepEqual(first, { authorizationId, status: 'captured' });
      assert.deepEqual(again, first);
      assert.equal(await cardLimit(), LIMIT - 4000, 'capture limiti bir daha düşürmez');
    });

    it('void: held → released, limit geri açılır; tekrar gelirse limit İKİ KEZ açılmaz', async () => {
      await hold('att_1');

      await service.void('att_1');
      const again = await service.void('att_1');

      assert.equal(again.status, 'released');
      assert.equal(await cardLimit(), LIMIT);
    });

    it('çekilmiş para void edilemez → 409 authorization_captured', async () => {
      await charge('att_1');

      await assert.rejects(service.void('att_1'), { code: 'authorization_captured' });
      assert.equal(await cardLimit(), LIMIT - 4000, 'limit açılmamalı');
    });

    it('bloke kaldırıldıysa capture edilemez → 409 authorization_released', async () => {
      await hold('att_1');
      await service.void('att_1');

      await assert.rejects(service.capture('att_1'), { code: 'authorization_released' });
    });

    it('reddedilmiş çekim → 409 authorization_declined; bilinmeyen → 404', async () => {
      await hold('att_red', LIMIT + 1); // limit yetmez

      await assert.rejects(service.capture('att_red'), { code: 'authorization_declined' });
      await assert.rejects(service.void('att_yok'), { code: 'authorization_not_found' });
    });

    it('capture ve void AYNI ANDA gelirse sadece biri kazanır, limit tutarlı kalır', async () => {
      for (let i = 0; i < 10; i++) {
        const reference = `att_yaris_${i}`;
        await hold(reference, 100);
        const before = await cardLimit();

        const [captured, voided] = await Promise.allSettled([
          service.capture(reference),
          service.void(reference),
        ]);

        const winners = [captured, voided].filter((r) => r.status === 'fulfilled');
        assert.equal(winners.length, 1, 'tam olarak biri kazanmalı');

        const expectedLimit = voided.status === 'fulfilled' ? before + 100 : before;
        assert.equal(await cardLimit(), expectedLimit);
      }
    });
  });

  describe('refund', () => {
    it('kısmi iade: yapılır, limit o kadar geri açılır', async () => {
      await charge('att_1', 4000);

      const result = await service.refund({
        authorizationReference: 'att_1',
        refundId: 'ref_1',
        amount: 1500,
      });

      assert.equal(result.approved, true);
      assert.match(result.bankRefundId, /^bref_/);
      assert.equal(await cardLimit(), LIMIT - 4000 + 1500);

      const row = await prisma.authorization.findUnique({ where: { reference: 'att_1' } });
      assert.equal(row.amountRefunded, 1500n);
    });

    it('aynı refundId tekrar gelirse iade TEKRAR yapılmaz, aynı cevap', async () => {
      await charge('att_1', 4000);
      const input = { authorizationReference: 'att_1', refundId: 'ref_1', amount: 1500 };

      const first = await service.refund(input);
      const again = await service.refund(input);

      assert.deepEqual(again, first);
      assert.equal(await cardLimit(), LIMIT - 4000 + 1500, 'limit bir kez açılmalı');
    });

    it('toplamı aşan iade kesin reddedilir (amount_exceeds_captured)', async () => {
      await charge('att_1', 4000);
      await service.refund({ authorizationReference: 'att_1', refundId: 'ref_1', amount: 3000 });

      const result = await service.refund({
        authorizationReference: 'att_1',
        refundId: 'ref_2',
        amount: 1001, // 3000 + 1001 > 4000
      });

      assert.equal(result.approved, false);
      assert.equal(result.declineCode, 'amount_exceeds_captured');
      assert.equal(await cardLimit(), LIMIT - 4000 + 3000);
    });

    it('çekilmemiş (bloke) paranın iadesi kesin reddedilir (not_captured)', async () => {
      await hold('att_1', 4000);

      const result = await service.refund({
        authorizationReference: 'att_1',
        refundId: 'ref_1',
        amount: 1000,
      });

      assert.equal(result.declineCode, 'not_captured');
    });

    it('iki FARKLI iade aynı anda: toplamı aşacaksa sadece biri yapılır', async () => {
      await charge('att_1', 10000);

      const results = await Promise.all([
        service.refund({ authorizationReference: 'att_1', refundId: 'ref_a', amount: 6000 }),
        service.refund({ authorizationReference: 'att_1', refundId: 'ref_b', amount: 6000 }),
      ]);

      assert.equal(results.filter((r) => r.approved).length, 1);
      assert.equal(await cardLimit(), 6000, 'sadece 60 TL geri dönmeli');
    });

    it('AYNI iade aynı anda iki kez gelirse para bir kez döner', async () => {
      await charge('att_1', 4000);
      const input = { authorizationReference: 'att_1', refundId: 'ref_1', amount: 1500 };

      const [a, b] = await Promise.all([service.refund(input), service.refund(input)]);

      assert.deepEqual(a, b);
      assert.equal(await prisma.refund.count(), 1);
      assert.equal(await cardLimit(), LIMIT - 4000 + 1500);
    });

    it('aynı refundId farklı tutarla gelirse 409 refund_conflict', async () => {
      await charge('att_1', 4000);
      await service.refund({ authorizationReference: 'att_1', refundId: 'ref_1', amount: 1500 });

      await assert.rejects(
        service.refund({ authorizationReference: 'att_1', refundId: 'ref_1', amount: 999 }),
        { code: 'refund_conflict' },
      );
    });
  });
});
