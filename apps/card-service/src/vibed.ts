import { createHash, createPrivateKey, createPublicKey } from "node:crypto";
import { getAddressDecoder } from "@solana/kit";
import { fromBase, needs, parseExact, percentOf, toBase } from "./money.ts";

export type CardType = "standard" | "online";
export type PaymentStatus =
  | "waiting" | "paid" | "processing" | "completed" | "failed" | "expired" | "underpaid";

export interface Payment {
  id: string;
  /** "card" orders a new card. */
  kind: "card" | "topup";
  status: PaymentStatus;
  cardId: string | null;
  /** Null when the response leaves the field out. */
  amount: bigint | null;
  payAmount: bigint | null;
  payAddress: string | null;
  received: bigint | null;
  expiresAt: number | null;
}

export interface Card {
  id: string;
  status: string;
  last4: string | null;
  balance: bigint | null;
  frozen: boolean;
  activationPending: boolean;
  type: CardType;
}

export interface Purchase {
  id: string;
  description: string;
  /** Signed decimal text, for display. */
  amountUsd: string;
  status: string;
  declineReason: string | null;
  date: string;
}

interface Prices { card: bigint; percent: string; fixed: bigint; firstMin: bigint; min: bigint }
export type Pricing = Record<CardType, Prices>;

export class VibedError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const money = (v: unknown): bigint | null => (typeof v === "string" ? toBase(v) : null);
const text = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

const STATUSES = new Set(["waiting", "paid", "processing", "completed", "failed", "expired", "underpaid"]);

/**
 * Vibed's sandbox gives no Solana address, so test money goes to one made from the payment's id, the same each time it is asked for.
 * Anyone could work out its key: only for money that is worth nothing.
 */
function sandboxAddress(id: string): string {
  const seed = createHash("sha256").update(`nenos sandbox payment ${id}`).digest();
  const key = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]), format: "der", type: "pkcs8" });
  return getAddressDecoder().decode(createPublicKey(key).export({ format: "der", type: "spki" }).subarray(-32));
}

function payment(j: any): Payment {
  if (!text(j.id) || !STATUSES.has(j.status)) throw new Error("unexpected payment from Vibed");
  if (j.pay_currency !== undefined && j.pay_currency !== "USDC") throw new Error("payment is not in USDC");
  if (j.pay_network !== undefined && j.pay_network !== "solana") throw new Error("payment is not on Solana");
  return {
    id: j.id,
    kind: j.purpose === "card" ? "card" : "topup",
    status: j.status,
    cardId: text(j.card_id),
    amount: money(j.amount_usd),
    payAmount: money(j.pay_amount),
    payAddress: j.livemode === false && j.pay_address === "SANDBOX-no-real-address" ? sandboxAddress(j.id) : text(j.pay_address),
    received: money(j.received_usdc),
    expiresAt: text(j.expires_at) ? Date.parse(j.expires_at) : null,
  };
}

function card(j: any): Card {
  if (!text(j.id)) throw new Error("unexpected card from Vibed");
  return {
    id: j.id,
    status: String(j.status),
    last4: text(j.last4),
    balance: money(j.balance_usd),
    frozen: j.frozen === true || j.status === "frozen",
    activationPending: j.activation_pending === true,
    type: j.type === "online" ? "online" : "standard",
  };
}

export class Vibed {
  #base: string;
  #key: string;
  constructor(base: string, key: string) {
    this.#base = base;
    this.#key = key;
  }

