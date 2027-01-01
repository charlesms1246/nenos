/*
Fake Vibed Cards API for tests. Local only, no real money. In memory, or kept in FAKE_VIBED_FILE, for the public demo.

  Run:   node tests/fake-vibed/server.mjs            (FAKE_VIBED_PORT, default 4010)
  Use:   import { startFakeVibed } from "./server.mjs"; const fake = await startFakeVibed({ port: 0 })
  Test:  node --test "tests/fake-vibed/*.test.mjs"

  API base:  http://127.0.0.1:4010/api/v1      Authorization: Bearer vbd_test_<anything>
  Shapes, fields, statuses and error codes follow openapi.json 2.1.0 and llms.txt, read 2026-12-31.
  Compared with Vibed's sandbox on 2026-12-31 by tests/sandbox/compare.ts, which prints what still differs.

CONTROL API (no key; JSON in and out), under http://127.0.0.1:4010/__control
  GET  /state                    everything the server holds, including settings and the clock
  GET  /requests                 every API request received: { method, path, idempotency_key, body, status }
  POST /reset                    empty everything and restore default settings
  POST /settings                 change any key of DEFAULTS below, e.g. { "account_paused": true }
  POST /advance   { seconds }    move the server clock; runs everything due and waits for its webhooks
  POST /next      { outcome, error?, received_usdc?, quote? }
                                 applies to the next payment created (call again to queue more).
                                 quote overwrites fields of that payment, e.g. { "pay_amount": 999 }
  POST /payments/{id}            same body, for an existing payment. While `processing`, it settles now
  POST /payments/{id}/pay { received_usdc? }   money arrives on chain; less than pay_amount = underpaid
  POST /cards     { type?, balance_usd?, client_ref?, retired?, ... }   put a ready card on the account
  POST /cards/{id}               overwrite card fields: retired, frozen, busy, details_url, wallet_manual, ...
  POST /cards/{id}/otp { code?, kind? }
  POST /fault     { method?, path, status?, code?, retry_after?, times?, when?, drop? }
                                 path is a regular expression. when "before" (default): nothing is done.
                                 when "after": the request IS carried out, then the answer is replaced.
                                 drop true: the connection is cut in place of an answer
  GET  /webhooks                 every event made: { id, type, body, attempts: [{ status, signature }] }
  POST /webhooks/send { id? | type, data; signature?: valid|forged|missing; times? }
                                 send an old event again, or an invented one. Returns the HTTP statuses

OUTCOMES
  completed      paid -> processing -> completed (default)
  failed         refused after payment; money is in our API balance; a new card counts as a refused order
  underpaid      half arrives (or received_usdc)
  expired        paid, but reported as expired with nothing received
  slow           stays processing for one hour, then completes
  stuck          stays processing until POST /payments/{id} gives another outcome
  not_activated  new standard card: completes, never switches on, cancelled after 10 minutes

RECIPES
  Refused orders:       POST /next { outcome: "failed" } three times, then order again
  Stolen key:           settings { revoked_keys: ["vbd_test_old"] }: that key answers 401 from then on
  Webhooks out of order: settings { webhooks: "hold" }, then /webhooks/send by id in any order
  Repeated webhook:     /webhooks/send { id, times: 3 }, or answer non-2xx and /advance
  Crash after POST:     /fault { path: "/payments$", when: "after", drop: true }

ASSUMPTIONS. The docs are silent; the less convenient reading was taken.
   1. Same Idempotency-Key with a different body: the first answer comes back, with no error.
   2. A replay returns the first answer as it was (still `waiting`), not the present state.
      Keys are forgotten after 24 hours. Only successful answers are remembered.
   3. GET /payments (the list) has no pay_address. GET /payments/{id} has it. Setting: list_shows_address.
   4. While a card type is paused, POST /payments still gives an address, and the payment fails once
      paid. Setting rate_limit_at "create" answers 429 with Retry-After at creation instead.
   5. BAD_PHONE counts as a refused order. PHONE_REQUIRED does not.
   6. ACCOUNT_PAUSED blocks every call that needs a key, reads and freeze included.
   7. failed: only price_usd reaches our API balance; our own fee does not come back.
      underpaid: received_usdc less our fee reaches it.
   8. A card that is not switched on sends card.failed only. The payment turns from `completed` to
      `failed` with no payment.failed event. Later top-up payments of that card stay `completed`,
      although their money was refunded.
   9. card_id of a new-card payment is null until `completed`, and stays null if it failed.
  10. A payment also sends card.issued, topup.completed and card.transaction, before payment.completed.
      Amounts of card.transaction sit flat in data, beside card_id and client_ref.
  11. As in the sandbox: a card can be frozen before it is switched on, a frozen card has status "frozen" and
      frozen: true, and it can still be loaded.
  12. Ledger types other than card_topup are guesses (deposit, card_issue, return, refund).
      Rows carry no payment id. Many clients of ours share it, so match on card_id and client_ref.
  13. Prices are rounded up to a cent, as in the sandbox: 10.01 costs 10.32. How our own fee is rounded
      is not known, so it is not rounded here. amount_usd takes at most 2 decimals (the sandbox rounds it).
  14. Loads of 800 or more also wait for the manual check when they come from a payment: 10 minutes.
  15. Paying a payment that is not `waiting` in the sandbox answers 400 BAD_REQUEST.
  16. Webhook waits (1, 5, 15 min, 1, 3, 6, 12 h) count from the previous attempt.
  17. `error` on a payment is a plain string. Sandbox calls answer with the changed object.
  18. A decline's reason text, and decline when the balance is too low, are guesses.
      Bank fees (declines, foreign purchases, 3-D Secure) are not simulated.
  19. A key that is not vbd_test_ answers 401, so a live key can never appear to work here.
Our fee is charged on the load only, not on the card price ("on every card load").
POST /cards and POST /cards/{id}/topup spend our own balance, are not used, and answer 404.
*/
import http from "node:http";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { deserialize, serialize } from "node:v8";
import { createHmac, generateKeyPairSync, randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";

const SEC = 1000, MIN = 60 * SEC, HOUR = 60 * MIN;
const RETRY_AFTER = [MIN, 5 * MIN, 15 * MIN, HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR];
const OUTCOMES = ["completed", "failed", "underpaid", "expired", "slow", "stuck", "not_activated"];

export const DEFAULTS = {
  balance_usd: 1000,
  partner_fee_percent: 1,
  usdc_mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  account_paused: false,
  revoked_keys: [], // whole keys, without "Bearer"
  list_shows_address: false,
  no_addresses: false, // as Vibed's own sandbox: every payment has the same text instead of an address
  open_cards_max: null, // Vibed's sandbox has 50. When full, a payment for a new card can't be paid and stays waiting
  rate_limit_at: "order", // or "create"
  paid_ms: 200, // paid -> processing
  load_ms: 500, // processing -> final
  activation_ms: 30 * SEC,
  manual_check_ms: 10 * MIN,
  webhook_url: null,
  webhook_secret: "whsec_fake",
  webhooks: "send", // or "hold": events are made but not sent
  webhook_timeout_ms: 8 * SEC,
  pricing: {
    currency: "USD", card_issue_usd: 20.1, topup_fee_percent: 3, topup_fixed_fee_usd: 0,
    topup_min_usd: 9, topup_max_usd: null, close_fee_usd: 0,
    examples: [{ amount_usd: 10, you_pay_usd: 10.3 }, { amount_usd: 100, you_pay_usd: 103 }],
    online_card: {
      card_issue_usd: 10.05, topup_fee_percent: 3.8, topup_fixed_fee_usd: 0.1, topup_min_usd: 5,
      examples: [{ amount_usd: 10, you_pay_usd: 10.48 }, { amount_usd: 100, you_pay_usd: 103.9 }],
    },
  },
};
const FIRST_TOPUP_MIN = 10;

class ApiError extends Error {
  constructor(status, code, message = code, retryAfter) {
    super(message);
    Object.assign(this, { status, code, retryAfter });
  }
}
const micro = (usd) => Math.round(usd * 1e6);
const usd = (m) => m / 1e6;
const digits = (n) => Array.from({ length: n }, () => Math.floor(Math.random() * 10)).join("");

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
// A real ed25519 public key, so it has an ordinary associated token account on a test chain.
function newAddress() {
  const raw = generateKeyPairSync("ed25519").publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  let n = BigInt("0x" + raw.toString("hex")), out = "";
  for (; n > 0n; n /= 58n) out = B58[Number(n % 58n)] + out;
  for (const b of raw) { if (b) break; out = "1" + out; }
  return out;
}

export function sign(rawBody, secret) {
  return createHmac("sha256", secret).update(rawBody).digest("hex");
}

/** `file` keeps cards and payments over a restart, without the log of requests, events and webhooks still to be sent. */
export async function startFakeVibed({ port = 4010, settings = {}, file } = {}) {
  let S; // all state
  let offset = 0;
  const now = () => Date.now() + offset;
  const iso = (t = now()) => new Date(t).toISOString();
  const inFlight = new Set();

  function reset() {
    offset = 0;
    S = {
      settings: { ...structuredClone(DEFAULTS), ...structuredClone(settings) },
      payments: new Map(), cards: new Map(), ledger: [], idem: new Map(), tasks: [],
      next: [], faults: [], events: [], requests: [], orders: [], refusals: [],
    };
    S.balance = micro(S.settings.balance_usd);
  }
  reset();
  // Written before each answer, so that nobody is told of something that a crash then undoes.
  function save() {
    if (!file) return;
    const { tasks, requests, events, next, faults, ...kept } = S;
    writeFileSync(`${file}.new`, serialize(kept), { mode: 0o600 });
    renameSync(`${file}.new`, file);
  }

  // ---- clock and tasks
  const later = (ms, fn) => S.tasks.push({ at: now() + ms, fn });
  function takeDue(until) {
    let best = -1;
    S.tasks.forEach((t, i) => { if (t.at <= until && (best < 0 || t.at < S.tasks[best].at)) best = i; });
    return best < 0 ? null : S.tasks.splice(best, 1)[0];
  }
  const timer = setInterval(() => {
    let ran = false;
    for (let t; (t = takeDue(now())); ran = true) t.fn();
    if (ran) save();
  }, 20);
  async function advance(ms) {
    const target = now() + ms;
    for (;;) {
      while (inFlight.size) await Promise.all(inFlight);
      const t = takeDue(target);
      if (!t) break;
      offset += Math.max(0, t.at - now());
      t.fn();
    }
    offset += Math.max(0, target - now());
  }

  // ---- webhooks
  function emit(type, data) {
    const id = "evt_" + randomUUID();
    const event = { id, type, body: JSON.stringify({ id, type, created_at: iso(), data }), attempts: [] };
    S.events.push(event);
    if (S.settings.webhooks === "send" && S.settings.webhook_url) deliver(event, 0);
  }
  function post(event, signature = "valid") {
    const { webhook_url, webhook_secret, webhook_timeout_ms } = S.settings;
    const headers = { "content-type": "application/json", "x-vibed-event": event.type };
    if (signature !== "missing") headers["x-vibed-signature"] = sign(event.body, signature === "forged" ? "wrong-secret" : webhook_secret);
    const job = fetch(webhook_url, { method: "POST", headers, body: event.body, signal: AbortSignal.timeout(webhook_timeout_ms) })
      .then(async (r) => { await r.body?.cancel(); return r.status; }, () => 0)
      .then((status) => { event.attempts.push({ at: iso(), status, signature }); return status; });
    return job;
  }
  function deliver(event, attempt) {
    const state = S;
    const job = post(event).then((status) => {
      const ok = status >= 200 && status < 300;
      if (!ok && attempt < RETRY_AFTER.length && state === S) later(RETRY_AFTER[attempt], () => deliver(event, attempt + 1));
    }).finally(() => inFlight.delete(job));
    inFlight.add(job);
  }

  // ---- money
  function book(type, amount, { card_id = null, client_ref = null } = {}, status = "done") {
    const before = S.balance;
    S.balance += amount;
    const row = {
      id: S.ledger.length + 1, type, amount_usd: usd(amount), balance_after_usd: usd(S.balance),
      card_id, client_ref, status, created_at: iso(),
    };
    S.ledger.push(row);
    if (amount < 0 && before >= micro(25) && S.balance < micro(25)) emit("balance.low", { balance_usd: usd(S.balance) });
    return row;
  }
  const priceOf = (online) => (online ? S.settings.pricing.online_card : S.settings.pricing);
  function quote(type, online, amount) {
    const p = priceOf(online);
    const issue = type === "card" ? micro(p.card_issue_usd) : 0;
    const load = Math.ceil((amount + Math.round((amount * p.topup_fee_percent) / 100) + micro(p.topup_fixed_fee_usd)) / 10_000) * 10_000;
    return { issue, load, fee: Math.round((amount * S.settings.partner_fee_percent) / 100) };
  }

  // ---- card orders
  function pausedFor(type, order) {
    const t = now();
    const refused = S.refusals.filter((r) => r.type === type).map((r) => r.at);
    const in10 = refused.filter((at) => at > t - 10 * MIN), in6h = refused.filter((at) => at > t - 6 * HOUR);
    const orders = S.orders.filter((o) => o !== order && o.at > t - 10 * MIN && (!order || o.at <= order.at));
    const until = Math.max(
      in10.length >= 3 ? in10.at(-3) + 10 * MIN : 0,
      in6h.length >= 5 ? in6h.at(-1) + HOUR : 0,
      orders.length >= 60 ? orders.at(-60).at + 10 * MIN : 0,
    );
    return Math.max(0, Math.ceil((until - t) / SEC));
  }
  function addCard({ type = "standard", balance_usd = 0, on = true, ...rest } = {}) {
    const card = {
      id: "pp_" + randomUUID().replaceAll("-", "").slice(0, 16), status: "active", type, client_ref: null, name: null,
      email: null, created_at: iso(), on, frozen: false, retired: false, busy: false, details_url: false,
      wallet_manual: false, balance: micro(balance_usd), refundable: 0, number: "4" + digits(15), cvv: digits(3),
      expiry: "12/29", transactions: [], codes: [], ...rest,
    };
    S.cards.set(card.id, card);
    return card;
  }
  function addTransaction(card, description, amount, status = "success", decline_reason = null) {
    const row = { id: randomUUID(), description, amount_usd: usd(amount), status, decline_reason, date: iso() };
    if (status === "success") card.balance += amount;
    card.transactions.unshift(row);
    emit("card.transaction", { card_id: card.id, client_ref: card.client_ref, ...row });
    return row;
  }
  function cancelCard(card, payment) {
    card.status = "failed";
    card.balance = 0;
    book("refund", card.refundable, { card_id: card.id, client_ref: card.client_ref });
    payment.status = "failed";
    payment.error = "The card was not switched on within 10 minutes and was cancelled";
    emit("card.failed", {
      card_id: card.id, client_ref: card.client_ref, status: "failed", reason: "not_activated", refunded_usd: usd(card.refundable),
    });
  }

  // ---- payments
  const paymentView = (p) => {
    const { plan, order, details, ...view } = p;
    return view;
  };
  const eventView = (p) => {
    const { id, status, purpose, card_id, client_ref, amount_usd, price_usd, fee_usd, pay_amount, received_usdc, error } = p;
    return { payment: { id, status, purpose, card_id, client_ref, amount_usd, price_usd, fee_usd, pay_amount, received_usdc, error } };
  };
  function finish(p, status, error = null) {
    p.status = status;
    p.error = error;
    emit(`payment.${status}`, eventView(p));
  }
  function createPayment(b) {
    const type = b.type ?? (b.card_id ? "topup" : "card");
    if (type !== "topup" && type !== "card") throw new ApiError(400, "BAD_REQUEST", "type must be topup or card");
    let card = null, cardType = null;
    if (type === "topup") {
      if (!b.card_id) throw new ApiError(400, "BAD_REQUEST", "card_id is required");
      card = getCard(b.card_id);
      if (card.retired) throw new ApiError(409, "CARD_RETIRED", "This card can't be topped up. Issue a new card.");
      if (card.status !== "active") throw new ApiError(409, "CARD_NOT_READY");
    } else {
      cardType = b.card_type ?? "standard";
      if (cardType !== "standard" && cardType !== "online") throw new ApiError(400, "BAD_REQUEST", "card_type must be standard or online");
    }
    const online = (card?.type ?? cardType) === "online";
    const min = type === "card" && !online ? FIRST_TOPUP_MIN : priceOf(online).topup_min_usd;
    const a = b.amount_usd;
    if (typeof a !== "number" || !Number.isFinite(a) || a < min || micro(a) % 10000 !== 0)
      throw new ApiError(400, "BAD_AMOUNT", `amount_usd must be a number of at least ${min}`);
    if (type === "card" && !online) {
      const phone = b.phone ?? b.cardholder?.phone;
      if (!phone) throw new ApiError(400, "PHONE_REQUIRED");
      if (b.cardholder && ["first_name", "last_name", "birth_date", "country"].some((k) => !b.cardholder[k])) throw new ApiError(400, "BAD_CARDHOLDER");
      if (!/^\+[1-9]\d{7,14}$/.test(phone)) {
        S.refusals.push({ type: cardType, at: now() });
        throw new ApiError(400, "BAD_PHONE");
      }
    }
    let order = null;
    if (type === "card") {
      const wait = S.settings.rate_limit_at === "create" ? pausedFor(cardType) : 0;
      if (wait) throw new ApiError(429, "RATE_LIMITED", "Too many card orders", wait);
      order = { type: cardType, at: now() };
      S.orders.push(order);
    }
    const id = randomUUID(), pay_address = newAddress(), q = quote(type, online, micro(a));
    const { quote: override, ...plan } = S.next.shift() ?? { outcome: "completed" };
    const pay_amount = usd(q.issue + q.load + q.fee);
    const p = {
      id, object: "payment", status: "waiting", purpose: type, card_type: cardType, card_id: card?.id ?? null,
      amount_usd: a, price_usd: usd(q.issue + q.load), fee_usd: usd(q.fee), pay_amount, pay_currency: "USDC", pay_network: "solana",
      pay_address, checkout_url: `https://vibed.cards/pay/${id}`,
      solana_pay_url: `solana:${pay_address}?amount=${pay_amount}&spl-token=${S.settings.usdc_mint}`,
      client_ref: b.client_ref ?? null, received_usdc: null, error: null, created_at: iso(), expires_at: iso(now() + 24 * HOUR),
      ...override, plan, order, details: { email: b.email ?? null, name: b.name ?? null },
    };
    S.payments.set(id, p);
    later(24 * HOUR, () => p.status === "waiting" && finish(p, "expired"));
    return p;
  }
  function pay(p, received) {
    if (p.status !== "waiting") throw new ApiError(400, "BAD_REQUEST", `Payment is ${p.status}`);
    const { outcome } = p.plan;
    if (outcome === "expired") return finish(p, "expired");
    const due = micro(p.pay_amount);
    const got = received ?? p.plan.received_usdc ?? (outcome === "underpaid" ? usd(Math.floor(due / 2)) : p.pay_amount);
    p.received_usdc = got;
    if (micro(got) < due) {
      book("deposit", Math.max(0, micro(got) - micro(p.fee_usd)), p);
      return finish(p, "underpaid");
    }
    p.status = "paid";
    book("deposit", micro(p.price_usd), p);
    later(S.settings.paid_ms, () => startCardStep(p));
  }
  function startCardStep(p) {
    if (p.purpose === "card" && pausedFor(p.card_type, p.order)) return finish(p, "failed", "Too many card orders");
    if (p.purpose === "topup") {
      const card = S.cards.get(p.card_id);
      if (card.retired || card.status !== "active") return finish(p, "failed", "The card can't be topped up");
    }
    p.status = "processing";
    p.charge = book(p.purpose === "card" ? "card_issue" : "card_topup", -micro(p.price_usd), p, "processing");
    const { outcome } = p.plan;
    if (outcome === "stuck") return;
    const held = p.amount_usd >= 800;
    if (held) p.message = "Held for a short manual check";
    later(outcome === "slow" ? HOUR : held ? S.settings.manual_check_ms : S.settings.load_ms, () => settle(p));
  }
  function settle(p) {
    if (p.status !== "processing") return;
    delete p.message;
    const { charge } = p;
    delete p.charge;
    if (p.plan.outcome === "failed") {
      charge.status = "failed";
      book("return", micro(p.price_usd), p);
      if (p.purpose === "card") S.refusals.push({ type: p.card_type, at: now() });
      return finish(p, "failed", p.plan.error ?? "The card step was refused");
    }
    charge.status = "done";
    let card = S.cards.get(p.card_id);
    if (p.purpose === "card") {
      const online = p.card_type === "online";
      card = addCard({ type: p.card_type, on: online, client_ref: p.client_ref, ...p.details });
      p.card_id = charge.card_id = card.id;
      emit("card.issued", { card_id: card.id, client_ref: card.client_ref, status: "active" });
      if (!online && p.plan.outcome === "not_activated") later(10 * MIN, () => cancelCard(card, p));
      else if (!online) later(S.settings.activation_ms, () => { card.on = true; });
    }
    card.refundable += micro(p.price_usd);
    emit("topup.completed", { card_id: card.id, client_ref: card.client_ref, amount_usd: p.amount_usd, status: "completed" });
    addTransaction(card, "Top-up", micro(p.amount_usd));
    finish(p, "completed");
  }

  if (file && existsSync(file)) {
    Object.assign(S, deserialize(readFileSync(file)), { settings: S.settings });
    // What was under way goes on from where it stood. Cards being switched on are on by now.
    for (const card of S.cards.values()) card.on = true;
    for (const p of S.payments.values()) {
      if (p.status === "waiting") later(Math.max(0, Date.parse(p.expires_at) - now()), () => p.status === "waiting" && finish(p, "expired"));
      if (p.status === "paid") later(0, () => startCardStep(p));
      if (p.status === "processing" && p.plan.outcome !== "stuck") later(0, () => settle(p));
    }
  }

  // ---- cards
  function getCard(id) {
    const card = S.cards.get(id);
    if (!card) throw new ApiError(404, "CARD_NOT_FOUND");
    return card;
  }
  function madeCard(id) {
    const card = getCard(id);
    if (card.status !== "active") throw new ApiError(409, "CARD_NOT_READY");
    return card;
  }
  function readyCard(id) {
    const card = madeCard(id);
    if (!card.on) throw new ApiError(409, "CARD_NOT_ACTIVE");
    return card;
  }
  function cardView(card, reveal) {
    if (reveal) readyCard(card.id);
    const { id, type, client_ref, name, email, created_at, frozen } = card;
    const status = card.status === "active" && frozen ? "frozen" : card.status;
    const view = { id, status, type, wallet_method: type === "online" ? "none" : "link", client_ref, name, email, created_at, frozen };
    if (card.status !== "active") return view;
    if (!card.on) return { ...view, activation_pending: true };
    view.last4 = card.number.slice(-4);
    view.balance_usd = usd(card.balance);
    if (card.busy) view.balance_as_of = iso(now() - 5 * MIN);
    if (type === "online") view.expiry = card.expiry;
    if (reveal && card.details_url) view.details_url = `https://details.invalid/${randomUUID()}`;
    else if (reveal) Object.assign(view, { number: card.number, cvv: card.cvv, expiry: card.expiry, billing_address: "1 Test Street, New York, NY 10001, US" });
    return view;
  }
  const getPayment = (id) => {
    const p = S.payments.get(id);
    if (!p) throw new ApiError(404, "PAYMENT_NOT_FOUND");
    return p;
  };
  function listLimit(query, fallback, max) {
    const n = Number(query.get("limit") ?? fallback);
    if (!Number.isInteger(n) || n < 1 || n > max) throw new ApiError(400, "BAD_REQUEST", `limit must be 1-${max}`);
    return n;
  }

  const API = [
    ["GET", "/balance", () => ({ balance_usd: usd(S.balance) })],
    ["GET", "/ledger", ({ query }) => ({ data: S.ledger.slice(-listLimit(query, 100, 500)).reverse() })],
    ["POST", "/payments", ({ body }) => paymentView(createPayment(body))],
    ["GET", "/payments", ({ query }) => ({
      data: [...S.payments.values()].slice(-listLimit(query, 50, 200)).reverse().map((p) => {
        const { charge, pay_address, solana_pay_url, ...view } = paymentView(p);
        return S.settings.list_shows_address ? { ...view, pay_address, solana_pay_url } : view;
      }),
    })],
    ["GET", "/payments/:id", ({ id }) => { const { charge, ...view } = paymentView(getPayment(id)); return view; }],
    ["GET", "/cards/:id", ({ id, query }) => cardView(getCard(id), query.get("reveal") === "true")],
    ["GET", "/cards/:id/transactions", ({ id }) => {
      const card = getCard(id);
      return { data: card.transactions, ...(card.busy && { stale: true, as_of: iso(now() - 5 * MIN) }) };
    }],
    ["GET", "/cards/:id/codes", ({ id }) => ({
      codes: getCard(id).codes.filter((c) => Date.parse(c.received_at) > now() - 30 * MIN), wallet_code_status: "none",
    })],
    ["POST", "/cards/:id/wallet-code", ({ id }) => {
      const card = getCard(id);
      if (card.type === "online") throw new ApiError(409, "WALLET_NOT_SUPPORTED");
      readyCard(id);
      return card.wallet_manual ? { id, status: "manual" } : { id, status: "link", wallet_link: `https://wallet.invalid/${randomUUID()}` };
    }],
    ["POST", "/cards/:id/freeze", ({ id }) => { madeCard(id).frozen = true; return { id, status: "frozen" }; }],
    ["POST", "/cards/:id/unfreeze", ({ id }) => { madeCard(id).frozen = false; return { id, status: "active" }; }],
    ["POST", "/sandbox/payments/:id/pay", ({ id }) => {
      const p = getPayment(id), max = S.settings.open_cards_max;
      if (max !== null && p.purpose === "card" && p.status === "waiting" && [...S.cards.values()].filter((c) => c.status === "active").length >= max)
        throw new ApiError(400, "BAD_REQUEST", `The sandbox holds up to ${max} open cards. Close some or reset.`);
      pay(p);
      return paymentView(p);
    }],
    ["POST", "/sandbox/cards/:id/activate", ({ id }) => { const card = getCard(id); card.on = true; return cardView(card); }],
    ["POST", "/sandbox/cards/:id/transactions", ({ id, body }) => {
      const card = readyCard(id), amount = micro(body.amount_usd);
      if (!(amount > 0)) throw new ApiError(400, "BAD_AMOUNT");
      const declined = card.frozen ? "Card is frozen" : amount > card.balance ? "Insufficient funds" : body.outcome === "declined" ? "Declined" : null;
      const transaction = addTransaction(card, body.merchant ?? "TEST SHOP", -amount, declined ? "declined" : "success", declined);
      return { card_id: id, transaction, balance_usd: usd(card.balance) };
    }],
    ["POST", "/sandbox/reset", () => { const keep = S.settings; reset(); S.settings = keep; return { ok: true }; }],
  ];

  function checkPlan(b) {
    if (b.outcome !== undefined && !OUTCOMES.includes(b.outcome)) throw new ApiError(400, "BAD_REQUEST", `outcome: ${OUTCOMES.join(", ")}`);
    return { outcome: "completed", ...b };
  }
  const CONTROL = [
    ["GET", "/state", () => ({
      now: iso(), settings: S.settings, balance_usd: usd(S.balance), payments: [...S.payments.values()], cards: [...S.cards.values()],
      ledger: S.ledger, refusals: S.refusals, faults: S.faults,
    })],
    ["GET", "/requests", () => ({ data: S.requests })],
    ["POST", "/reset", () => { reset(); return { ok: true }; }],
    ["POST", "/settings", ({ body }) => {
      const bad = Object.keys(body).filter((k) => !(k in DEFAULTS));
      if (bad.length) throw new ApiError(400, "BAD_REQUEST", `Unknown settings: ${bad}`);
      Object.assign(S.settings, body);
      if ("balance_usd" in body) S.balance = micro(body.balance_usd);
      return S.settings;
    }],
    ["POST", "/advance", async ({ body }) => {
      if (!(body.seconds >= 0)) throw new ApiError(400, "BAD_REQUEST", "seconds is required");
      await advance(body.seconds * SEC);
      return { now: iso() };
    }],
    ["POST", "/next", ({ body }) => { S.next.push(checkPlan(body)); return { queued: S.next.length }; }],
    ["POST", "/payments/:id", ({ id, body }) => {
      const p = getPayment(id);
      p.plan = checkPlan(body);
      if (p.status === "processing") settle(p);
      return p;
    }],
    ["POST", "/payments/:id/pay", ({ id, body }) => { const p = getPayment(id); pay(p, body.received_usdc); return p; }],
    ["POST", "/cards", ({ body }) => addCard(body)],
    ["POST", "/cards/:id", ({ id, body }) => Object.assign(getCard(id), body)],
    ["POST", "/cards/:id/otp", ({ id, body }) => {
      const card = getCard(id), code = { code: body.code ?? digits(6), kind: body.kind ?? "payment_3ds", received_at: iso() };
      card.codes.unshift(code);
      emit("card.otp", { card_id: id, client_ref: card.client_ref, code: code.code, kind: code.kind });
      return code;
    }],
    ["POST", "/fault", ({ body }) => { S.faults.push({ times: 1, status: 500, code: "INTERNAL", when: "before", ...body }); return { ok: true }; }],
    ["GET", "/webhooks", () => ({ data: S.events })],
    ["POST", "/webhooks/send", async ({ body }) => {
      if (!S.settings.webhook_url) throw new ApiError(400, "BAD_REQUEST", "Set webhook_url first");
      let event = S.events.find((e) => e.id === body.id);
      if (!event && body.id) throw new ApiError(404, "NOT_FOUND");
      if (!event) {
        const id = "evt_" + randomUUID();
        event = { id, type: body.type, body: JSON.stringify({ id, type: body.type, created_at: iso(), data: body.data ?? {} }), attempts: [] };
        S.events.push(event);
      }
      const statuses = [];
      for (let i = 0; i < (body.times ?? 1); i++) statuses.push(await post(event, body.signature));
      return { id: event.id, statuses };
    }],
  ];

  // ---- HTTP
  function match(routes, method, path) {
    for (const [m, pattern, run] of routes) {
      const hit = m === method && new RegExp(`^${pattern.replace(":id", "([^/]+)")}$`).exec(path);
      if (hit) return { run, id: hit[1] };
    }
    throw new ApiError(404, "NOT_FOUND", "No such endpoint");
  }
  function parse(raw) {
    if (!raw) return {};
    let body;
    try { body = JSON.parse(raw); } catch { throw new ApiError(400, "BAD_JSON"); }
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError(400, "BAD_JSON");
    return body;
  }
  const errorAnswer = (e) => {
    if (!(e instanceof ApiError)) console.error("fake-vibed:", e);
    const { status = 500, code = "INTERNAL", retryAfter } = e;
    return { status, body: { error: { code, message: e.message } }, retryAfter };
  };
  function callApi(req, path, query, raw) {
    if (req.method === "GET" && path === "/pricing") return { status: 200, body: S.settings.pricing };
    if (!/^Bearer vbd_test_\S+$/.test(req.headers.authorization ?? ""))
      throw new ApiError(401, "UNAUTHORIZED", "Send your API key as: Authorization: Bearer vbd_test_…");
    if (S.settings.revoked_keys.includes(req.headers.authorization.slice("Bearer ".length))) throw new ApiError(401, "UNAUTHORIZED", "This API key was revoked.");
    if (S.settings.account_paused) throw new ApiError(403, "ACCOUNT_PAUSED", "Your API account is paused.");
    const { run, id } = match(API, req.method, path);
    const key = req.method === "POST" && req.headers["idempotency-key"];
    const saved = key && S.idem.get(key);
    if (saved && saved.at > now() - 24 * HOUR) return { status: 200, body: saved.body };
    const body = structuredClone({ ...run({ id, query, body: parse(raw) }), livemode: false });
    if (S.settings.no_addresses && body.pay_address) body.pay_address = "SANDBOX-no-real-address";
    if (key) S.idem.set(key, { at: now(), body });
    return { status: 200, body };
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://fake");
    const chunks = [];
    try { for await (const c of req) chunks.push(c); } catch { return; }
    const raw = Buffer.concat(chunks).toString("utf8");
    let answer, drop = false;
    if (url.pathname.startsWith("/__control/")) {
      try {
        const { run, id } = match(CONTROL, req.method, url.pathname.slice("/__control".length));
        answer = { status: 200, body: await run({ id, body: parse(raw) }) };
      } catch (e) { answer = errorAnswer(e); }
    } else {
      const log = { method: req.method, path: url.pathname + url.search, idempotency_key: req.headers["idempotency-key"] ?? null, body: raw || null };
      S.requests.push(log);
      const fault = S.faults.find((f) => f.times > 0 && (!f.method || f.method === req.method) && new RegExp(f.path).test(url.pathname));
      if (fault) { fault.times--; drop = !!fault.drop; }
      if (fault?.when !== "before") {
        try {
          if (!url.pathname.startsWith("/api/v1/")) throw new ApiError(404, "NOT_FOUND");
          answer = callApi(req, url.pathname.slice("/api/v1".length), url.searchParams, raw);
        } catch (e) { answer = errorAnswer(e); }
      }
      if (fault) answer = { status: fault.status, body: { error: { code: fault.code, message: "Forced by the test" } }, retryAfter: fault.retry_after };
      log.status = drop ? 0 : answer.status;
    }
    if (req.method !== "GET") save();
    if (drop) return req.socket.destroy();
    const headers = { "content-type": "application/json", "cache-control": "no-store" };
    if (answer.retryAfter) headers["retry-after"] = String(answer.retryAfter);
    res.writeHead(answer.status, headers).end(JSON.stringify(answer.body));
  });
  await new Promise((ok, fail) => server.once("error", fail).listen(port, "127.0.0.1", ok));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin,
    url: `${origin}/api/v1`,
    async control(path, body) {
      const r = await fetch(`${origin}/__control${path}`, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) });
      const json = await r.json();
      if (!r.ok) throw new Error(`${path}: ${json.error.message}`);
      return json;
    },
    close() {
      clearInterval(timer);
      server.closeAllConnections();
      return new Promise((ok) => server.close(ok));
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const fake = await startFakeVibed({ port: Number(process.env.FAKE_VIBED_PORT ?? 4010), file: process.env.FAKE_VIBED_FILE });
  console.log(`Fake Vibed API: ${fake.url}\nControl:        ${fake.origin}/__control`);
}
