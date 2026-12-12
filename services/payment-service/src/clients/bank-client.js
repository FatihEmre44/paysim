/**
 * bank-simulator ile konuşan istemci.
 * Gateway'deki account-client.js ile aynı fikir: bir servis, başka bir servisi fetch ile çağırıyor.
 *
 * Bir hata olduğunda tek önemli soru: "Banka parayı çekmiş olabilir mi?"
 *   - Kesin çekmedi           → BankUnavailableError   (ödemeyi geri almak güvenli)
 *   - Çekmiş de olabilir      → BankResultUnknownError (geri almak GÜVENLİ DEĞİL)
 */

/**
 * Banka parayı KESİN çekmedi:
 *   - bağlantı en baştan reddedildi (banka kapalı) → istek bankaya hiç ulaşmadı
 *   - banka 5xx döndü → bank-simulator hata verince transaction'ı geri alıyor
 */
export class BankUnavailableError extends Error {
  constructor(cause) {
    super('Bankaya ulaşılamadı');
    this.name = 'BankUnavailableError';
    this.cause = cause;
  }
}

/**
 * İstek bankaya gitmiş olabilir ama cevabı alamadık (5 sn zaman aşımı, bağlantı yarıda koptu).
 * Banka parayı çekmiş de olabilir, çekmemiş de: BİLMİYORUZ.
 */
export class BankResultUnknownError extends Error {
  constructor(cause) {
    super('Bankanın cevabı alınamadı');
    this.name = 'BankResultUnknownError';
    this.cause = cause;
  }
}

export function createBankClient({ baseUrl, internalToken }) {
  return {
    /**
     * "Bu karttan şu kadar çekebilir miyim?"
     *   → { approved: true,  authorizationId }
     *   → { approved: false, authorizationId, declineCode }
     *   → BankUnavailableError veya BankResultUnknownError fırlatır
     *
     * reference: attempt ID'si. Aynı reference ile tekrar sorulursa banka TEKRAR çekmez,
     * ilk cevabı verir (bank-simulator'daki idempotency).
     */
    async authorize({ reference, card, amount }) {
      let response;
      let body;
      try {
        response = await fetch(`${baseUrl}/internal/authorize`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-internal-token': internalToken,
          },
          body: JSON.stringify({
            reference,
            cardNumber: card.number,
            expMonth: card.expMonth,
            expYear: card.expYear,
            cvc: card.cvc,
            amount,
          }),
          signal: AbortSignal.timeout(5000), // banka takılırsa sonsuza kadar bekleme
        });
        // Gövde okunurken de zaman aşımı veya kopma olabilir, o yüzden try'ın içinde
        body = await response.text();
      } catch (err) {
        if (neverReachedBank(err)) throw new BankUnavailableError(err);
        throw new BankResultUnknownError(err);
      }

      if (response.status >= 500) {
        throw new BankUnavailableError(new Error(`banka ${response.status} döndü`));
      }

      if (!response.ok) {
        // 400/403/409: bankaya YANLIŞ istek göndermişiz → bu bizim hatamız, gizlemeyelim (500)
        throw new Error(`bank-simulator beklenmeyen cevap verdi: ${response.status}`);
      }

      return JSON.parse(body);
    },
  };
}

/**
 * Bağlantı daha kurulamadan mı başarısız oldu?
 * Node'un fetch'i bu durumda hatanın içine sistemin hata kodunu koyar:
 *   ECONNREFUSED → o portta kimse dinlemiyor (banka kapalı)
 *   ENOTFOUND    → adres bulunamadı
 */
function neverReachedBank(err) {
  const code = err.cause?.code;
  return code === 'ECONNREFUSED' || code === 'ENOTFOUND';
}
