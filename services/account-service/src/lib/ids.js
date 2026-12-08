import { randomBytes } from 'node:crypto';

/**
 * Stripe tarzı önekli ID üretir.
 *
 *   newId('mer') → "mer_3f9a1c0b7e2d4a6f8b1c3d5e"
 *
 * Önek sayesinde bir ID'ye bakınca neyin ID'si olduğu anlaşılır (loglarda çok işe yarar).
 * 12 rastgele byte = 24 hex karakter → tahmin edilemez ve çakışma ihtimali yok denecek kadar az.
 */
export function newId(prefix) {
  return `${prefix}_${randomBytes(12).toString('hex')}`;
}
