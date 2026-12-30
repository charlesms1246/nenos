import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Checks the signature and returns only what is safe to keep. Card and payment codes in the
 * event are dropped here. An event is a hint to look at Vibed again, never a fact by itself.
 */
export function readWebhook(raw: Buffer, signature: string | undefined, secret: string) {
  if (!secret) throw new Error("webhook secret is not set");
  const want = createHmac("sha256", secret).update(raw).digest();
  const got = Buffer.from(signature ?? "", "hex");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  const e = JSON.parse(raw.toString("utf8"));
  if (typeof e.id !== "string" || typeof e.type !== "string") return null;
  const id = (v: unknown) => (typeof v === "string" ? v : null);
  return {
    id: e.id as string,
    type: e.type as string,
    cardId: id(e.data?.card_id) ?? id(e.data?.payment?.card_id),
    paymentId: id(e.data?.payment?.id),
  };
}
