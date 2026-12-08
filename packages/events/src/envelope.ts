import { randomUUID } from 'node:crypto';
import { z } from 'zod';

/**
 * Bütün event'lerin ortak "zarfı".
 *
 *   eventId    → benzersiz ID. Consumer tarafında tekrar kontrolü (inbox) bununla yapılır.
 *   type       → ne oldu? (örn. "PaymentSucceeded")
 *   version    → event'in şekli ileride değişirse eski/yeni mesajları ayırt etmek için
 *   occurredAt → olayın gerçekleştiği an (ISO 8601, UTC)
 *   payload    → asıl içerik; her event tipinde farklı
 */
export const envelopeSchema = <TType extends string, TPayload extends z.ZodType>(
  type: TType,
  version: number,
  payload: TPayload,
) =>
  z.object({
    eventId: z.uuid(),
    type: z.literal(type),
    version: z.literal(version),
    occurredAt: z.iso.datetime(),
    payload,
  });

/** Zarfı doldurup yeni bir event oluşturur. eventId ve occurredAt otomatik verilir. */
export function createEvent<TType extends string, TVersion extends number, TPayload>(
  type: TType,
  version: TVersion,
  payload: TPayload,
): { eventId: string; type: TType; version: TVersion; occurredAt: string; payload: TPayload } {
  return {
    eventId: randomUUID(),
    type,
    version,
    occurredAt: new Date().toISOString(),
    payload,
  };
}
