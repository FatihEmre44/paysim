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
  // Bankaya POST atar, cevabın gövdesini döner. Hata olursa yukarıdaki iki hatadan birini fırlatır.
  async function post(path, payload) {
    let response;
    let body;
    try {
      response = await fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-internal-token': internalToken,
        },
        body: JSON.stringify(payload),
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
  }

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
    async authorize({ reference, card, amount, capture = true }) {
      return post('/internal/authorize', {
        reference,
        cardNumber: card.number,
        expMonth: card.expMonth,
        expYear: card.expYear,
        cvc: card.cvc,
        amount,
        capture, // false → banka sadece bloke eder, sonra capture/void bekler
      });
    },

    /**
     * Bloke edilen parayı çek / blokeyi kaldır. reference: onaylanan denemenin ID'si (att_...).
     * İkisi de tekrar gönderilmeye güvenli: banka aynı işi iki kez yapmaz, aynı cevabı verir.
     *   → { authorizationId, status: 'captured' | 'released' }
     */
    async capture(reference) {
      return post(`/internal/authorizations/${encodeURIComponent(reference)}/capture`, {});
    },

    async void(reference) {
      return post(`/internal/authorizations/${encodeURIComponent(reference)}/void`, {});
    },

    /**
     * Çekilmiş paranın `amount` kadarını karta geri ver.
     *   reference: hangi çekim (att_...), refundId: hangi iade (ref_...)
     *   → { approved: true,  bankRefundId }
     *   → { approved: false, bankRefundId, declineCode }   kesin ret, tekrar denemek işe yaramaz
     * Aynı refundId tekrar gönderilirse banka iadeyi TEKRAR yapmaz, ilk cevabı verir.
     */
    async refund({ reference, refundId, amount }) {
      return post(`/internal/authorizations/${encodeURIComponent(reference)}/refunds`, {
        refundId,
        amount,
      });
    },

    /**
     * RECONCILIATION: "Bu reference'a ne oldu?"
     *   → { approved: true,  authorizationId }                 para çekilmiş
     *   → { approved: false, authorizationId, declineCode }    çekilmemiş
     *     (banka hiç görmediyse declineCode 'expired_attempt_time' — banka reference'ı kapatır,
     *      geç kalan istek artık para çekemez)
     *   → hata fırlatırsa: cevap yok, sonra tekrar sorulur
     *
     * last4 + amount: banka "reddedildi" satırını yazarken bunlara ihtiyaç duyuyor.
     */
    async resolve({ reference, last4, amount }) {
      return post(`/internal/authorizations/${encodeURIComponent(reference)}`, { last4, amount });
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
