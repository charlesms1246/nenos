import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sign, startFakeVibed } from "./server.mjs";

let fake, hook, received, hookStatus;
const PHONE = "+14155550123";

before(async () => {
  fake = await startFakeVibed({ port: 0 });
  hook = http.createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    received.push({ raw, event: JSON.parse(raw), signature: req.headers["x-vibed-signature"], type: req.headers["x-vibed-event"] });
    res.writeHead(hookStatus).end();
  });
  await new Promise((ok) => hook.listen(0, "127.0.0.1", ok));
});
beforeEach(async () => {
  received = [];
  hookStatus = 200;
  await fake.control("/reset", {});
  // Long steps, so that only /advance moves anything.
  await fake.control("/settings", { webhook_url: `http://127.0.0.1:${hook.address().port}/`, paid_ms: 10_000, load_ms: 50_000 });
});
after(async () => { await fake.close(); hook.closeAllConnections(); hook.close(); });

async function api(method, path, body, headers = {}) {
  const r = await fetch(fake.url + path, {
    method, headers: { authorization: "Bearer vbd_test_x", ...headers }, body: body && JSON.stringify(body),
  });
  return { status: r.status, body: await r.json(), retryAfter: r.headers.get("retry-after") };
}
const get = async (path) => (await api("GET", path)).body;
const advance = (seconds) => fake.control("/advance", { seconds });
const next = (outcome, more) => fake.control("/next", { outcome, ...more });
async function order(body = {}, headers) {
  const r = await api("POST", "/payments", { type: "card", amount_usd: 10, phone: PHONE, client_ref: "r1", ...body }, headers);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
}
const pay = (p) => api("POST", `/sandbox/payments/${p.id}/pay`);
const types = () => received.map((r) => r.type);

test("prices: $10 on a new standard card costs 30.50, $5 on an online card 15.39", async () => {
  assert.equal((await order()).pay_amount, 30.5);
  assert.equal((await order({ card_type: "online", amount_usd: 5, phone: undefined })).pay_amount, 15.39);
  const r = await fetch(fake.url + "/pricing");
  assert.equal((await r.json()).card_issue_usd, 20.1);
});

