import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import {
  address, appendTransactionMessageInstruction, compileTransaction, decompileTransactionMessage, generateKeyPairSigner,
  getCompiledTransactionMessageDecoder, getTransactionDecoder, getTransactionEncoder, prependTransactionMessageInstruction,
  type Instruction,
} from "@solana/kit";
import { Refused, type Prepared } from "../src/loads.ts";
import { fromBase, toBase } from "../src/money.ts";
import { company, EMPTY, tap, type Company } from "./support.ts";

let c: Company;
beforeEach(async () => { c = await company(); });
afterEach(() => c.fake.close());

const state = (id: string) => c.store.request(id)!.state;
const spent = async (seat = 2) => fromBase((await c.seat(seat)).spent);
const vault = async () => fromBase(await c.vault());
/** Lands and pays what is open, lets Vibed work for a while, then follows up. Each sweep is one step. */
async function settle(seconds = 120) {
  for (const wait of [0, 0, seconds, 0, 0]) {
    if (wait) await c.pass(wait);
    await c.loads.sweep();
  }
}
const ready = (p: Prepared) => { assert.equal(p.status, "sign"); return p as Extract<Prepared, { status: "sign" }>; };
const prepare = async (id: string, amount = "100", who = c.member) =>
  ready(await c.loads.prepare({ id, org: c.org, seat: 2, human: who.address, onCard: toBase(amount) }));

test("a load goes from the vault to the card and counts at every level", async () => {
  const card = await c.card();
  assert.equal((await tap(c, "r1", "100")).state, "sent");
  await settle();
  assert.equal(state("r1"), "completed");
  assert.equal((await c.vibed.card(card)).balance, toBase("100"));
  assert.equal(await vault(), "2896");
  assert.deepEqual([await spent(2), await spent(1), await spent(0)], ["104", "104", "104"]);
  assert.deepEqual(c.pages, []);
});

test("a new standard card is not ready until it is switched on", async () => {
  await tap(c, "r1", "10", c.member, { newCard: { type: "standard", phone: "+14155550123" } });
  await settle(5);
  await c.pass(5);
  await c.loads.sweep();
  if (state("r1") === "switching") {
    await assert.rejects(prepare("r2"), /still switching on/);
    await settle(300);
  }
  assert.equal(state("r1"), "completed");
  assert.equal(await spent(), "30.5");
  assert.equal(c.store.cards({ org: c.org }).length, 1);
  await assert.rejects(tap(c, "r3", "10", c.member, { newCard: { type: "online" } }), /already has a card/);
});

test("a card cancelled after 'completed' gives everything back", async () => {
  await c.fake.control("/next", { outcome: "not_activated" });
  await tap(c, "r1", "10", c.member, { newCard: { type: "standard", phone: "+14155550123" } });
  await settle();
  assert.equal(state("r1"), "switching");
  await settle(900);
  assert.equal(state("r1"), "returned");
  assert.equal(await vault(), "3000");
  assert.equal(await spent(), "0");
});

for (const outcome of ["failed", "underpaid"]) {
  test(`a load that ends as ${outcome} is returned in full and not retried`, async () => {
    await c.card();
    await c.fake.control("/next", { outcome });
    await tap(c, "r1", "100");
    await settle();
    assert.equal(state("r1"), "returned");
    assert.equal(await vault(), "3000");
    assert.deepEqual([await spent(2), await spent(1), await spent(0)], ["0", "0", "0"]);
    assert.deepEqual(c.store.owed(), []);
    assert.equal(await c.created(), 1);
  });
}

test("an empty float shows the debt, and it clears once the float is refilled", async () => {
  await c.card();
  await c.setTokens(c.service.address, 0n);
  await c.fake.control("/next", { outcome: "failed" });
  await tap(c, "r1", "100");
  await settle();
  assert.equal(state("r1"), "owed");
  assert.deepEqual(c.store.owed(c.org).map((d) => fromBase(d.amount)), ["104"]);
  assert.match(c.pages.join(), /float is too low/);
  await c.setTokens(c.service.address, toBase("200"));
  await settle();
  assert.equal(state("r1"), "returned");
  assert.equal(await vault(), "3000");
});

test("a request that nobody signed in time stays too old, and is never called on its way", async () => {
  await c.card();
  await prepare("r1");
  await c.pass(24 * 3600);
  for (let i = 0; i < 2; i++) await assert.rejects(prepare("r1"), /too old/);
  assert.equal(state("r1"), "dropped");
  assert.equal(await vault(), "3000");
});

