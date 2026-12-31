import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, test } from "node:test";
import { generateKeyPairSigner, type Address } from "@solana/kit";
import { buildLoad, coSign } from "@nenos/card-service/chain";
import { company, tap, type Company } from "../../card-service/test/support.ts";
import { Alarm } from "../src/alarm.ts";
import { createRelay } from "../src/relay.ts";

let c: Company, alarm: Alarm, relay: ReturnType<typeof createRelay>, base: string;
let pages: string[], notes: string[], settings: Record<string, string>, extra: Address[];

beforeEach(async () => {
  c = await company();
  [pages, notes, settings, extra] = [[], [], { signer: "a" }, []];
  relay = createRelay(c.vibed, "secret");
  await new Promise<void>((done) => relay.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(relay.address() as AddressInfo).port}`;
  alarm = new Alarm({
    records: async () => [...(await c.chain.records()), ...(await Promise.all(extra.map(async (a) => (await c.record(a))!)))],
    async match(payAddress) {
      const res = await fetch(`${base}/match/${payAddress}`, { headers: { authorization: "Bearer secret" } });
      if (!res.ok) throw new Error(`relay ${res.status}`);
      return (await res.json()).match;
    },
    cover: async () => (await c.tokens(c.service.address)) + BigInt((await (await fetch(`${base}/balance`, { headers: { authorization: "Bearer secret" } })).json()).balance),
    settings: async () => settings, page: (t) => pages.push(t), note: (t) => notes.push(t), now: c.now,
  }, ":memory:");
});
afterEach(async () => { relay.close(); relay.closeAllConnections(); await c.fake.close(); });

async function run(seconds = 120) {
  for (const wait of [0, 0, seconds, 0, 0]) {
    if (wait) await c.pass(wait);
    await c.loads.sweep();
    await alarm.round();
  }
}
/** What a thief inside the card service can do once a person signs: any address, a real human signature. */
async function steal(payAddress: Address, amount: bigint) {
  const path = await c.chain.seatPath(c.org, 2);
  const tx = await buildLoad({
    service: c.service.address, human: c.member.address, org: c.org, mint: c.mint, payAddress, path: path.map((s) => s.seatId),
    amount, holderSeq: 1, signerIndex: 0, lifetime: await c.chain.lifetime(),
  });
  await c.chain.send((await coSign(tx, await c.sign(tx, c.member), c.member.address, c.service)).tx);
  extra.push(payAddress);
}
const order = { newCard: { type: "online" as const } };

test("normal orders and loads raise nothing", async () => {
  await tap(c, "r1", "10", c.member, order);
  await run();
  await tap(c, "r2", "50");
  await run();
  await c.pass(2 * 3600);
  await alarm.round();
  assert.deepEqual(pages, []);
  assert.equal(notes.filter((n) => /New card/.test(n)).length, 1);
});

test("money sent to an address that is not Vibed's: it leaves, and a person is told", async () => {
  await steal((await generateKeyPairSigner()).address, 100_000_000n);
  assert.equal(await c.vault(), 2_900_000_000n);
  await alarm.round();
  assert.match(pages.join(), /NOT A VIBED PAYMENT: \$100\.00 from seat 2\.1/);
});

test("a theft that was dealt with is not repeated, and a later one to the same address is told", async () => {
  const thief = (await generateKeyPairSigner()).address;
  const load = (createdAt: bigint) => ({ org: "Org", seatId: 2, holderSeq: 1, payAddress: thief, amountLeft: 50_000_000n, createdAt }) as any;
  const open = [load(1n)];
  const said: string[] = [];
  const a = new Alarm({ records: async () => open, match: async () => null, cover: async () => 0n, settings: async () => ({}), page: (t) => said.push(t), note: () => {} }, ":memory:");
  assert.throws(() => a.acceptLoad(thief), /no problem was reported/);
  await a.round();
  a.acceptLoad(thief);
  await a.round();
  assert.equal(said.length, 1);
  open.push(load(2n));
  await a.round();
  assert.equal(said.length, 2);
});

test("a real Vibed payment that loads someone else's card", async () => {
  await tap(c, "r1", "10", c.member, order);
  await run();
  const theirs = (await c.fake.control("/cards", { balance_usd: 0, type: "online" })).id;
  const p = await c.vibed.createTopup("x", theirs, 50_000_000n, "x");
  await steal(p.payAddress as Address, p.payAmount!);
  await alarm.round();
  assert.match(pages.join(), /UNKNOWN CARD/);

  // The same with a card that belongs to another seat.
  pages.length = 0;
  const [mine] = c.store.cards({ seat: 2 });
  await c.place(2, c.stranger.address);
  const q = await c.vibed.createTopup("y", mine!.id, 50_000_000n, "y");
  const path = await c.chain.seatPath(c.org, 2);
  const tx = await buildLoad({
    service: c.service.address, human: c.stranger.address, org: c.org, mint: c.mint, payAddress: q.payAddress as Address,
    path: path.map((s) => s.seatId), amount: q.payAmount!, holderSeq: 2, signerIndex: 0, lifetime: await c.chain.lifetime(),
  });
  await c.chain.send((await coSign(tx, await c.sign(tx, c.stranger), c.stranger.address, c.service)).tx);
  extra.push(q.payAddress as Address);
  await alarm.round();
  assert.match(pages.join(), /WRONG CARD/);
});

test("paying Vibed more than it asked for", async () => {
  await c.card();
  const p = await c.vibed.createTopup("x", c.store.cards({})[0]!.id, 10_000_000n, "x");
  await steal(p.payAddress as Address, p.payAmount! + 1n);
  await alarm.round();
  assert.match(pages.join(), /Paid more than Vibed asked/);
});

test("a failed load that is not returned", async () => {
  await tap(c, "r1", "10", c.member, order);
  await run();
  await c.setTokens(c.service.address, 0n);
  await c.fake.control("/next", { outcome: "failed" });
  await tap(c, "r2", "50");
  await run();
  assert.deepEqual(pages, []);
  await c.pass(2 * 3600);
  await alarm.round();
  assert.match(pages.join(), /Owed and not returned, the payment is failed: \$52\.50/);
  await c.setTokens(c.service.address, 500_000_000n);
  await run();
  pages.length = 0;
  await alarm.round();
  assert.deepEqual(pages, []);
});

test("a changed signer, and a relay that does not answer", async () => {
  await alarm.round();
  settings = { signer: "b" };
  await alarm.round();
  assert.deepEqual(pages, ["signer changed from a to b"]);
  await c.card();
  await tap(c, "r1", "50");
  relay.close();
  relay.closeAllConnections();
  await c.loads.sweep();
  pages.length = 0;
  for (const expected of [/^$/, /^$/, /Cannot check the load/]) {
    pages.length = 0;
    settings = { signer: "a" };
    await alarm.round();
    assert.match(pages.join(), expected);
  }
});

test("the relay answers only its own token and its one question", async () => {
  const get = async (path: string, token: string) => (await fetch(base + path, { headers: { authorization: `Bearer ${token}` } })).status;
  assert.equal(await get(`/match/${c.org}`, "wrong"), 401);
  assert.equal(await get("/cards", "secret"), 404);
  assert.equal(await get(`/match/${c.org}`, "secret"), 200);
});
