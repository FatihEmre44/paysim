import { Topics } from '@paymentsim/events';
import { createKafka } from '@paymentsim/kafka';
import { createBankClient } from './clients/bank-client.js';
import { createPaymentIntentController } from './controllers/payment-intent.controller.js';
import { createIdempotency } from './lib/idempotency.js';
import { createOutboxRepository } from './repositories/outbox.repository.js';
import { createPaymentIntentRepository } from './repositories/payment-intent.repository.js';
import { createPaymentIntentService } from './services/payment-intent.service.js';
import { createBankSync } from './workers/bank-sync.js';
import { createCaptureExpirer } from './workers/capture-expirer.js';
import { createOutboxRelay } from './workers/outbox-relay.js';
import { createReconciler } from './workers/reconciler.js';

/**
 * Parçaları birbirine bağladığımız tek yer.
 *
 *   prisma → repository → service → controller
 */
export function createContainer({ prisma, logger, config }) {
  const idempotency = createIdempotency(prisma);
  const bankClient = createBankClient({
    baseUrl: config.BANK_SERVICE_URL,
    internalToken: config.INTERNAL_TOKEN,
  });

  const paymentIntentRepository = createPaymentIntentRepository(prisma);
  const outboxRepository = createOutboxRepository(prisma);

  // capture/void kararlarını bankaya iletir; banka kapalıysa 30 sn'de bir tekrar dener
  const bankSync = createBankSync({
    paymentIntentRepository,
    bankClient,
    logger: logger.child({ component: 'bank-sync' }),
  });

  const paymentIntentService = createPaymentIntentService({
    paymentIntentRepository,
    outboxRepository,
    transaction: (fn) => prisma.$transaction(fn),
    bankClient,
    bankSync,
    idempotency,
    logger,
  });
  const paymentIntentController = createPaymentIntentController({ paymentIntentService });

  // Postacı: outbox'taki mektupları Kafka'ya götürür (main.js başlatır/durdurur)
  const kafka = createKafka({ brokers: config.KAFKA_BROKERS, clientId: 'payment-service', logger });
  const outboxRelay = createOutboxRelay({
    kafka,
    outboxRepository,
    topics: [Topics.PAYMENT_EVENTS],
    logger: logger.child({ component: 'outbox-relay' }),
  });

  // Mutabakat: takılı ödemeleri bankaya sorup düzeltir (main.js başlatır/durdurur)
  const reconciler = createReconciler({
    paymentIntentRepository,
    outboxRepository,
    transaction: (fn) => prisma.$transaction(fn),
    bankClient,
    logger: logger.child({ component: 'reconciler' }),
  });

  // 5 gün içinde capture edilmeyen blokeleri iptal eder (20 dk'da bir)
  const captureExpirer = createCaptureExpirer({
    paymentIntentRepository,
    logger: logger.child({ component: 'capture-expirer' }),
  });

  return { paymentIntentController, outboxRelay, reconciler, bankSync, captureExpirer };
}
