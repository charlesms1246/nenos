// Acceptance checks that had no test of their own. Webhooks really travel from the stand-in for Vibed to the service here.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, test } from "node:test";
import { kit } from "./modules.ts";
import { Access } from "../../apps/card-service/src/access.ts";
import { Cards } from "../../apps/card-service/src/cards.ts";
import { Changes } from "../../apps/card-service/src/changes.ts";
import { fromBase, toBase } from "../../apps/card-service/src/money.ts";
import { createService } from "../../apps/card-service/src/server.ts";
import { company, tap, type Company } from "../../apps/card-service/test/support.ts";

type Who = Company["member"];
let c: Company, base: string, close: () => void, log: string[], sweeping: Promise<void>[];
beforeEach(async () => {
  c = await company();
  [log, sweeping] = [[], []];
  const { store, chain, vibed, loads, service: signer, mint, now } = c;
  const sweep = loads.sweep.bind(loads);
  loads.sweep = (quick) => { const s = sweep(quick); sweeping.push(s); return s; };
  const server = createService({
    access: new Access("Nenos", "https://nenos.example", now), loads, cards: new Cards({ store, vibed, chain, loads }),
    changes: new Changes({ store, chain, signer, mint, now }), store, chain, webhookSecret: "whsec_fake", log: (l) => log.push(l),
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => { server.close(); server.closeAllConnections(); };
});
afterEach(async () => { close(); await c.fake.close(); });

async function call(token: string | null, method: string, path: string, body?: object) {
  const res = await fetch(base + path, { method, headers: token ? { authorization: `Bearer ${token}` } : {}, body: body && JSON.stringify(body) });
  return { status: res.status, ...(await res.json()) } as any;
}
const signed = async (who: Who, message: string) =>
  ({ message, signature: Buffer.from((await who.signMessages([kit.createSignableMessage(message)]))[0]![who.address]!).toString("base64") });
async function login(who: Who): Promise<string> {
  const { message } = await call(null, "POST", "/signin/challenge", { wallet: who.address });
  return (await call(null, "POST", "/signin", await signed(who, message))).token;
}
const at = (seat: number) => `/orgs/${c.org}/seats/${seat}`;
async function confirmed(who: Who, token: string, seat: number, action: string) {
  const { message } = await call(token, "POST", `${at(seat)}/confirm`, { action });
  return call(token, "POST", `${at(seat)}/${action}`, await signed(who, message));
}
const settled = async () => { while (sweeping.length) await sweeping.shift(); };
const hook = async (body: object) => { const r = await c.fake.control("/webhooks/send", body); await settled(); return r.statuses as number[]; };
const state = (id: string) => c.store.request(id)!.state;
const picture = async () => ({ states: c.store.requestsIn("quoted", "sent", "landed", "switching", "completed", "owed", "returned", "dropped"), cards: c.store.cards({}), vault: await c.vault(), spent: (await c.seat(2)).spent, asked: await c.created() });

for (const [name, order] of [["in order", (e: any[]) => e], ["last first", (e: any[]) => [...e].reverse()]] as const) {
  test(`12: webhooks ${name}, each three times, and no other sweep: one payment, one card`, async () => {
    await c.fake.control("/settings", { webhook_url: `${base}/webhooks/vibed`, webhooks: "hold" });
    await tap(c, "r1", "100", c.member, { newCard: { type: "online" } });
    // Two early hints, before Vibed has anything to say. They land the load and pay the sandbox.
    for (let i = 0; i < 2; i++) assert.deepEqual(await hook({ type: "balance.low", data: {} }), [200]);
    await c.pass(120);
    const events = (await c.fake.control("/webhooks", undefined)).data.filter((e: any) => e.type !== "balance.low");
    assert.ok(events.some((e: any) => e.type === "payment.completed") && events.length >= 4);
    for (const e of order(events)) assert.deepEqual(await hook({ id: e.id, times: 3 }), [200, 200, 200]);
    assert.equal(state("r1"), "completed");
    assert.equal(fromBase(await c.vault()), "2885.05");
    assert.equal(await c.created(), 1);
    assert.equal(c.store.cards({}).length, 1);
    // 33: replayed once more after everything is over.
    const before = await picture();
    await hook({ id: events[0].id, times: 3 });
    assert.deepEqual(await picture(), before);
  });
}

test("33: forged, unsigned and lying webhooks change nothing", async () => {
  await c.card();
  await c.fake.control("/settings", { webhook_url: `${base}/webhooks/vibed`, webhooks: "hold" });
  await c.fake.control("/next", { outcome: "stuck" });
  await tap(c, "r1", "100");
  for (let i = 0; i < 3; i++) await c.loads.sweep();
  await c.pass(60);
  await c.loads.sweep();
  assert.equal(state("r1"), "landed");
  const before = await picture();
  const { paymentId } = c.store.request("r1")!;
  const lies = ["payment.completed", "payment.failed", "card.failed"].map((type) => ({ type, data: { payment: { id: paymentId, status: type.split(".")[1] } } }));
  sweeping.length = 0;
  for (const lie of lies) {
    for (const signature of ["forged", "missing"]) assert.deepEqual(await hook({ ...lie, signature }), [401]);
  }
  assert.equal(sweeping.length, 0);
  // Even with the right secret an event is only a hint: Vibed itself still says "processing".
  for (const lie of lies) assert.deepEqual(await hook(lie), [200]);
  assert.deepEqual(await picture(), before);
});

test("22: a load stuck for more than an hour: a person is told, nothing is paid again, and it ends once Vibed decides", async () => {
  await c.card();
  await c.fake.control("/next", { outcome: "stuck" });
  await tap(c, "r1", "100");
  for (let i = 0; i < 3; i++) await c.loads.sweep();
  await c.pass(3600);
  await c.loads.sweep();
  assert.deepEqual(c.pages, []);
  await c.pass(1860);
  await c.loads.sweep();
  assert.match(c.pages.join(), /load is delayed/);
  assert.deepEqual([state("r1"), fromBase(await c.vault()), await c.created()], ["landed", "2896", 1]);
  await c.fake.control(`/payments/${c.store.request("r1")!.paymentId}`, { outcome: "failed" });
  for (let i = 0; i < 3; i++) await c.loads.sweep();
  assert.deepEqual([state("r1"), fromBase(await c.vault())], ["returned", "3000"]);
});

test("28: an address or card named by the web app is not used", async () => {
  const mine = await c.card();
  const theirs = (await c.fake.control("/cards", { balance_usd: 0 })).id;
  const thief = (await kit.generateKeyPairSigner()).address;
  const token = await login(c.member);
  const id = randomUUID();
  const extra = { cardId: theirs, card_id: theirs, card: theirs, payAddress: thief, pay_address: thief, destination: thief, total: "1", paymentId: "x" };
  const p = await call(token, "POST", "/loads", { id, org: c.org, seat: 2, onCard: "100", ...extra });
  assert.equal(p.status, "sign");
  const row = c.store.request(id)!;
  assert.equal(row.cardId, mine);
  assert.equal((await c.vibed.payment(row.paymentId!)).payAddress, row.payAddress);
  const tx = Buffer.from(await c.sign(new Uint8Array(Buffer.from(p.tx, "base64")), c.member)).toString("base64");
  await call(token, "POST", `/loads/${id}/submit`, { tx, ...extra });
  for (const wait of [0, 0, 120, 0]) { if (wait) await c.pass(wait); await c.loads.sweep(); }
  assert.deepEqual([(await c.vibed.card(mine)).balance, (await c.vibed.card(theirs)).balance, await c.tokens(thief)], [toBase("100"), 0n, 0n]);
});

test("Q-5: a purchase on a card we froze is declined, and a leaver cannot unfreeze theirs", async () => {
  const card = await c.card();
  await c.fake.control(`/cards/${card}`, { balance: 50_000_000 });
  const buy = async () => (await (await fetch(`${c.fake.url}/sandbox/cards/${card}/transactions`, {
    method: "POST", headers: { authorization: "Bearer vbd_test_x" }, body: JSON.stringify({ merchant: "Shop", amount_usd: "1.00" }),
  })).json()).transaction.status;
  const [member, manager] = [await login(c.member), await login(c.manager)];
  assert.equal(await buy(), "success");
  await call(member, "POST", `${at(2)}/freeze`);
  assert.equal(await buy(), "declined");
  await call(member, "POST", `${at(2)}/unfreeze`);
  assert.equal(await buy(), "success");
  await confirmed(c.manager, manager, 2, "removal");
  for (const token of [member, manager]) assert.ok((await call(token, "POST", `${at(2)}/unfreeze`)).status >= 400);
  assert.equal(await buy(), "declined");
});

test("Q-6: a paused account and a retired card give the person a clear sentence", async () => {
  const card = await c.card();
  const token = await login(c.member);
  const load = () => call(token, "POST", "/loads", { id: randomUUID(), org: c.org, seat: 2, onCard: "100" });
  await c.fake.control("/fault", { method: "POST", path: "/payments$", status: 403, code: "ACCOUNT_PAUSED" });
  assert.match((await load()).error, /paused by our card supplier/);
  // The real thing blocks every call, not only this one.
  await c.fake.control("/settings", { account_paused: true });
  const all = await load();
  await c.fake.control("/settings", { account_paused: false });
  assert.match(all.error, /paused/, `the person reads: ${all.error}`);
  await c.fake.control(`/cards/${card}`, { retired: true });
  assert.match((await load()).error, /retired this card. Order a new one/);
});

test("Q-4: a details page and adding by hand work, and stay out of the log", async () => {
  const card = await c.card();
  await c.fake.control(`/cards/${card}`, { details_url: true, wallet_manual: true });
  const token = await login(c.member);
  const shown = await confirmed(c.member, token, 2, "reveal");
  assert.match(shown.details_url, /^https:\/\//);
  assert.equal(shown.number, undefined);
  assert.deepEqual(await confirmed(c.member, token, 2, "walletLink"), { status: 200, link: null });
  await c.fake.control(`/cards/${card}`, { wallet_manual: false });
  const { link } = await confirmed(c.member, token, 2, "walletLink");
  assert.match(link, /^https:\/\//);
  for (const secret of [shown.details_url, link]) assert.ok(![...log, ...c.pages].join().includes(secret));
});

test("C-17: a debt is shown to the people above it and to nobody else, and is gone after the return", async () => {
  await c.card();
  await c.setTokens(c.service.address, 0n);
  await c.fake.control("/next", { outcome: "failed" });
  await tap(c, "r1", "100");
  for (const wait of [0, 0, 120, 0, 0]) { if (wait) await c.pass(wait); await c.loads.sweep(); }
  const debt = { requestId: "r1", seat: 2, amount: "104", reason: "failed" };
  for (const who of [c.owner, c.manager, c.member]) assert.deepEqual((await call(await login(who), "GET", `/orgs/${c.org}/owed`)).owed, [debt]);
  assert.deepEqual((await call(await login(c.stranger), "GET", `/orgs/${c.org}/owed`)).owed, []);
  await c.setTokens(c.service.address, toBase("104"));
  for (let i = 0; i < 3; i++) await c.loads.sweep();
  assert.deepEqual((await call(await login(c.owner), "GET", `/orgs/${c.org}/owed`)).owed, []);
});

test("C-17: a credit of part of the money does not count as the whole debt", async () => {
  await c.card();
  await c.fake.control("/next", { outcome: "failed" });
  await tap(c, "r1", "50");
  // Vibed gives back one cent of about fifty dollars.
  const row = { id: "1", type: "x", cardId: null, clientRef: "r1", status: "done" };
  c.vibed.ledger = async () => [{ ...row, amountUsd: "50.50" }, { ...row, amountUsd: "-50.49" }];
  for (const wait of [0, 0, 120, 0, 901]) { if (wait) await c.pass(wait); await c.loads.sweep(); }
  assert.equal(c.store.request("r1")!.state, "returned", "the debt never arose, so this shows nothing");
  assert.ok(c.pages.some((p) => /ledger/.test(p)), "nobody was told that the rest is missing");
});

test("E-1: one card that Vibed does not answer for hides no other card of an earlier person", async () => {
  const good = await c.card();
  c.store.addCard({ id: "gone", org: c.org, seat: 2, holderSeq: 1, holder: c.member.address, type: "online", frozenBy: null, left: false });
  const owner = await login(c.owner);
  const past = await call(owner, "GET", `${at(2)}/card/1`);
  assert.equal(past.status, 200, past.error);
  assert.ok(past.cards.some((x: any) => x.card?.id === good));
});
