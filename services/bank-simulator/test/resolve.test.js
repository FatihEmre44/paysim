/**
 * Reconciliation sorgusu: POST /internal/authorizations/:reference → authorizationService.resolve
 *
 * Gerçek Postgres (bank_test) ile çalışır — unique kuralı ve transaction'lar gerçekten devrede.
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

describe('resolve (reconciliation sorgusu)', () => {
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

  it('onaylanmış bir çekim sorulunca: "onaylandı" ve aynı authorizationId', async () => {
    const charged = await service.authorize({ ...CARD, reference: 'att_1', amount: 4250 });

    const result = await service.resolve({ reference: 'att_1', last4: '4242', amount: 4250 });

    assert.deepEqual(result, { authorizationId: charged.authorizationId, approved: true });
  });

  it('reddedilmiş bir çekim sorulunca: aynı red sebebi', async () => {
    await service.authorize({ ...CARD, reference: 'att_1', amount: LIMIT + 1 }); // limit yetmez

    const result = await service.resolve({ reference: 'att_1', last4: '4242', amount: LIMIT + 1 });

    assert.equal(result.approved, false);
    assert.equal(result.declineCode, 'insufficient_funds');
  });

  it('hiç görülmemiş reference: deftere "reddedildi" yazılır (expired_attempt_time)', async () => {
    const result = await service.resolve({ reference: 'att_yok', last4: '4242', amount: 4250 });

    assert.equal(result.approved, false);
    assert.equal(result.declineCode, 'expired_attempt_time');

    const row = await prisma.authorization.findUnique({ where: { reference: 'att_yok' } });
    assert.equal(row.approved, false);
    assert.equal(row.cardId, null);
  });

  it('sorgudan SONRA gelen geç kalmış çekim parayı çekemez', async () => {
    await service.resolve({ reference: 'att_gec', last4: '4242', amount: 4250 });

    // Asıl çekim isteği bankaya şimdi ulaşıyor
    const late = await service.authorize({ ...CARD, reference: 'att_gec', amount: 4250 });

    assert.equal(late.approved, false);
    assert.equal(late.declineCode, 'expired_attempt_time');
    assert.equal(await cardLimit(), LIMIT, 'kartın limiti düşmemeli — para çekilmedi');
  });

  it('sorgu ve geç kalan çekim AYNI ANDA gelirse ikisi de aynı cevabı alır', async () => {
    // Yarışın iki tarafı da kazanabilir; birkaç tur deneyip her turda tutarlılığa bakıyoruz
    for (let i = 0; i < 10; i++) {
      const reference = `att_yaris_${i}`;
      const before = await cardLimit();

      const [charge, query] = await Promise.all([
        service.authorize({ ...CARD, reference, amount: 100 }),
        service.resolve({ reference, last4: '4242', amount: 100 }),
      ]);

      assert.deepEqual(query, charge, 'sorgu ile çekim farklı cevap aldı');
      const expectedLimit = charge.approved ? before - 100 : before;
      assert.equal(await cardLimit(), expectedLimit, 'limit cevapla uyuşmuyor');
      assert.equal(await prisma.authorization.count({ where: { reference } }), 1);
    }
  });

  it('yarışı sorgu KAYBEDERSE kazananın cevabını verir (para çekildiyse "onaylandı")', async () => {
    // Gerçek yarışta sorgu daha az adım attığı için neredeyse hep kazanıyor; kaybettiği anı
    // zorla oluşturuyoruz: sorgu defteri okuduğunda "yok" görsün, ama o arada çekim yazılmış olsun.
    const realRepository = createAuthorizationRepository(prisma);
    let firstRead = true;
    const staleRepository = {
      ...realRepository,
      async findByReference(reference) {
        if (firstRead) {
          firstRead = false;
          return null; // "defterde yok" gördü...
        }
        return realRepository.findByReference(reference);
      },
    };
    const racingService = createAuthorizationService({
      cardRepository: createCardRepository(prisma),
      authorizationRepository: staleRepository,
      logger: createLogger({ service: 'bank-test', level: 'silent' }),
    });

    // ...ama çekim çoktan yazılmış ve para çekilmiş
    const charged = await service.authorize({ ...CARD, reference: 'att_kayip', amount: 4250 });

    const result = await racingService.resolve({
      reference: 'att_kayip',
      last4: '4242',
      amount: 4250,
    });

    assert.deepEqual(result, { authorizationId: charged.authorizationId, approved: true });
    assert.equal(await cardLimit(), LIMIT - 4250, 'para bir kez çekilmiş olmalı');
  });

  it('aynı reference farklı tutarla sorulursa 409 reference_conflict', async () => {
    await service.authorize({ ...CARD, reference: 'att_1', amount: 4250 });

    await assert.rejects(service.resolve({ reference: 'att_1', last4: '4242', amount: 9999 }), {
      code: 'reference_conflict',
    });
  });
});