test("completed: waiting, paid, processing, completed; then the card switches on", async () => {
  const p = await order();
  assert.equal(p.status, "waiting");
  assert.equal(p.livemode, false);
  assert.match(p.pay_address, /^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  assert.equal((await pay(p)).body.status, "paid");
  await advance(10);
  assert.equal((await get(`/payments/${p.id}`)).status, "processing");
  assert.equal((await get(`/payments/${p.id}`)).card_id, null);
  await advance(50);
  const done = await get(`/payments/${p.id}`);
  assert.equal(done.status, "completed");
  let card = await get(`/cards/${done.card_id}`);
  assert.equal(card.activation_pending, true);
  assert.ok(!("balance_usd" in card) && !("last4" in card));
  assert.equal((await api("GET", `/cards/${card.id}?reveal=true`)).body.error.code, "CARD_NOT_ACTIVE");
  // As in Vibed's sandbox, and the freeze is still there once the card works.
  assert.equal((await api("POST", `/cards/${card.id}/freeze`)).body.status, "frozen");
  await advance(30);
  card = await get(`/cards/${card.id}`);
  assert.ok(!("activation_pending" in card));
  assert.deepEqual([card.status, card.frozen], ["frozen", true]);
  assert.equal(card.balance_usd, 10);
  assert.equal((await get("/balance")).balance_usd, 1000);
  assert.deepEqual(types(), ["card.issued", "topup.completed", "card.transaction", "payment.completed"]);
});

test("failed: the price without our fee is in the API balance", async () => {
  await next("failed", { error: "nope" });
  const p = await order();
  await pay(p);
  await advance(60);
  const r = await get(`/payments/${p.id}`);
  assert.deepEqual([r.status, r.error, r.card_id], ["failed", "nope", null]);
  assert.equal((await get("/balance")).balance_usd, 1030.4);
  const { data } = await get("/ledger");
  assert.deepEqual(data.map((x) => x.amount_usd), [30.4, -30.4, 30.4]);
  assert.equal(data[0].client_ref, "r1");
  assert.deepEqual(types(), ["payment.failed"]);
});

test("underpaid: forced, and from a small amount arriving on chain", async () => {
  await next("underpaid");
  const a = await order();
  assert.equal((await pay(a)).body.status, "underpaid");
  assert.equal((await get("/balance")).balance_usd, 1015.15);
  const b = await order();
  await fake.control(`/payments/${b.id}/pay`, { received_usdc: 0.000001 });
  assert.equal((await get(`/payments/${b.id}`)).received_usdc, 0.000001);
  assert.equal((await get(`/payments/${b.id}`)).status, "underpaid");
});

test("expired: unpaid after 24 hours, and paid but reported as expired", async () => {
  const a = await order();
  await advance(24 * 3600 - 5);
  assert.equal((await get(`/payments/${a.id}`)).status, "waiting");
  await advance(10);
  assert.equal((await get(`/payments/${a.id}`)).status, "expired");
  assert.equal((await pay(a)).status, 400);
  await next("expired");
  const b = await order();
  await pay(b);
  assert.equal((await get(`/payments/${b.id}`)).status, "expired");
  assert.equal((await get("/balance")).balance_usd, 1000);
});

test("slow takes an hour; stuck waits for the test; 800 or more is held", async () => {
  const card = await fake.control("/cards", {});
  const load = (amount_usd) => order({ type: "topup", card_id: card.id, amount_usd });
  await next("slow");
  const slow = await load(20);
  await pay(slow);
  await advance(3000);
  assert.equal((await get(`/payments/${slow.id}`)).status, "processing");
  await advance(700);
  assert.equal((await get(`/payments/${slow.id}`)).status, "completed");

  await next("stuck");
  const stuck = await load(20);
  await pay(stuck);
  await advance(9999);
  assert.equal((await get(`/payments/${stuck.id}`)).status, "processing");
  await fake.control(`/payments/${stuck.id}`, { outcome: "failed" });
  assert.equal((await get(`/payments/${stuck.id}`)).status, "failed");

  const big = await load(800);
  await pay(big);
  await advance(120);
  assert.ok((await get(`/payments/${big.id}`)).message);
  await advance(600);
  assert.equal((await get(`/payments/${big.id}`)).status, "completed");
  assert.equal((await get(`/cards/${card.id}`)).balance_usd, 820);
});

test("not_activated: payment.completed comes first, the cancel and full refund after 10 minutes", async () => {
  await next("not_activated");
  const p = await order();
  await pay(p);
  await advance(60);
  assert.equal((await get(`/payments/${p.id}`)).status, "completed");
  await advance(9 * 60);
  const { card_id } = await get(`/payments/${p.id}`);
  assert.equal((await get(`/cards/${card_id}`)).activation_pending, true);
  await advance(61);
  assert.equal((await get(`/cards/${card_id}`)).status, "failed");
  assert.equal((await get(`/payments/${p.id}`)).status, "failed");
  assert.equal((await get("/balance")).balance_usd, 1030.4);
  const last = received.at(-1).event;
  assert.deepEqual([last.type, last.data.refunded_usd], ["card.failed", 30.4]);
  assert.equal(types().filter((t) => t === "payment.failed").length, 0);
});

test("idempotency: same key gives the first answer; forgotten after 24 hours; errors are not kept", async () => {
  const key = { "idempotency-key": "k1" };
  const a = await order({}, key);
  await pay(a);
  const b = await order({ amount_usd: 500 }, key);
  assert.deepEqual(b, a);
  assert.equal((await get("/payments")).data.length, 1);
  await advance(24 * 3600 + 1);
  assert.notEqual((await order({}, key)).id, a.id);
  const k2 = { "idempotency-key": "k2" };
  assert.equal((await api("POST", "/payments", { type: "card", amount_usd: 1, phone: PHONE }, k2)).body.error.code, "BAD_AMOUNT");
  await order({}, k2);
});

test("an answer lost after the work was done, and one refused before it", async () => {
  await fake.control("/fault", { path: "/payments$", method: "POST", when: "after", drop: true });
  await assert.rejects(order({}, { "idempotency-key": "k" }));
  assert.equal((await get("/payments")).data.length, 1);
  await order({}, { "idempotency-key": "k" });
  assert.equal((await get("/payments")).data.length, 1);
  await fake.control("/fault", { path: "/balance", status: 503, code: "PROVIDER_BUSY", retry_after: 7 });
  const r = await api("GET", "/balance");
  assert.deepEqual([r.status, r.body.error.code, r.retryAfter], [503, "PROVIDER_BUSY", "7"]);
  assert.equal((await api("GET", "/balance")).status, 200);
});

test("refused orders pause one card type: 3 in 10 minutes, 5 in 6 hours", async () => {
  await fake.control("/settings", { rate_limit_at: "create", paid_ms: 0, load_ms: 0 });
  const refuse = async () => { await next("failed"); await pay(await order()); await advance(0.1); };
  const tryOrder = () => api("POST", "/payments", { type: "card", amount_usd: 10, phone: PHONE });
  await refuse(); await refuse();
  assert.equal((await tryOrder()).status, 200);
  await refuse();
  const r = await tryOrder();
  assert.deepEqual([r.status, r.body.error.code], [429, "RATE_LIMITED"]);
  assert.ok(Number(r.retryAfter) > 590 && Number(r.retryAfter) <= 600);
  await order({ card_type: "online" });
  await advance(601);
  await refuse(); await refuse();
  const long = await tryOrder();
  assert.ok(long.status === 429 && Number(long.retryAfter) > 3500, `${long.status} ${long.retryAfter}`);
  await advance(3601);
  assert.equal((await tryOrder()).status, 200);
});

test("by default a paused type still gives an address, and the payment then fails", async () => {
  for (let i = 0; i < 3; i++) {
    const r = await api("POST", "/payments", { type: "card", amount_usd: 10, phone: "123" });
    assert.equal(r.body.error.code, "BAD_PHONE");
  }
  const p = await order();
  await pay(p);
  await advance(60);
  assert.equal((await get(`/payments/${p.id}`)).status, "failed");
});

test("at most 60 card orders in 10 minutes", async () => {
  await fake.control("/settings", { rate_limit_at: "create" });
  for (let i = 0; i < 60; i++) await order();
  assert.equal((await api("POST", "/payments", { type: "card", amount_usd: 10, phone: PHONE })).status, 429);
  await advance(601);
  await order();
});

test("errors: key, paused account, retired card, unknown ids, bad JSON, unused endpoints", async () => {
  for (const authorization of ["", "Bearer vbd_live_x"])
    assert.equal((await api("GET", "/balance", undefined, { authorization })).body.error.code, "UNAUTHORIZED");
  const card = await fake.control("/cards", { retired: true });
  const r = await api("POST", "/payments", { card_id: card.id, amount_usd: 20 });
  assert.deepEqual([r.status, r.body.error.code], [409, "CARD_RETIRED"]);
  assert.equal((await api("POST", "/payments", { type: "card", amount_usd: 10 })).body.error.code, "PHONE_REQUIRED");
  assert.equal((await api("GET", "/cards/x")).body.error.code, "CARD_NOT_FOUND");
  assert.equal((await api("GET", "/payments/x")).body.error.code, "PAYMENT_NOT_FOUND");
  assert.equal((await api("POST", "/cards", {})).body.error.code, "NOT_FOUND");
  const bad = await fetch(fake.url + "/payments", { method: "POST", headers: { authorization: "Bearer vbd_test_x" }, body: "{" });
  assert.equal((await bad.json()).error.code, "BAD_JSON");
  await fake.control("/settings", { revoked_keys: ["vbd_test_old"] });
  const withKey = async (key) => (await api("GET", "/balance", undefined, { authorization: `Bearer ${key}` })).status;
  assert.deepEqual([await withKey("vbd_test_old"), await withKey("vbd_test_older")], [401, 200]);
  await fake.control("/settings", { account_paused: true });
  const f = await api("POST", `/cards/${card.id}/freeze`);
  assert.deepEqual([f.status, f.body.error.code], [403, "ACCOUNT_PAUSED"]);
});

test("webhooks: signature covers the raw body; forged and missing ones can be sent", async () => {
  await fake.control("/webhooks/send", { type: "payment.completed", data: { payment: { id: "x" } } });
  assert.equal(received[0].signature, sign(received[0].raw, "whsec_fake"));
  const { id } = received[0].event;
  await fake.control("/webhooks/send", { id, signature: "forged" });
  assert.notEqual(received[1].signature, sign(received[1].raw, "whsec_fake"));
  await fake.control("/webhooks/send", { id, signature: "missing" });
  assert.equal(received[2].signature, undefined);
});

test("webhooks: repeated with the same id until 2xx; held ones go out in any order", async () => {
  hookStatus = 500;
  const card = await fake.control("/cards", {});
  await fake.control(`/cards/${card.id}/otp`, { code: "482913" });
  await advance(59);
  assert.equal(received.length, 1);
  await advance(2);
  assert.equal(received.length, 2);
  hookStatus = 200;
  await advance(48 * 3600);
  assert.equal(received.length, 3);
  assert.equal(new Set(received.map((r) => r.raw)).size, 1);

  received = [];
  await fake.control("/settings", { webhooks: "hold" });
  const p = await order();
  await pay(p);
  await advance(60);
  assert.equal(received.length, 0);
  const { data } = await fake.control("/webhooks");
  for (const e of data.slice(-4).reverse()) await fake.control("/webhooks/send", { id: e.id, times: 2 });
  assert.deepEqual([...new Set(types())], ["payment.completed", "card.transaction", "topup.completed", "card.issued"]);
  assert.equal(received.length, 8);
});

test("cards: freeze declines purchases; reveal, wallet link, codes and busy answers", async () => {
  const card = await fake.control("/cards", { balance_usd: 50 });
  const buy = async (amount_usd, more) => (await api("POST", `/sandbox/cards/${card.id}/transactions`, { amount_usd, merchant: "AMAZON", ...more })).body.transaction.status;
  assert.equal(await buy(12.5), "success");
  assert.equal(await buy(1, { outcome: "declined" }), "declined");
  assert.equal(await buy(100), "declined");
  assert.equal((await api("POST", `/cards/${card.id}/freeze`)).body.status, "frozen");
  assert.equal(await buy(1), "declined");
  assert.equal((await get(`/cards/${card.id}`)).frozen, true);
  await api("POST", `/cards/${card.id}/unfreeze`);
  assert.equal(await buy(1), "success");
  assert.equal((await get(`/cards/${card.id}`)).balance_usd, 36.5);
  assert.equal((await get(`/cards/${card.id}/transactions`)).data[0].amount_usd, -1);

  assert.ok(!("number" in (await get(`/cards/${card.id}`))));
  assert.match((await get(`/cards/${card.id}?reveal=true`)).number, /^\d{16}$/);
  assert.equal((await api("POST", `/cards/${card.id}/wallet-code`)).body.status, "link");
  await fake.control(`/cards/${card.id}`, { details_url: true, wallet_manual: true, busy: true });
  const shown = await get(`/cards/${card.id}?reveal=true`);
  assert.ok(shown.details_url && !shown.number && shown.balance_as_of);
  assert.equal((await api("POST", `/cards/${card.id}/wallet-code`)).body.status, "manual");
  assert.equal((await get(`/cards/${card.id}/transactions`)).stale, true);
  await fake.control(`/cards/${card.id}/otp`, {});
  assert.equal((await get(`/cards/${card.id}/codes`)).codes.length, 1);
  await advance(1801);
  assert.equal((await get(`/cards/${card.id}/codes`)).codes.length, 0);
});

test("prices are rounded up to a cent", async () => {
  await fake.control("/settings", { partner_fee_percent: 0 });
  const p = await order({ card_type: "online", amount_usd: 10.01, phone: undefined });
  assert.equal(p.pay_amount, 20.55); // the card, and 10.50 for the load, which is what the sandbox asked for one on 2026-12-31
});

test("a full sandbox refuses the pay call for a new card and leaves the payment waiting; top-ups still work", async () => {
  await fake.control("/settings", { open_cards_max: 1 });
  const card = await fake.control("/cards", { balance_usd: 50 });
  const p = await order();
  const refused = await pay(p);
  assert.deepEqual([refused.status, refused.body.error.code], [400, "BAD_REQUEST"]);
  assert.equal((await get(`/payments/${p.id}`)).status, "waiting");
  const topup = (await api("POST", "/payments", { type: "topup", card_id: card.id, amount_usd: 20 })).body;
  assert.equal((await pay(topup)).body.status, "paid");
});

test("the payment list hides pay_address by default; a quote can be falsified; requests are logged", async () => {
  await next("completed", { quote: { pay_amount: 999.1234567 } });
  const p = await order({}, { "idempotency-key": "z" });
  assert.equal(p.pay_amount, 999.1234567);
  assert.ok(!("pay_address" in (await get("/payments")).data[0]));
  assert.equal((await get(`/payments/${p.id}`)).pay_address, p.pay_address);
  await fake.control("/settings", { list_shows_address: true });
  assert.equal((await get("/payments")).data[0].pay_address, p.pay_address);
  const { data } = await fake.control("/requests");
  assert.deepEqual([data[0].method, data[0].path, data[0].idempotency_key, data[0].status], ["POST", "/api/v1/payments", "z", 200]);
});

test("with a file, cards and payments under way go on after a restart, and a new one without it is empty", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fake-vibed-")), file = join(dir, "vibed.bin");
  const call = async (of, method, path, body) => (await fetch(of.url + path, { method, headers: { authorization: "Bearer vbd_test_x" }, body: body && JSON.stringify(body) })).json();
  let one = await startFakeVibed({ port: 0, file, settings: { paid_ms: 60_000 } });
  try {
    const card = await one.control("/cards", { balance_usd: 25 });
    const p = await call(one, "POST", "/payments", { type: "topup", card_id: card.id, amount_usd: 10 });
    await one.control(`/payments/${p.id}/pay`, {});
    await one.close();
    one = await startFakeVibed({ port: 0, file, settings: { load_ms: 0 } });
    for (let i = 0; i < 100 && (await call(one, "GET", `/payments/${p.id}`)).status !== "completed"; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal((await call(one, "GET", `/cards/${card.id}`)).balance_usd, 35);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    await one.close();
    one = await startFakeVibed({ port: 0, file }); // once more: the money is not added again
    await new Promise((r) => setTimeout(r, 100));
    assert.equal((await call(one, "GET", `/cards/${card.id}`)).balance_usd, 35);
    await one.close();
    one = await startFakeVibed({ port: 0 });
    assert.equal((await call(one, "GET", `/cards/${card.id}`)).error.code, "CARD_NOT_FOUND");
  } finally { await one.close(); rmSync(dir, { recursive: true }); }
});
