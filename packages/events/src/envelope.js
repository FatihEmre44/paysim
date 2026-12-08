import { randomUUID } from 'node:crypto';

/**
 * Bütün event'lerin ortak "zarfı":
 *
 *   {
 *     eventId:    "7877292b-...",        → benzersiz ID; consumer tekrar kontrolünü (inbox) bununla yapar
 *     type:       "PaymentSucceeded",    → ne oldu?
 *     version:    1,                     → event'in şekli ileride değişirse eski/yeni ayırt etmek için
 *     occurredAt: "2026-12-08T10:15:00Z",→ ne zaman oldu? (UTC)
 *     payload:    { ... }                → asıl içerik; her event tipinde farklı
 *   }
 *
 * Yeni bir event oluştururken eventId ve occurredAt otomatik doldurulur.
 */
export function createEvent(type, version, payload) {
  return {
    eventId: randomUUID(),
    type,
    version,
    occurredAt: new Date().toISOString(),
    payload,
  };
}