test("an expired payment that we did pay stays open and a person is told", async () => {
  await c.card();
  await c.fake.control("/next", { outcome: "expired" });
  await tap(c, "r1", "100");
  await settle();
  assert.equal(state("r1"), "landed");
  assert.match(c.pages.join(), /expired, but we paid/);
});

test("a slow load is never paid twice", async () => {
  await c.card();
  await c.fake.control("/next", { outcome: "slow" });
  await tap(c, "r1", "100");
  await settle(1800);
  assert.equal(state("r1"), "landed");
  await assert.rejects(prepare("r1"), /already on its way/);
  await settle(3600);
  assert.equal(state("r1"), "completed");
  assert.equal(await vault(), "2896");
});

test("a double tap makes one payment and one transfer", async () => {
  await c.card();
  const { tx } = await prepare("r1");
  const signed = await c.sign(tx, c.member);
  await Promise.all([1, 2, 3].map(() => c.loads.submit("r1", c.member.address, signed)));
  await settle();
  assert.equal(await c.created(), 1);
  assert.equal(await vault(), "2896");
});

test("crash: Vibed made the payment but we never saw the answer", async () => {
  await c.card();
  await c.fake.control("/fault", { method: "POST", path: "/payments$", when: "after", drop: true });
  await assert.rejects(prepare("r1"));
  await tap(c, "r1", "100");
  await settle();
  assert.equal(state("r1"), "completed");
  const all = await c.fake.control("/state");
  assert.equal(Object.keys(all.payments).length, 1);
});

test("crash: saved but not sent. A new process sends the same transaction", async () => {
  await c.card();
  c.net.lose = true;
  await tap(c, "r1", "100");
  assert.equal(await vault(), "3000");
  c.net.lose = false;
  c.loads = c.restart();
  await settle();
  await settle();
  assert.equal(state("r1"), "completed");
  assert.equal(await vault(), "2896");
});

test("sending again what the node already has is not news", async () => {
  await c.card();
  c.net.lose = true;
  await tap(c, "r1", "100");
  await c.restart({ chain: { ...c.chain, send: async () => { throw new Error("already processed"); } } }).sweep();
  assert.equal(state("r1"), "sent");
  assert.deepEqual(c.pages, []);
  c.net.lose = false;
  await settle();
  await settle();
  assert.equal(state("r1"), "completed");
});

test("a transaction that died is rebuilt with the same payment", async () => {
  await c.card();
  c.net.lose = true;
  await tap(c, "r1", "100");
  const first = c.store.request("r1")!;
  await assert.rejects(prepare("r1"), /already on its way/);
  c.net.dead = true;
  await c.loads.sweep();
  assert.equal(state("r1"), "quoted");
  const signature = c.store.request("r1")!.signature;
  assert.ok(signature && signature === first.signature, "nothing tells it from a load that was never signed");
  Object.assign(c.net, { lose: false, dead: false });
  await tap(c, "r1", "100");
  await settle();
  const second = c.store.request("r1")!;
  assert.equal(second.state, "completed");
  assert.equal(second.payAddress, first.payAddress);
  assert.notEqual(second.signature, first.signature);
  assert.equal(await c.created(), 1);
  assert.equal(await vault(), "2896");
});

test("database restored from before the load landed: found on chain, never paid again", async () => {
  await c.card();
  const { tx } = await prepare("r1");
  const signed = await c.sign(tx, c.member);
  await c.loads.submit("r1", c.member.address, signed);
  c.store.move("r1", "sent", "quoted", { signature: null }); // the backup knew only this much
  await c.loads.sweep();
  assert.equal(state("r1"), "landed");
  await settle();
  assert.equal(state("r1"), "completed");
  assert.equal(await vault(), "2896");
});

