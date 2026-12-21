/**
 * SAHTE BANKA: gerçek bank-client'ın yerine geçer (aynı fonksiyonlar, aynı hatalar).
 *
 * Neden sahte? "İstek bankaya gitti ama cevap gelirken bağlantı koptu" gibi durumları
 * gerçek bank-simulator'a istediğimiz an yaptıramayız. Sahte bankaya ne yapacağını biz söylüyoruz:
 *
 *   createFakeBank(['approve'])              → her soruya: onay
 *   createFakeBank(['unknown', 'approve'])   → 1. soru: cevap kayboldu, 2. soru: onay
 *   createFakeBank(['decline:insufficient_funds'])
 *
 * Senaryo biterse son adım tekrarlanır.
 * bank.calls → bankaya gelen bütün sorular (kaç kez soruldu, hangi reference ile)
 *
 * Bütün fonksiyonlar (authorize: "çek", resolve: "ne oldu?", capture, void) aynı senaryodan
 * cevap verir. capture/void için 'approve' = "tamam, yapıldı".
 */
import { BankResultUnknownError, BankUnavailableError } from '../../src/clients/bank-client.js';

export function createFakeBank(script) {
  const calls = [];

  // Sıradaki senaryo adımını oynar
  function answer(request) {
    calls.push(request);
    const step = script[Math.min(calls.length - 1, script.length - 1)];

    if (step === 'approve') {
      return { approved: true, authorizationId: `auth_test_${calls.length}` };
    }
    if (step.startsWith('decline:')) {
      const declineCode = step.slice('decline:'.length);
      return { approved: false, authorizationId: `auth_test_${calls.length}`, declineCode };
    }
    if (step === 'unavailable') {
      // Banka kapalı, istek hiç ulaşmadı → para KESİN çekilmedi
      throw new BankUnavailableError(new Error('sahte banka: bağlantı reddedildi'));
    }
    if (step === 'unknown') {
      // İstek gitti, cevap gelmedi → para çekildi mi BİLMİYORUZ
      throw new BankResultUnknownError(new Error('sahte banka: cevap yolda kayboldu'));
    }
    throw new Error(`sahte banka: bilinmeyen adım "${step}"`);
  }

  return {
    calls,

    async authorize(request) {
      return answer(request);
    },

    // Reconciliation sorusu: "bu reference'a ne oldu?"
    async resolve(request) {
      return answer(request);
    },

    // Bloke → çek / bırak. bank.calls'ta { action, reference } olarak görünür.
    async capture(reference) {
      const { authorizationId } = answer({ action: 'capture', reference });
      return { authorizationId, status: 'captured' };
    },

    async void(reference) {
      const { authorizationId } = answer({ action: 'void', reference });
      return { authorizationId, status: 'released' };
    },

    // İade: 'approve' → yapıldı, 'decline:x' → kesin ret
    async refund(request) {
      const { approved, declineCode } = answer({ action: 'refund', ...request });
      return { bankRefundId: `bref_test_${calls.length}`, approved, declineCode };
    },
  };
}
