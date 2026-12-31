// Attacks on the alarm. Each test states what must hold; a failing one is an open finding.
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, test } from "node:test";
import { kit } from "../card-service/modules.ts";
import { Alarm } from "../../apps/alarm/src/alarm.ts";
import { createRelay } from "../../apps/alarm/src/relay.ts";
import { buildLoad, coSign } from "../../apps/card-service/src/chain.ts";
import { company, tap, type Company } from "../../apps/card-service/test/support.ts";

let c: Company, alarm: Alarm, relay: ReturnType<typeof createRelay>;
let pages: string[], extra: string[], turned: boolean;

beforeEach(async () => {
  c = await company();
  [pages, extra, turned] = [[], [], false];
  relay = createRelay(c.vibed, "secret");
  await new Promise<void>((done) => relay.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(relay.address() as AddressInfo).port}`;
  alarm = new Alarm({
    async records() {
      const all = [...(await c.chain.records()), ...(await Promise.all(extra.map((a) => c.record(a as any)))).filter((r) => r !== null)];
      return turned ? all.reverse() : all; // Solana lists accounts in no useful order
    },
    async match(payAddress) {
      const res = await fetch(`${base}/match/${payAddress}`, { headers: { authorization: "Bearer secret" } });
      if (!res.ok) throw new Error(`relay ${res.status}`);
      return (await res.json()).match;
    },
    cover: async () => (await c.tokens(c.service.address)) + BigInt((await (await fetch(`${base}/balance`, { headers: { authorization: "Bearer secret" } })).json()).balance),
    settings: async () => ({}), page: (t) => pages.push(t), note: () => {}, now: c.now,
  }, ":memory:");
});
afterEach(async () => { relay.close(); relay.closeAllConnections(); await c.fake.close(); });

async function sweeps() {
  for (const wait of [0, 0, 120, 0, 0]) {
    if (wait) await c.pass(wait);
    await c.loads.sweep();
  }
}
/** What a thief inside the card service can do once the member signs. */
async function steal(payAddress: string, amount: bigint) {
  const path = await c.chain.seatPath(c.org, 2);
  const tx = await buildLoad({
    service: c.service.address, human: c.member.address, org: c.org, mint: c.mint, payAddress: payAddress as any,
    path: path.map((s) => s.seatId), amount, holderSeq: 1, signerIndex: 0, lifetime: await c.chain.lifetime(),
  });
  await c.chain.send((await coSign(tx, await c.sign(tx, c.member), c.member.address, c.service)).tx);
  extra.push(payAddress);
}
const order = { newCard: { type: "online" as const } };

// ---- a theft it misses
test("a second new card for a person who already has one is reported", async () => {
  await tap(c, "r1", "10", c.member, order);
  await sweeps();
  await alarm.round();
  assert.deepEqual(pages, []);
  const p = await c.vibed.createCard("thief", "online", 90_000_000n, "thief");
  await steal(p.payAddress!, p.payAmount!);
  await c.vibed.sandboxPay(p.id);
  await c.pass(120);
  await alarm.round();
  assert.equal(pages.length, 1, "a working second card took the member's budget and nobody was told");
});

test("every load of a stranger's card is reported, not only the first", async () => {
  await tap(c, "r1", "10", c.member, order);
  await sweeps();
  await alarm.round();
  const theirs = (await c.fake.control("/cards", { balance_usd: 0, type: "online" })).id;
  for (const key of ["a", "b"]) {
    const p = await c.vibed.createTopup(key, theirs, 50_000_000n, key);
    await steal(p.payAddress!, p.payAmount!);
    pages.length = 0;
    await alarm.round();
    assert.equal(pages.filter((t) => t.includes(p.payAddress!)).length, 1, `load ${key}`);
  }
});

test("a problem that is still there is reported in every round, so a lost message is sent again", async () => {
  await tap(c, "r1", "10", c.member, order);
  await sweeps();
  await alarm.round();
  const theirs = (await c.fake.control("/cards", { balance_usd: 0, type: "online" })).id;
  const p = await c.vibed.createTopup("a", theirs, 50_000_000n, "a");
  await steal(p.payAddress!, p.payAmount!);
  await alarm.round();
  assert.equal(pages.length, 1);
  await alarm.round();
  assert.equal(pages.length, 2);
});

test("a second payment to an old address is checked again after its first record was closed", async () => {
  await c.card();
  await tap(c, "r1", "50");
  await sweeps();
  const at = c.store.request("r1")!.payAddress;
  await alarm.round();
  await c.pass(2 * 3600);
  await alarm.round();
  await c.pass(47 * 3600);
  await sweeps();
  assert.equal(await c.record(at as any), null, "closed");
  pages.length = 0;
  await steal(at, 140_000_000n);
  await alarm.round();
  assert.equal(pages.length, 1);
});

// ---- a false alarm in normal use
test("an order and the first top-up seen in the same round, in any order, raise nothing", async () => {
  await tap(c, "r1", "10", c.member, order);
  await sweeps();
  await tap(c, "r2", "50");
  await sweeps();
  turned = true;
  await alarm.round();
  assert.deepEqual(pages, []);
});

test("a real load is still recognised after 200 newer payment requests", async () => {
  await c.card();
  await tap(c, "r1", "50");
  await sweeps();
  const card = c.store.cards({})[0]!.id;
  for (let i = 0; i < 200; i++) await c.vibed.createTopup(`q${i}`, card, 10_000_000n, `q${i}`);
  await alarm.round();
  assert.ok(!pages.some((t) => t.includes("NOT A VIBED PAYMENT")), pages.join());
});

test("a reading of the payment list that stopped halfway still counts as a gap", async () => {
  await c.card();
  await relay.learn();
  await tap(c, "r1", "50");
  await sweeps();
  const card = c.store.cards({})[0]!.id;
  const ids: string[] = [];
  for (let i = 0; i < 200; i++) ids.push((await c.vibed.createTopup(`q${i}`, card, 10_000_000n, `q${i}`)).id);
  await c.fake.control("/fault", { method: "GET", path: `/payments/${ids[100]}$`, status: 429, code: "RATE_LIMITED", times: 1 });
  await assert.rejects(relay.learn());
  await relay.learn();
  await alarm.round();
  assert.ok(!pages.some((t) => t.includes("NOT A VIBED PAYMENT")), pages.join());
});

test("an alarm that starts with an empty state file can be told that a reported card is right, and only that one", async () => {
  await tap(c, "r1", "10", c.member, order);
  await sweeps();
  await c.pass(50 * 3600);
  await sweeps(); // the order's record is closed, so nothing on chain says whose card this is
  await tap(c, "r2", "50");
  await sweeps();
  await alarm.round();
  assert.match(pages.join(), /UNKNOWN CARD/);
  alarm.accept(); // for a changed program: says nothing about cards
  pages.length = 0;
  await alarm.round();
  assert.equal(pages.length, 1);
  alarm.acceptCard(c.store.cards({})[0]!.id, c.org, "2.1");
  pages.length = 0;
  await alarm.round();
  assert.deepEqual(pages, []);
  assert.throws(() => alarm.acceptCard("other", c.org, "2.1"));
});

// ---- accepting a card, with made-up records
const record = (payAddress: string, seatId: number) => ({ org: "Org", seatId, holderSeq: 1, payAddress, amountLeft: 50_000_000n, createdAt: BigInt(Math.floor(Date.now() / 1000)) }) as any;
const topup = { id: "p", kind: "topup", status: "processing", cardId: "card", payAmount: "50000000" } as const;

test("accepting a card for its real holder does not accept the thief who loaded it first", async () => {
  const said: string[] = [];
  const open = [record("thief", 9)];
  const a = new Alarm({ records: async () => open, match: async () => topup, cover: async () => 0n, settings: async () => ({}), page: (t) => said.push(t), note: () => {} }, ":memory:");
  await a.round(); // seat 9 loads a card that belongs to seat 2
  open.push(record("honest", 2));
  await a.round();
  // The company says: yes, this card is ours, it belongs to seat 2.
  a.acceptCard("card", "Org", "2.1");
  said.length = 0;
  await a.round();
  assert.ok(said.some((t) => t.includes("thief")), "the thief's load was accepted");
  assert.ok(!said.some((t) => t.includes("honest")), "the holder's load is still reported");
});

test("someone using the state file at the same moment does not stop the alarm", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nenos-alarm-lock-"));
  const file = join(dir, "state.db");
  try {
    const a = new Alarm({ records: async () => [record("x", 2)], match: async () => topup, cover: async () => 0n, settings: async () => ({}), page: () => {}, note: () => {} }, file);
    const other = new DatabaseSync(file);
    other.exec("begin immediate");
    await assert.doesNotReject(a.round());
    other.exec("rollback");
    other.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("C-17: the alarm fires as soon as the float and our Vibed balance cannot cover what is owed", async () => {
  await c.card();
  await c.setTokens(c.service.address, 0n);
  await c.fake.control("/next", { outcome: "failed" });
  await tap(c, "r2", "100");
  await sweeps();
  await c.fake.control("/settings", { balance_usd: 0 });
  assert.equal(c.store.owed().length, 1);
  pages.length = 0;
  await alarm.round();
  assert.match(pages.join(), /cover|owed|balance|float/i, "nobody is told until the debt is 90 minutes old");
});