test("anything the wallet did not get from us is refused", async () => {
  await c.card();
  const { tx } = await prepare("r1");
  const { messageBytes } = getTransactionDecoder().decode(tx);
  const message = decompileTransactionMessage(getCompiledTransactionMessageDecoder().decode(messageBytes)) as any;
  const returned = (m: any) => c.sign(new Uint8Array(getTransactionEncoder().encode(compileTransaction(m))), c.member);
  const submit = async (m: any) => c.loads.submit("r1", c.member.address, await returned(m));
  const lighthouse = (accounts: Instruction["accounts"]): Instruction =>
    ({ programAddress: address("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95"), accounts, data: new Uint8Array([1]) });
  const last = message.instructions.at(-1) as Instruction;
  const data = new Uint8Array(last.data!);
  data[8]! ^= 1; // the amount
  const other = await generateKeyPairSigner();

  const bad: Record<string, any> = {
    "changed amount": { ...message, instructions: [...message.instructions.slice(0, -1), { ...last, data }] },
    "changed address": { ...message, instructions: [...message.instructions.slice(0, -1),
      { ...last, accounts: last.accounts!.map((a) => (a.address === c.store.request("r1")!.payAddress ? { ...a, address: other.address } : a)) }] },
    "extra transfer from our account": appendTransactionMessageInstruction(
      { programAddress: EMPTY, accounts: [{ address: c.service.address, role: 3 }, { address: other.address, role: 1 }], data: new Uint8Array(12) }, message),
    "missing instruction": { ...message, instructions: message.instructions.slice(1) },
    "a check that touches our account": prependTransactionMessageInstruction(lighthouse([{ address: c.service.address, role: 0 }]), message),
  };
  for (const [name, m] of Object.entries(bad)) {
    await assert.rejects(submit(m), (e) => e instanceof Refused && /not the one we prepared/.test(e.message), name);
  }
  await assert.rejects(c.loads.submit("r1", c.member.address, tx), /signature is missing/);
  await assert.rejects(c.loads.submit("r1", c.stranger.address, await c.sign(tx, c.member)), /signature is missing/);
  assert.equal(state("r1"), "quoted");
  assert.equal(c.net.sent, 0);

  // Checks added by a wallet, on other accounts, are fine. The program is not deployed here, so it stops at sending.
  assert.equal((await submit(prependTransactionMessageInstruction(lighthouse([{ address: c.member.address, role: 0 }]), message))).state, "sent");
});

test("above the signing limit the manager signs", async () => {
  await c.card();
  const p = await c.loads.prepare({ id: "r1", org: c.org, seat: 2, human: c.member.address, onCard: toBase("300") });
  assert.deepEqual(p, { status: "approval", seat: 1, total: toBase("312") });
  assert.equal(await c.created(), 0);
  await tap(c, "r1", "300", c.manager);
  await settle();
  assert.equal(state("r1"), "completed");
  assert.equal(await spent(), "312");
});

test("a load over a limit is refused at once, also when someone above would have to sign it", async () => {
  await c.card();
  for (const [id, who] of [["r1", c.member], ["r2", c.manager]] as const) {
    await assert.rejects(c.loads.prepare({ id, org: c.org, seat: 2, human: who.address, onCard: toBase("590") }), { message: "Seat 2 has $600.00 left this month. This needs $613.60.", about: { org: c.org, seat: 2 } });
    assert.equal(c.store.request(id), null);
  }
  assert.equal(await c.created(), 0, "Vibed was asked for a payment");
});

test("the limit, strangers, empty seats and tiny amounts are refused before Vibed is asked to take money", async () => {
  await c.card();
  await assert.rejects(prepare("a", "100", c.stranger), /not allowed/);
  await assert.rejects(prepare("b", "8"), /The smallest load is \$9\.00\./);
  await assert.rejects(c.loads.prepare({ id: "d", org: c.org, seat: 2, human: c.manager.address, onCard: toBase("590") }), /Seat 2 has \$600\.00 left/);
  await c.place(2, EMPTY);
  await assert.rejects(prepare("e"), /Nobody is in this seat/);
  assert.equal(c.net.sent, 0);
});

test("removal beats a load that is waiting for its signature", async () => {
  await c.card();
  const { tx } = await prepare("r1");
  const signed = await c.sign(tx, c.member);
  c.store.startRemoval(c.org, 2, 1, c.member.address, []);
  await assert.rejects(c.loads.submit("r1", c.member.address, signed), /being removed/);
  await assert.rejects(prepare("r2"), /being removed|no card/);
  assert.equal(await vault(), "3000");
});

test("a manager who is being removed cannot approve", async () => {
  await c.card();
  c.store.startRemoval(c.org, 1, 1, c.manager.address, []);
  await assert.rejects(prepare("r1", "300", c.manager), /being removed/);
});

test("a replaced person's quote is dead, and money already on its way lands on a frozen card", async () => {
  const card = await c.card();
  const { tx } = await prepare("r1");
  await tap(c, "r2", "50");
  await c.place(2, c.stranger.address);
  await assert.rejects(c.loads.submit("r1", c.member.address, await c.sign(tx, c.member)), /has changed/);
  await settle();
  assert.equal(state("r2"), "completed");
  assert.equal((await c.vibed.card(card)).frozen, true);
  assert.equal(c.store.cards({ id: card })[0]!.left, true);
});

