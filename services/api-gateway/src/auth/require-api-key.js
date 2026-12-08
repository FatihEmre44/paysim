import { AppError } from '@paymentsim/http';

/**
 * API key isteyen endpoint'lerin önüne konan middleware.
 *
 * Kafe key'ini Stripe'taki gibi gönderir:
 *   Authorization: Bearer sk_test_...
 *
 * Akış:
 *   1. Header'dan key'i al (yoksa 401)
 *   2. Cache'e bak → varsa account-service'e HİÇ GİTME
 *   3. Yoksa account-service'e sor → geçerliyse cache'e yaz
 *   4. req.merchantId = "mer_..." → proxy bunu servise x-merchant-id olarak iletir
 */
export function createRequireApiKey({ apiKeyCache, accountClient, logger }) {
  return async function requireApiKey(req, _res, next) {
    const apiKey = extractBearerToken(req.get('authorization'));
    if (!apiKey) {
      throw new AppError(
        401,
        'missing_api_key',
        "Authorization: Bearer <API key> header'ı gerekli",
      );
    }

    let merchantId = await apiKeyCache.get(apiKey);

    if (merchantId) {
      logger.debug({ merchantId }, "api key cache'ten bulundu");
    } else {
      merchantId = await accountClient.verifyApiKey(apiKey);
      if (!merchantId) {
        throw new AppError(401, 'invalid_api_key', 'API key geçersiz');
      }
      await apiKeyCache.set(apiKey, merchantId);
      logger.debug({ merchantId }, "api key account-service'ten doğrulandı");
    }

    req.merchantId = merchantId;
    next();
  };
}

/** "Bearer sk_test_abc" → "sk_test_abc". Format yanlışsa null. */
function extractBearerToken(header) {
  if (!header) return null;
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) return null;
  return token;
}
