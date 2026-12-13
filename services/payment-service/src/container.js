import { createBankClient } from './clients/bank-client.js';
import { createPaymentIntentController } from './controllers/payment-intent.controller.js';
import { createIdempotency } from './lib/idempotency.js';
import { createOutboxRepository } from './repositories/outbox.repository.js';
import { createPaymentIntentRepository } from './repositories/payment-intent.repository.js';
import { createPaymentIntentService } from './services/payment-intent.service.js';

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
  const paymentIntentService = createPaymentIntentService({
    paymentIntentRepository,
    outboxRepository,
    transaction: (fn) => prisma.$transaction(fn),
    bankClient,
    idempotency,
    logger,
  });
  const paymentIntentController = createPaymentIntentController({ paymentIntentService });

  return { paymentIntentController };
}
