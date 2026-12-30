// Attacks on the load process. Each test states what must hold; a failing one is an open finding.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { buildReturn } from "../../apps/card-service/src/chain.ts";
import { Refused } from "../../apps/card-service/src/loads.ts";
import { fromBase, toBase } from "../../apps/card-service/src/money.ts";
import { Store } from "../../apps/card-service/src/store.ts";
import { company, EMPTY, tap, type Company } from "../../apps/card-service/test/support.ts";

let c: Company;
beforeEach(async () => { c = await company(); });
afterEach(() => c.fake.close());

const online = { newCard: { type: "online" as const } };
const standard = { newCard: { type: "standard" as const, phone: "+14155550123" } };
const vault = async () => fromBase(await c.vault());
const state = (id: string) => c.store.request(id)!.state;
const next = (outcome: string) => c.fake.control("/next", { outcome });
async function settle(loads = c.loads, seconds = 120) {
  for (const wait of [0, 0, seconds, 0, 0, 0]) {
    if (wait) await c.pass(wait);
    await loads.sweep();
  }
}
const prepare = async (id: string, amount: string, extra = {}, loads = c.loads) => {
  const p = await loads.prepare({ id, org: c.org, seat: 2, human: c.member.address, onCard: toBase(amount), ...extra });
  assert.equal(p.status, "sign");
  return (p as Extract<typeof p, { status: "sign" }>).tx;
};

test("a load on chain that the database does not know is found: a person is told or the money goes back", async () => {
  const card = await c.card();
  await next("failed");
  await tap(c, "r1", "100");
  await settle(c.loads, 0);
  assert.equal(await vault(), "2896");
  // The backup is from before the request was made. The card was already in it.
  const store = new Store(":memory:");
  store.addCard({ id: card, org: c.org, seat: 2, holderSeq: 1, holder: c.member.address, type: "standard", frozenBy: null, left: false });
  c.pages.length = 0;
  await settle(c.restart({ store }));
  assert.ok(c.pages.length > 0 || (await vault()) === "3000", "104 USDC is owed and nothing knows about it");
});

test("restored to before it was sent, then tapped again before the sweep: the debt is not lost", async () => {
  await c.card();
  await next("failed");
  await tap(c, "r1", "100");
  await settle(c.loads, 0); // lands, and Vibed is paid
  await c.pass(120); // Vibed refuses it
  const now = state("r1");
  assert.ok(c.store.move("r1", now, "quoted", { signature: null }));
  await prepare("r1", "100").catch(() => {});
  await settle();
  assert.equal(state("r1"), "returned");
  assert.equal(await vault(), "3000");
});

test("while one load is still on its way, a second request for the same card is refused", async () => {
  await c.card();
  await next("slow");
  await tap(c, "r1", "100");
  await settle();
  assert.equal(state("r1"), "landed");
  await assert.rejects(tap(c, "r2", "100"), Refused);
  assert.equal(await vault(), "2896");
});

test("a load lost on the network, then asked for again: only one of the two is paid", async () => {
  await c.card();
  const fixed = await c.chain.lifetime(); // both transactions are inside their minute
  const loads = c.restart({ chain: { ...c.chain, lifetime: async () => fixed } });
  const go = async (id: string) => loads.submit(id, c.member.address, await c.sign(await prepare(id, "100", {}, loads), c.member));
  c.net.lose = true;
  await go("r1");
  c.net.lose = false;
  await go("r2").catch((e) => assert.ok(e instanceof Refused, e));
  await settle(loads);
  assert.equal(await vault(), "2896");
});

test("a card that has not switched on cannot be loaded, even if the sweep stopped half way", async () => {
  await next("not_activated");
  await tap(c, "r1", "10", c.member, standard);
  await c.loads.sweep();
  await c.loads.sweep();
  await c.pass(60);
  // Solana does not answer at the moment the new card is written down.
  const chain = { ...c.chain, seatPath: async () => { throw new Error("rpc is down"); } };
  await c.restart({ chain }).sweep();
  assert.equal(c.store.cards({ seat: 2 }).length, 1);
  await tap(c, "r2", "50").catch((e) => assert.ok(e instanceof Refused, e));
  await settle(c.loads, 60);
  await c.pass(600); // Vibed cancels the card and refunds everything on it
  await settle();
  assert.equal(state("r1"), "returned");
  assert.equal(await vault(), "3000");
});

test("a second card order signed while the first was finishing is refused", async () => {
  const fixed = await c.chain.lifetime();
  const loads = c.restart({ chain: { ...c.chain, lifetime: async () => fixed } });
  const second = await c.sign(await prepare("r2", "5", online, loads), c.member);
  await loads.submit("r1", c.member.address, await c.sign(await prepare("r1", "5", online, loads), c.member));
  await settle(loads, 30);
  assert.equal(state("r1"), "completed");
  await loads.submit("r2", c.member.address, second).catch((e) => assert.ok(e instanceof Refused, e));
  await settle(loads, 30);
  assert.equal(c.store.cards({ seat: 2 }).length, 1);
});

test("the saved expiry belongs to the transaction that was sent", async () => {
  await c.card();
  const { blockhash } = await c.chain.lifetime();
  let height = 200n;
  let during: (() => Promise<unknown>) | null = null;
  const chain = {
    ...c.chain,
    lifetime: async () => ({ blockhash, lastValidBlockHeight: height }),
    seatPath: async (...a: Parameters<typeof c.chain.seatPath>) => { const run = during; during = null; await run?.(); return c.chain.seatPath(...a); },
  };
  const loads = c.restart({ chain });
  const signed = await c.sign(await prepare("r1", "100", {}, loads), c.member);
  // The page asks again while the first answer is being checked, and a slower node answers with an older height.
  height = 100n;
  during = () => prepare("r1", "100", {}, loads);
  await loads.submit("r1", c.member.address, signed);
  assert.equal(state("r1"), "sent");
  assert.equal(c.store.request("r1")!.lastValidHeight, 200n);
});

test("a request signed hours after its first quote raises no false alarm, then or at closing", async () => {
  await c.card();
  await prepare("r1", "100");
  await c.pass(10 * 3600);
  await tap(c, "r1", "100");
  await settle();
  assert.equal(state("r1"), "completed");
  assert.deepEqual(c.pages, []);
  await c.pass(38 * 3600 + 900); // 48 hours after the quote, 38 after the load
  await c.loads.sweep();
  assert.deepEqual(c.pages, []);
});

test("two returns in flight with a stranger's between them never pay back more than was taken", async () => {
  await c.card();
  await tap(c, "r1", "100");
  await c.loads.sweep();
  await c.setTokens(c.stranger.address, 1n);
  const record = (await c.record(c.store.request("r1")!.payAddress as never))!;
  const fixed = await c.chain.lifetime();
  const full = await buildReturn(record, record.amountLeft, c.mint, c.service, fixed);
  const rest = await buildReturn(record, record.amountLeft - 1n, c.mint, c.service, fixed);
  await c.chain.send((await buildReturn(record, 1n, c.mint, c.service, fixed)).tx);
  await assert.rejects(c.chain.send(full.tx));
  await c.chain.send(rest.tx);
  await assert.rejects(c.chain.send(full.tx));
  assert.equal(await vault(), "3000");
});

test("a seat emptied directly on chain: the sweep freezes that person's card", async () => {
  const card = await c.card();
  await c.place(2, EMPTY);
  await c.loads.sweep();
  assert.equal((await c.vibed.card(card)).frozen, true);
});