  async #call(method: string, path: string, body?: object, idempotencyKey?: string): Promise<any> {
    const res = await fetch(this.#base + path, {
      method,
      headers: {
        authorization: `Bearer ${this.#key}`,
        ...(body && { "content-type": "application/json" }),
        ...(idempotencyKey && { "idempotency-key": idempotencyKey }),
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    const raw = await res.text();
    let json: any;
    try {
      json = parseExact(raw);
    } catch {
      // The body may hold card details, so it never goes into the message.
      throw new VibedError(res.status, "BAD_RESPONSE", `Vibed answered ${res.status} without JSON`);
    }
    if (!res.ok) {
      throw new VibedError(res.status, json?.error?.code ?? "UNKNOWN", json?.error?.message ?? `Vibed answered ${res.status}`);
    }
    return json;
  }

  async pricing(): Promise<Pricing> {
    const j = await this.#call("GET", "/pricing");
    const read = (p: any, firstMin: string): Prices => ({
      card: toBase(p.card_issue_usd),
      percent: p.topup_fee_percent,
      fixed: toBase(p.topup_fixed_fee_usd),
      firstMin: toBase(p.first_topup_min_usd ?? firstMin),
      min: toBase(p.topup_min_usd),
    });
    // The live answer leaves out the first-load minimum, so the documented one is the fallback.
    return { standard: read(j, "10"), online: read(j.online_card, j.online_card.topup_min_usd) };
  }

  async createTopup(key: string, cardId: string, amount: bigint, clientRef: string): Promise<Payment> {
    return payment(await this.#call("POST", "/payments", {
      type: "topup", card_id: cardId, amount_usd: Number(fromBase(amount)), client_ref: clientRef,
    }, key));
  }

  async createCard(key: string, type: CardType, amount: bigint, clientRef: string, phone?: string): Promise<Payment> {
    return payment(await this.#call("POST", "/payments", {
      type: "card", card_type: type, amount_usd: Number(fromBase(amount)), client_ref: clientRef,
      ...(phone && { phone }),
    }, key));
  }

  async payment(id: string): Promise<Payment> {
    return payment(await this.#call("GET", `/payments/${encodeURIComponent(id)}`));
  }

  /** Ids of the newest payments. The list may leave out their addresses. */
  async recentPayments(): Promise<string[]> {
    return (await this.#call("GET", "/payments?limit=200")).data.map((p: any) => String(p.id));
  }

  /** Test keys only: tells the sandbox that the money for a payment has arrived. */
  async sandboxPay(id: string): Promise<void> {
    await this.#call("POST", `/sandbox/payments/${encodeURIComponent(id)}/pay`, {});
  }

  async card(id: string): Promise<Card> {
    return card(await this.#call("GET", `/cards/${encodeURIComponent(id)}`));
  }

  /** Card details. Pass the result straight to the holder; never log or store it. */
  async reveal(id: string): Promise<Record<string, string>> {
    const j = await this.#call("GET", `/cards/${encodeURIComponent(id)}?reveal=true`);
    const out: Record<string, string> = {};
    for (const k of ["number", "cvv", "expiry", "name", "billing_address", "details_url"]) {
      if (text(j[k])) out[k] = j[k];
    }
    return out;
  }

  /** One-time codes. Same rule as reveal. */
  async codes(id: string): Promise<{ code: string; kind: string; receivedAt: string }[]> {
    const j = await this.#call("GET", `/cards/${encodeURIComponent(id)}/codes`);
    return j.codes.map((c: any) => ({ code: String(c.code), kind: c.kind, receivedAt: c.received_at }));
  }

  /** Same rule as reveal. `link` is null when the holder has to add the card by hand. */
  async walletLink(id: string): Promise<{ link: string | null }> {
    const j = await this.#call("POST", `/cards/${encodeURIComponent(id)}/wallet-code`, {});
    return { link: j.status === "link" ? text(j.wallet_link) : null };
  }

  async setFrozen(id: string, frozen: boolean): Promise<void> {
    await this.#call("POST", `/cards/${encodeURIComponent(id)}/${frozen ? "freeze" : "unfreeze"}`, {});
  }

  async purchases(id: string): Promise<{ stale: boolean; rows: Purchase[] }> {
    const j = await this.#call("GET", `/cards/${encodeURIComponent(id)}/transactions`);
    return {
      stale: j.stale === true,
      rows: j.data.map((t: any) => ({
        id: String(t.id), description: t.description ?? "", amountUsd: t.amount_usd,
        status: t.status, declineReason: t.decline_reason ?? null, date: t.date,
      })),
    };
  }

  async balance(): Promise<bigint> {
    return toBase((await this.#call("GET", "/balance")).balance_usd);
  }

  /** The newest changes of our own balance. Each row carries the reference that we gave with the payment. */
  async ledger(): Promise<{ id: string; type: string; amountUsd: string; cardId: string | null; clientRef: string | null; status: string }[]> {
    const j = await this.#call("GET", "/ledger?limit=500");
    return j.data.map((r: any) => ({
      id: String(r.id), type: r.type, amountUsd: r.amount_usd,
      cardId: text(r.card_id), clientRef: text(r.client_ref), status: r.status,
    }));
  }
}

const CENT = 10_000n;
/** Vibed rounds its prices up to a cent. How it rounds a partner's fee is not known: up is the most it can be. */
const upToCent = (amount: bigint) => ((amount + CENT - 1n) / CENT) * CENT;
export const partnerFee = (onCard: bigint, bps: number) => upToCent((onCard * BigInt(bps) + 9_999n) / 10_000n);

export interface Quote { onCard: bigint; cardPrice: bigint; vibedFee: bigint; ourFee: bigint; total: bigint }

export function quote(p: Pricing, type: CardType, amount: bigint, newCard: boolean, partnerFeeBps: number): Quote {
  const t = p[type];
  const min = newCard ? t.firstMin : t.min;
  if (amount < min) throw new Error(`The smallest load is ${needs(min)}.`);
  const cardPrice = newCard ? t.card : 0n;
  const vibedFee = upToCent(amount + percentOf(amount, t.percent) + t.fixed) - amount;
  const ourFee = partnerFee(amount, partnerFeeBps);
  return { onCard: amount, cardPrice, vibedFee, ourFee, total: amount + cardPrice + vibedFee + ourFee };
}

/**
 * Refuse a payment that does not match what the person was quoted.
 * Vibed does not say whether our fee also applies to the card price, so that much extra is allowed.
 */
export function checkPayment(pay: Payment, q: Quote, cardId: string | null, partnerFeeBps: number) {
  if (pay.status !== "waiting") throw new Error(`payment is ${pay.status}`);
  if (!pay.payAddress || pay.payAmount === null || pay.expiresAt === null) throw new Error("payment is incomplete");
  if (pay.amount !== q.onCard) throw new Error("payment is for another amount");
  if (cardId !== null && pay.cardId !== cardId) throw new Error("payment is for another card");
  const feeOnCard = (q.cardPrice * BigInt(partnerFeeBps) + 9_999n) / 10_000n;
  if (pay.payAmount > q.total + feeOnCard + CENT || pay.payAmount < q.total - CENT) {
    throw new Error(`payment asks for $${fromBase(pay.payAmount)}, quoted $${fromBase(q.total)}`);
  }
}
