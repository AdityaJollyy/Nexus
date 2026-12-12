import { z } from "zod";

/**
 * Zod schemas for the WhatsApp Cloud API webhook payload. Only the fields we
 * use are declared; every object is loose (unknown fields pass through) so
 * new fields from Meta never break parsing.
 */

const mediaFields = {
  id: z.string(),
  mime_type: z.string().optional(),
  sha256: z.string().optional(),
  caption: z.string().optional(),
};

export const inboundMessageSchema = z.looseObject({
  id: z.string().min(1),
  from: z.string().min(1),
  timestamp: z.string(), // unix seconds, as a string
  type: z.string(),
  text: z.looseObject({ body: z.string() }).optional(),
  image: z.looseObject(mediaFields).optional(),
  document: z.looseObject({ ...mediaFields, filename: z.string().optional() }).optional(),
  audio: z.looseObject({ ...mediaFields, voice: z.boolean().optional() }).optional(),
});
export type InboundMessage = z.infer<typeof inboundMessageSchema>;

export const contactSchema = z.looseObject({
  wa_id: z.string(),
  profile: z.looseObject({ name: z.string().optional() }).optional(),
});

export const statusSchema = z.looseObject({
  id: z.string(),
  status: z.string(),
  timestamp: z.string().optional(),
  recipient_id: z.string().optional(),
});

export const changeValueSchema = z.looseObject({
  messaging_product: z.string().optional(),
  metadata: z
    .looseObject({
      display_phone_number: z.string().optional(),
      phone_number_id: z.string().optional(),
    })
    .optional(),
  contacts: z.array(contactSchema).optional(),
  messages: z.array(inboundMessageSchema).optional(),
  statuses: z.array(statusSchema).optional(),
});
export type ChangeValue = z.infer<typeof changeValueSchema>;

export const webhookPayloadSchema = z.looseObject({
  object: z.string(),
  entry: z.array(
    z.looseObject({
      id: z.string().optional(),
      changes: z.array(
        z.looseObject({
          field: z.string(),
          value: changeValueSchema,
        }),
      ),
    }),
  ),
});
export type WebhookPayload = z.infer<typeof webhookPayloadSchema>;

/** Maps Meta's message type to our `inbound_type` enum. */
export function toInboundType(type: string): "text" | "image" | "document" | "audio" | "other" {
  return type === "text" || type === "image" || type === "document" || type === "audio" ? type : "other";
}

/** Meta's unix-seconds timestamp as a Date, clamped to `now` (never in the future). Falls back to `now`. */
export function messageTime(timestamp: string, now: Date): Date {
  const seconds = Number(timestamp);
  if (!Number.isFinite(seconds) || seconds <= 0) return now;
  return new Date(Math.min(seconds * 1000, now.getTime()));
}

/** Every inbound message in the payload, paired with the sender's profile name if present. */
export function extractMessages(payload: WebhookPayload): { message: InboundMessage; displayName: string | null }[] {
  const out: { message: InboundMessage; displayName: string | null }[] = [];
  for (const entry of payload.entry) {
    for (const change of entry.changes) {
      if (change.field !== "messages") continue;
      const { messages = [], contacts = [] } = change.value; // `statuses` (receipts) are ignored
      for (const message of messages) {
        const name = contacts.find((c) => c.wa_id === message.from)?.profile?.name?.trim();
        out.push({ message, displayName: name || null });
      }
    }
  }
  return out;
}
