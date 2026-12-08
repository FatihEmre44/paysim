import { AppError } from './errors.js';
import { requireInternalToken } from './internal-auth.js';

/**
 * Gateway üzerinden gelen, API key'i doğrulanmış istekler için middleware.
 * (account-service'te bakiye, ileride payment-service'te ödeme endpoint'leri kullanacak.)
 *
 * Gateway, API key'i doğruladıktan sonra isteğe iki header ekler:
 *   x-internal-token: <INTERNAL_TOKEN>   → "bu istek gerçekten gateway'den geliyor"
 *   x-merchant-id:    mer_...            → "ve şu kafeye ait"
 *
 * x-merchant-id'ye SADECE token doğruysa güvenebiliriz. Token kontrolü olmasaydı,
 * servise doğrudan ulaşan biri "x-merchant-id: başkasının-id'si" yazıp kendini
 * başka bir kafe gibi gösterebilirdi.
 *
 * Başarılı olursa req.merchantId dolu olur.
 */
export function requireGatewayIdentity(internalToken) {
  const checkInternalToken = requireInternalToken(internalToken);

  return function gatewayIdentity(req, res, next) {
    // 1) Önce token: istek gateway'den mi geliyor?
    checkInternalToken(req, res, (err) => {
      if (err) return next(err);

      // 2) Sonra kimlik: hangi kafe?
      const merchantId = req.get('x-merchant-id');
      if (!merchantId) {
        return next(new AppError(401, 'unauthenticated', 'Kimlik doğrulanamadı'));
      }

      req.merchantId = merchantId;
      next();
    });
  };
}
