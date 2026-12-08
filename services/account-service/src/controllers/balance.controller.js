export function createBalanceController({ balanceService }) {
  return {
    /**
     * GET /merchants/me/balance
     * "me" = isteği yapan kafe. Hangi kafe olduğunu URL'den değil, gateway'in
     * eklediği kimlikten (req.merchantId) alıyoruz → kafe sadece KENDİ bakiyesini görebilir.
     */
    async getMyBalance(req, res) {
      const balance = await balanceService.getBalance(req.merchantId);
      res.json(balance);
    },
  };
}
