import { describe, expect, it } from "vitest";
import { extractMessages, messageTime, toInboundType, webhookPayloadSchema } from "./types";

const payload = {
  object: "whatsapp_business_account",
  entry: [
    {
      id: "WABA_ID",
      changes: [
        {
          field: "messages",
          value: {
            messaging_product: "whatsapp",
            metadata: { display_phone_number: "15550001111", phone_number_id: "PHONE_ID" },
            contacts: [{ profile: { name: "Asha" }, wa_id: "919876543210" }],
            messages: [
              {
                from: "919876543210",
                id: "wamid.TEXT",
                timestamp: "1765540800",
                type: "text",
                text: { body: "hello" },
                some_future_field: { x: 1 },
              },
              {
                from: "919876543210",
                id: "wamid.DOC",
                timestamp: "1765540801",
                type: "document",
                document: { id: "MEDIA", mime_type: "application/pdf", filename: "a.pdf", caption: "c" },
              },
            ],
          },
        },
        {
          field: "messages",
          value: {
            messaging_product: "whatsapp",
            statuses: [{ id: "wamid.OUT", status: "delivered", timestamp: "1", recipient_id: "919876543210" }],
          },
        },
      ],
    },
  ],
};

describe("webhook payload", () => {
  it("parses messages, contacts and statuses, keeping unknown fields", () => {
    const parsed = webhookPayloadSchema.parse(payload);
    const msg = parsed.entry[0].changes[0].value.messages![0];
    expect(msg.text?.body).toBe("hello");
    expect((msg as Record<string, unknown>).some_future_field).toEqual({ x: 1 });
    expect(parsed.entry[0].changes[1].value.statuses![0].status).toBe("delivered");
  });

  it("extracts messages with display names and ignores status-only changes", () => {
    const out = extractMessages(webhookPayloadSchema.parse(payload));
    expect(out.map((m) => m.message.id)).toEqual(["wamid.TEXT", "wamid.DOC"]);
    expect(out[0].displayName).toBe("Asha");
    expect(out[1].message.document?.filename).toBe("a.pdf");
  });

  it("rejects a payload without entries", () => {
    expect(webhookPayloadSchema.safeParse({ object: "x" }).success).toBe(false);
  });
});

describe("toInboundType", () => {
  it("maps known types and falls back to other", () => {
    expect(toInboundType("audio")).toBe("audio");
    expect(toInboundType("sticker")).toBe("other");
  });
});

describe("messageTime", () => {
  const now = new Date("2026-12-12T12:00:00Z");
  it("parses unix seconds", () => {
    expect(messageTime("1765540800", now).toISOString()).toBe("2025-12-12T12:00:00.000Z");
  });
  it("clamps future timestamps and falls back to now on garbage", () => {
    expect(messageTime("99999999999", now)).toEqual(now);
    expect(messageTime("abc", now)).toEqual(now);
    expect(messageTime("", now)).toEqual(now);
  });
});