test("a leaver's card that will not freeze is tried again until it does", async () => {
  const card = await c.card();
  c.store.startRemoval(c.org, 2, 1, c.member.address, [card]);
  await c.fake.control("/fault", { method: "POST", path: "/freeze$", status: 409, code: "CARD_NOT_ACTIVE", times: 1 });
  await c.loads.sweep();
  assert.match(c.pages.join(), /still usable/);
  assert.equal((await c.vibed.card(card)).frozen, false);
  await c.loads.sweep();
  assert.equal((await c.vibed.card(card)).frozen, true);
});

test("when someone's time is over they cannot load, their card freezes for good, and the team below goes on", async () => {
  const end = (after: number) => BigInt(Math.floor(c.now() / 1000) + after);
  const card = await c.card();
  await c.place(1, c.manager.address, end(3600)); // the manager above
  await c.pass(3600 + 121);
  assert.equal((await c.seat(1)).holder, EMPTY);
  await tap(c, "r1", "50");
  await settle();
  assert.equal(state("r1"), "completed");
  await assert.rejects(prepare("r2", "300", c.manager), /not allowed/);
  assert.equal((await c.vibed.card(card)).frozen, false);

  await c.place(2, c.member.address, end(3600));
  const again = await c.card();
  await c.pass(3600 + 60); // over on Solana, and within the two minutes that our clock may be off
  const before = await vault();
  await tap(c, "r3", "50").catch(() => {});
  assert.equal(await vault(), before); // the program says no by itself
  await c.loads.sweep();
  assert.equal((await c.vibed.card(again)).frozen, false);
  await c.pass(61);
  await c.loads.sweep();
  assert.equal((await c.vibed.card(again)).frozen, true);
  assert.equal(c.store.cards({ id: again })[0]!.left, true);
  await assert.rejects(prepare("r4"), /Nobody is in this seat/);
});

test("a wrong clock of ours never freezes someone for good before their time is over on Solana", async () => {
  const HOUR = 3_600_000;
  const card = await c.card();
  await c.place(2, c.member.address, BigInt(c.now() / 1000 + 3600));
  const own = await c.card();
  await tap(c, "r1", "50"); // still on its way when our clock jumps
  const ahead = () => c.now() + 2 * HOUR;
  const loads = c.restart({ now: ahead });
  c.net.now = ahead;
  c.net.age = 2 * HOUR; // what the last block looks like to us
  await loads.sweep();
  await loads.sweep();
  await c.pass(120);
  await loads.sweep();
  assert.equal(state("r1"), "completed");
  assert.equal(c.store.cards({ id: own })[0]!.left, false);
  assert.equal((await c.vibed.card(own)).frozen, false);
  assert.equal((await c.vibed.card(card)).frozen, true); // someone placed after them is no question of time
  c.net.age = Infinity;
  await loads.sweep();
  assert.equal(c.store.cards({ id: own })[0]!.left, false);
  // Our clock is right again, and the time runs out.
  c.net.now = c.now;
  c.net.age = 0;
  await c.pass(3600 + 121);
  await c.loads.sweep();
  assert.equal((await c.vibed.card(own)).frozen, true);
});

test("someone in two seats loses only the one whose time is over", async () => {
  await c.place(1, c.member.address);
  const other = (await c.fake.control("/cards", { balance_usd: 0 })).id as string;
  c.store.addCard({ id: other, org: c.org, seat: 1, holderSeq: 2, holder: c.member.address, type: "standard", frozenBy: null, left: false });
  await c.place(2, c.member.address, BigInt(c.now() / 1000 + 60));
  const card = await c.card();
  await c.pass(60 + 121);
  await c.loads.sweep();
  assert.deepEqual(await Promise.all([card, other].map(async (id) => (await c.vibed.card(id)).frozen)), [true, false]);
  assert.equal((await c.loads.prepare({ id: "r1", org: c.org, seat: 1, human: c.member.address, onCard: toBase("50") })).status, "sign");
});

test("money that lands as someone's time ends reaches the card, which then freezes", async () => {
  await c.place(2, c.member.address, BigInt(c.now() / 1000 + 60));
  const card = await c.card();
  await tap(c, "r1", "50");
  await c.pass(60 + 121);
  await settle();
  assert.equal(state("r1"), "completed");
  const at = await c.vibed.card(card);
  assert.deepEqual([at.frozen, fromBase(at.balance!)], [true, "50"]);
});

