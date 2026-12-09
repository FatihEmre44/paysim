import { createPaymentIntentController } from './controllers/payment-intent.controller.js';
import { createPaymentIntentRepository } from './repositories/payment-intent.repository.js';
import { createPaymentIntentService } from './services/payment-intent.service.js';

/**
 * Parçaları birbirine bağladığımız tek yer.
 *
 *   prisma → repository → service → controller
 */
export function createContainer({ prisma, logger }) {
  const paymentIntentRepository = createPaymentIntentRepository(prisma);
  const paymentIntentService = createPaymentIntentService({ paymentIntentRepository, logger });
  const paymentIntentController = createPaymentIntentController({ paymentIntentService });

  return { paymentIntentController };
}
