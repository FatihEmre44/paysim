import { AppError } from '@paymentsim/http';

/** Idempotency-Key header'ı zorunlu (ARCHITECTURE.md 8.3). Genelde bir UUID olur. */
export function requireIdempotencyKey(req) {
  const key = req.get('idempotency-key');

  if (!key) {
    throw new AppError(
      400,
      'idempotency_key_required',
      "Idempotency-Key header'ı gerekli (ör. rastgele bir UUID)",
    );
  }
  if (key.length > 255) {
    throw new AppError(
      400,
      'idempotency_key_too_long',
      'Idempotency-Key en fazla 255 karakter olabilir',
    );
  }

  return key;
}
