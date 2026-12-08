import { Router } from 'express';
import { requireGatewayIdentity } from '@paymentsim/http';

/**
 * Kimliği doğrulanmış kafelerin endpoint'leri.
 * requireGatewayIdentity → istek gateway'den gelmeli ve x-merchant-id taşımalı.
 */
export function createBalanceRouter({ internalToken, balanceController }) {
  const router = Router();

  router.get(
    '/merchants/me/balance',
    requireGatewayIdentity(internalToken),
    balanceController.getMyBalance,
  );

  return router;
}
