/**
 * Bilerek fırlattığımız, "beklenen" hatalar.
 *
 *   throw new AppError(404, 'merchant_not_found', 'Merchant bulunamadı');
 *
 * Bunun dışındaki her hata (bug, veritabanı kopması vs.) "beklenmeyen" hatadır
 * ve dışarıya detayı gösterilmeden 500 olarak döner.
 */
export class AppError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'AppError';
    this.status = status; // HTTP durum kodu: 400, 404, 409...
    this.code = code; // programların okuyacağı kod: 'merchant_not_found'
  }
}

/**
 * Bütün hata cevapları bu tek formatta döner: { "error": { "code", "message" } }
 * Doğrulama hatalarında hangi alanın neden reddedildiği `details` içinde gelir.
 */
export function sendError(res, status, code, message, details) {
  res.status(status).json({ error: { code, message, details } });
}

/** Hiçbir route eşleşmezse en sona düşen istek buraya gelir. */
export function notFoundHandler(req, _res, next) {
  next(new AppError(404, 'route_not_found', `${req.method} ${req.path} bulunamadı`));
}

/**
 * Bütün hataların son durağı.
 * Express 5'te async route'larda fırlatılan hatalar da otomatik buraya gelir.
 *
 * Express bir middleware'in hata yakalayıcı olduğunu PARAMETRE SAYISINDAN anlar:
 * 4 parametre (err, req, res, next) olmalı — kullanmasak bile _next'i silemeyiz.
 */
export function createErrorHandler(logger) {
  return function errorHandler(err, _req, res, _next) {
    // 1) Bizim bilerek fırlattığımız hatalar
    if (err instanceof AppError) {
      return sendError(res, err.status, err.code, err.message);
    }

    // 2) Zod doğrulama hataları: istek kurallara uymuyor → 400
    //    details örneği: [{ "field": "email", "message": "Geçerli bir e-posta girin" }]
    //    Not: `instanceof z.ZodError` yerine isme bakıyoruz; bu paket zod'u import etmek
    //    zorunda kalmıyor ve servisin zod kopyasından bağımsız çalışıyor.
    if (err?.name === 'ZodError' && Array.isArray(err.issues)) {
      const details = err.issues.map((issue) => ({
        field: issue.path.join('.'),
        message: issue.message,
      }));
      return sendError(res, 400, 'validation_error', 'İstek geçersiz', details);
    }

    // 3) express.json()'un fırlattığı hatalar: bunlar İSTEMCİNİN hatası (4xx), bizim değil.
    //    Not: err.body ham isteği içerir (kart numarası olabilir) — bu yüzden loglamıyoruz.
    //    `?.` → err null/undefined olsa bile patlamaz, sadece undefined döner
    if (err?.type === 'entity.parse.failed') {
      return sendError(res, 400, 'invalid_json', 'İstek gövdesi geçerli bir JSON değil');
    }
    if (err?.type === 'entity.too.large') {
      return sendError(res, 413, 'payload_too_large', 'İstek gövdesi çok büyük');
    }

    // 4) Beklenmeyen hata: detayını LOGA yaz, dışarıya ASLA gösterme
    //    (stack trace, SQL sorgusu vs. saldırgana bilgi verir)
    logger.error({ err }, 'beklenmeyen hata');
    return sendError(res, 500, 'internal_error', 'Beklenmeyen bir hata oluştu');
  };
}