test("a stranger's tiny return does not block the real one", async () => {
  await c.card();
  await c.setTokens(c.service.address, 0n);
  await c.fake.control("/next", { outcome: "failed" });
  await tap(c, "r1", "100");
  await settle();
  const { buildReturn } = await import("../src/chain.ts");
  await c.setTokens(c.service.address, toBase("500"));
  const record = (await c.record(c.store.request("r1")!.payAddress as never))!;
  await c.chain.send((await buildReturn(record, 1n, c.mint, c.service, await c.chain.lifetime())).tx);
  await settle();
  assert.equal(state("r1"), "returned");
  assert.equal(await vault(), "3000");
});

test("a retired card can be replaced", async () => {
  const card = await c.card();
  await c.fake.control(`/cards/${card}`, { retired: true });
  await assert.rejects(prepare("r1"), /retired this card/);
  await tap(c, "r2", "5", c.member, { newCard: { type: "online" } });
  await settle();
  assert.equal(state("r2"), "completed");
});

test("two refused orders stop that card type for everyone", async () => {
  for (const id of ["r1", "r2"]) {
    await c.fake.control("/next", { outcome: "failed" });
    await tap(c, id, "5", c.member, { newCard: { type: "online" } });
    await settle();
    assert.equal(state(id), "returned");
  }
  await assert.rejects(tap(c, "r3", "5", c.member, { newCard: { type: "online" } }), /paused for a while/);
});

test("the load record is closed only after 48 hours, and then left alone", async () => {
  await c.card();
  await tap(c, "r1", "100");
  await settle();
  const address_ = c.store.request("r1")!.payAddress as never;
  await c.pass(47 * 3600);
  await c.loads.sweep();
  assert.ok(await c.record(address_));
  await c.pass(2 * 3600);
  await c.loads.sweep();
  assert.equal(await c.record(address_), null);
  await c.loads.sweep();
  assert.equal(c.store.request("r1")!.recordClosed, true);
});

test("a request we gave up on is taken up again if the chain shows it was paid", async () => {
  await c.card();
  await c.fake.control("/next", { outcome: "failed" });
  await tap(c, "r1", "100");
  await c.loads.sweep();
  c.store.move("r1", "landed", "dropped"); // as an old backup might have it
  await settle();
  assert.equal(state("r1"), "returned");
  assert.equal(await vault(), "3000");
});

test("one unreadable seat, or a node showing an earlier holder, retires nobody by mistake", async () => {
  const early = await c.chain.seatPath(c.org, 2);
  const bad = (await c.fake.control("/cards", { balance_usd: 0 })).id;
  c.store.addCard({ id: bad, org: c.org, seat: 77, holderSeq: 1, holder: c.owner.address, type: "standard", frozenBy: null, left: false });
  await c.place(2, c.stranger.address);
  const card = await c.card();
  const behind = c.restart({ chain: { ...c.chain, seatPath: async (o: never, s: number) => (s === 2 ? early : c.chain.seatPath(o, s)) } });
  await behind.sweep();
  assert.equal(c.store.cards({ id: card })[0]!.left, false);
  await c.place(2, EMPTY);
  await c.loads.sweep();
  assert.equal(c.store.cards({ id: card })[0]!.left, true);
  assert.equal(c.store.cards({ id: bad })[0]!.left, false);
});

test("a debt is matched with Vibed's ledger, and a missing credit is reported", async () => {
  await c.card();
  await c.fake.control("/next", { outcome: "failed" });
  await tap(c, "r1", "50");
  for (const wait of [0, 0, 120, 0, 0]) { if (wait) await c.pass(wait); await c.loads.sweep(); }
  assert.equal(c.store.request("r1")!.state, "returned");
  assert.deepEqual(c.store.uncredited(), []);
  // Another debt, for which the ledger shows money in and out, and nothing given back.
  const row = { id: "1", type: "x", cardId: null, clientRef: "r2", status: "done" };
  c.vibed.ledger = async () => [{ ...row, amountUsd: "50.50" }, { ...row, amountUsd: "-50.50" }];
  await c.fake.control("/next", { outcome: "failed" });
  await tap(c, "r2", "50");
  for (const wait of [0, 0, 120, 0, 901]) { if (wait) await c.pass(wait); await c.loads.sweep(); }
  assert.ok(c.pages.some((p) => /ledger/.test(p)), c.pages.join());
});

test("a full sweep asked for during a quick one is made up for by the next", async () => {
  const id = await c.card();
  await tap(c, "r1", "100");
  await c.place(2, c.stranger.address);
  const left = () => c.store.cards({ id })[0]!.left; // only a full sweep looks for people who left
  await Promise.all([c.loads.sweep(true), c.loads.sweep()]);
  assert.equal(left(), false);
  await c.loads.sweep(true);
  assert.equal(left(), true);
});
