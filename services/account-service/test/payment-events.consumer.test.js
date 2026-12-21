/**
 * CONSUMER: Kafka'dan gelen ham mektup doğru işe gidiyor mu, bozuk olan kaybolmadan
 * bozuk mektup kutusuna (DLQ) düşüyor mu?
 *
 * Kafka ve balanceService SAHTE: burada sadece yönlendirmeye bakıyoruz.
 * (Bakiye hesabı gerçek Postgres ile balance.service.test.js'te.)
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createPaymentRefunded, createPaymentSucceeded, Topics } from '@paymentsim/events';
import { createLogger } from '@paymentsim/logger';
import { createPaymentEventsConsumer } from '../src/workers/payment-events.consumer.js';

const BASE = { paymentIntentId: 'pi_1', merchantId: 'mer_1', currency: 'TRY' };

// Consumer'ı başlatır, tek mektup verir; hangi fonksiyon çağrıldı ve DLQ'ya ne düştü, onu döner
async function deliver(value, serviceResult = 'applied') {
  const applied = [];
  const deadLetters = [];
  let eachMessage;
  const ready = Promise.withResolvers();

  const kafka = {
    consumer: () => ({
      connect: async () => {},
      subscribe: async () => {},
      disconnect: async () => {},
      run: async (options) => {
        eachMessage = options.eachMessage;
        ready.resolve();
      },
    }),
    producer: () => ({
      connect: async () => {},
      disconnect: async () => {},
      send: async (record) => deadLetters.push(record),
    }),
    // ensureTopics: topic'ler zaten var
    admin: () => ({
      connect: async () => {},
      disconnect: async () => {},
      listTopics: async () => [Topics.PAYMENT_EVENTS, Topics.PAYMENT_EVENTS_DLQ],
      createTopics: async () => false,
    }),
  };
  const record = (name) => async (event) => {
    applied.push({ name, amount: event.payload.amount });
    return serviceResult;
  };
  const consumer = createPaymentEventsConsumer({
    kafka,
    balanceService: {
      applyPaymentSucceeded: record('applyPaymentSucceeded'),
      applyPaymentRefunded: record('applyPaymentRefunded'),
    },
    logger: createLogger({ service: 'account-test', level: 'silent' }),
  });

  consumer.start();
  await ready.promise;
  await eachMessage({ message: { key: Buffer.from('pi_1'), value: Buffer.from(value) } });
  await consumer.stop();
  return { applied, deadLetters };
}

describe('payment-events consumer', () => {
  it('PaymentSucceeded → bakiyeyi artıran fonksiyona gider', async () => {
    const event = createPaymentSucceeded({ ...BASE, amount: 10000 });

    const { applied, deadLetters } = await deliver(JSON.stringify(event));

    assert.deepEqual(applied, [{ name: 'applyPaymentSucceeded', amount: 10000 }]);
    assert.equal(deadLetters.length, 0);
  });

  it('PaymentRefunded → bakiyeyi DÜŞÜREN fonksiyona gider', async () => {
    const event = createPaymentRefunded({ ...BASE, refundId: 'ref_1', amount: 3000 });

    const { applied, deadLetters } = await deliver(JSON.stringify(event));

    assert.deepEqual(applied, [{ name: 'applyPaymentRefunded', amount: 3000 }]);
    assert.equal(deadLetters.length, 0);
  });

  it('bozuk ya da tanınmayan mektup → bozuk mektup kutusuna, bakiyeye dokunulmaz', async () => {
    const unknownType = { ...createPaymentSucceeded({ ...BASE, amount: 1 }), type: 'Bilinmeyen' };

    for (const value of ['json degil', JSON.stringify(unknownType)]) {
      const { applied, deadLetters } = await deliver(value);

      assert.equal(applied.length, 0);
      assert.equal(deadLetters[0].topic, Topics.PAYMENT_EVENTS_DLQ);
      assert.equal(deadLetters[0].messages[0].headers.reason, 'invalid_message');
    }
  });

  it('iade mektubunun kafesi yoksa → bozuk mektup kutusuna', async () => {
    const event = createPaymentRefunded({ ...BASE, refundId: 'ref_1', amount: 3000 });

    const { deadLetters } = await deliver(JSON.stringify(event), 'merchant_not_found');

    assert.equal(deadLetters[0].messages[0].headers.reason, 'merchant_not_found');
  });
});
