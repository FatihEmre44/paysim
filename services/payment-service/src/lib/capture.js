/**
 * Otel modeli kuralları: banka onay verince para hemen mi çekilir, yoksa bloke mi edilir?
 * Confirm ve reconciliation AYNI kuralı kullanır → tek yerde.
 */

// Bloke en fazla bu kadar bekler; kafe bu sürede capture demezse ödeme otomatik iptal edilir
// ve müşterinin parası serbest kalır. Süre: 5 gün.
export const CAPTURE_WINDOW_MS = 5 * 24 * 60 * 60 * 1000;

/**
 * Bankanın cevabından sonra ödemenin yeni hâli (veritabanına yazılacak alanlar).
 *
 *   ret                → requires_payment_method (başka kartla denenebilir)
 *   onay + automatic   → succeeded               (para çekildi)
 *   onay + manual      → requires_capture        (para bloke; captureBefore'a kadar karar bekleniyor)
 */
export function intentAfterBankAnswer({ approved, declineCode, captureMethod }, now = new Date()) {
  if (!approved) {
    return { status: 'requires_payment_method', lastPaymentErrorCode: declineCode };
  }
  if (captureMethod === 'manual') {
    return {
      status: 'requires_capture',
      lastPaymentErrorCode: null,
      captureBefore: new Date(now.getTime() + CAPTURE_WINDOW_MS),
    };
  }
  return { status: 'succeeded', lastPaymentErrorCode: null };
}
