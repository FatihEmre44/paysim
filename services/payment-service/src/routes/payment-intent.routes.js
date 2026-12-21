import { Router } from 'express';
import { requireGatewayIdentity } from '@paymentsim/http';

/**
 * Kafelerin ödeme endpoint'leri. Hepsi gateway'den, API key'i doğrulanmış olarak gelmeli.
 * router.use → bu router'daki BÜTÜN yolların önüne kimlik kontrolü.
 */
export function createPaymentIntentRouter({ internalToken, paymentIntentController }) {
  const router = Router();

  router.use(requireGatewayIdentity(internalToken));

  router.post('/', paymentIntentController.create);
  router.get('/:id', paymentIntentController.get);
  router.post('/:id/confirm', paymentIntentController.confirm);
  router.post('/:id/capture', paymentIntentController.capture);
  router.post('/:id/cancel', paymentIntentController.cancel);

  return router;
}
