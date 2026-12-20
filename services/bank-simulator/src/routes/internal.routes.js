import { Router } from 'express';
import { requireInternalToken } from '@paymentsim/http';

/**
 * Bankanın BÜTÜN endpoint'leri iç endpoint: sadece payment-service çağırır.
 * app.js'te '/internal' altına bağlanır → '/authorize' dışarıdan '/internal/authorize'.
 */
export function createInternalRouter({ internalToken, authorizationController }) {
  const router = Router();

  router.use(requireInternalToken(internalToken));

  router.post('/authorize', authorizationController.authorize);
  // Reconciliation: "bu reference'a ne oldu?" (bulunamazsa reddedildi olarak kapatır)
  router.post('/authorizations/:reference', authorizationController.resolve);
  // Otel modeli: bloke → çek (capture) / bırak (void); çekilmişse geri ver (refund)
  router.post('/authorizations/:reference/capture', authorizationController.capture);
  router.post('/authorizations/:reference/void', authorizationController.void);
  router.post('/authorizations/:reference/refunds', authorizationController.refund);

  return router;
}
