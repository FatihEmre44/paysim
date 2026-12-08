import { AppError } from '@paymentsim/http';

/**
 * account-service ile konuşan küçük istemci.
 * İlk kez bir servis, başka bir servisi KENDİ KODUYLA (fetch) çağırıyor.
 */
export function createAccountClient({ baseUrl, internalToken }) {
  return {
    /**
     * "Bu API key kimin?"
     *   geçerliyse → merchantId (string)
     *   geçersizse → null
     *   account-service'e ulaşılamazsa → AppError 502
     */
    async verifyApiKey(apiKey) {
      let response;
      try {
        response = await fetch(`${baseUrl}/internal/api-keys/verify`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-internal-token': internalToken, // /internal uçları bunu istiyor
          },
          body: JSON.stringify({ apiKey }),
          // account-service takılırsa sonsuza kadar beklemeyelim
          signal: AbortSignal.timeout(3000),
        });
      } catch {
        // Bağlantı reddedildi veya 3 saniyede cevap gelmedi
        throw new AppError(502, 'service_unavailable', 'Servis şu anda kullanılamıyor');
      }

      if (response.status === 401) return null;

      if (!response.ok) {
        // 401 dışında beklenmeyen bir cevap (403 = token yanlış ayarlanmış, 500 vb.)
        throw new AppError(502, 'service_unavailable', 'Servis şu anda kullanılamıyor');
      }

      const body = await response.json();
      return body.merchantId;
    },
  };
}
