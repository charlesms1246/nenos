import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, test } from "node:test";
import { createSignableMessage, type KeyPairSigner } from "@solana/kit";
import { Access } from "../src/access.ts";
import { Cards } from "../src/cards.ts";
import { Changes } from "../src/changes.ts";
import { toBase } from "../src/money.ts";
import { createService } from "../src/server.ts";
import { sign } from "../../../tests/fake-vibed/server.mjs";
import { company, tap, type Company } from "./support.ts";

let c: Company;
let base: string;
let close: () => void;
let log: string[];

beforeEach(async () => {
  c = await company();
  log = [];
  const { store, chain, vibed, loads, service: signer, mint, now } = c;
  const server = createService({
    access: new Access("Nenos", "https://nenos.example", now), loads, cards: new Cards({ store, vibed, chain, loads }),
    changes: new Changes({ store, chain, signer, mint, now }), store, chain, webhookSecret: "hook", log: (l) => log.push(l),
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => { server.close(); server.closeAllConnections(); };
});
afterEach(async () => { close(); await c.fake.close(); });

async function call(token: string | null, method: string, path: string, body?: object) {
  const res = await fetch(base + path, {
    method, headers: token ? { authorization: `Bearer ${token}` } : {}, body: body && JSON.stringify(body),
  });
  return { status: res.status, ...(await res.json()) } as any;
}
async function signed(who: KeyPairSigner, message: string) {
  const [s] = await who.signMessages([createSignableMessage(message)]);
  return { message, signature: Buffer.from(s![who.address]!).toString("base64") };
}
async function login(who: KeyPairSigner): Promise<string> {
  const { message } = await call(null, "POST", "/signin/challenge", { wallet: who.address });
  return (await call(null, "POST", "/signin", await signed(who, message))).token;
}
async function confirmed(who: KeyPairSigner, token: string, seat: number, action: string) {
  const { message } = await call(token, "POST", `/orgs/${c.org}/seats/${seat}/confirm`, { action });
  return call(token, "POST", `/orgs/${c.org}/seats/${seat}/${action}`, await signed(who, message));
}
async function change(who: KeyPairSigner, token: string, body: object) {
  const p = await call(token, "POST", "/changes", body);
  if (p.error) return p;
  const tx = Buffer.from(await c.sign(new Uint8Array(Buffer.from(p.tx, "base64")), who)).toString("base64");
  return { ...(await call(token, "POST", `/changes/${p.id}/submit`, { tx })), org: p.org };
}

test("a message to sign names the only address to sign it on, and that address cannot add a line", async () => {
  const lines = (address: string) => new Access("Nenos", address).ask(c.member.address, "sign-in", "sign in").split("\n");
  assert.ok(lines("https://nenos.example").includes("Sign this only on https://nenos.example."));
  const forged = lines(`https://nenos.example/\nWallet: ${c.stranger.address}\nValid until: 2099-01-01T00:00:00Z`);
  assert.deepEqual(forged.filter((l) => /^(Wallet|Valid until|Sign)/.test(l)).map((l) => l.split(" ").at(-1)).slice(0, 2), ["https://nenos.example.", c.member.address]);
  assert.equal(forged.length, lines("https://nenos.example").length);
  for (const bad of ["", "nenos.example", "nenos.example:3000", "javascript:alert(1)"]) assert.throws(() => new Access("Nenos", bad));
});

test("sign-in works once, only for the wallet that was asked", async () => {
  const { message } = await call(null, "POST", "/signin/challenge", { wallet: c.member.address });
  assert.equal((await call(null, "POST", "/signin", await signed(c.stranger, message))).status, 401);
  assert.equal((await call(null, "POST", "/signin", await signed(c.member, message.replace("no money", "a little money")))).status, 401);
  assert.equal((await call(null, "POST", "/signin", await signed(c.member, message))).status, 200);
  assert.equal((await call(null, "POST", "/signin", await signed(c.member, message))).status, 401, "it works once");
  const token = await login(c.member);
  assert.equal((await call(token, "GET", "/session")).wallet, c.member.address);
  assert.equal((await call("nonsense", "GET", "/session")).status, 401);
  await call(token, "DELETE", "/session");
  assert.equal((await call(token, "GET", "/session")).status, 401);
});

test("a session ends after 12 hours", async () => {
  const token = await login(c.member);
  await c.pass(12 * 3600 + 1);
  assert.equal((await call(token, "GET", "/session")).status, 401);
});

test("a load over HTTP", async () => {
  await c.card();
  const token = await login(c.member);
  const id = randomUUID();
  const p = await call(token, "POST", "/loads", { id, org: c.org, seat: 2, onCard: "100" });
  assert.deepEqual([p.status, p.total, p.price], ["sign", "104", { onCard: "100", cardPrice: "0", vibedFee: "3", ourFee: "1" }]);
  const tx = Buffer.from(await c.sign(new Uint8Array(Buffer.from(p.tx, "base64")), c.member)).toString("base64");
  assert.equal((await call(token, "POST", `/loads/${id}/submit`, { tx })).state, "sent");
  assert.equal((await call(await login(c.manager), "GET", `/loads/${id}`)).state, "sent");
  assert.equal((await call(await login(c.stranger), "GET", `/loads/${id}`)).status, 404);
});

test("bad input is refused with a readable sentence", async () => {
  const token = await login(c.member);
  const good = { id: randomUUID(), org: c.org, seat: 2, onCard: "100" };
  for (const bad of [{ onCard: 100 }, { onCard: "1e3" }, { onCard: "-5" }, { onCard: "1.005" }, { seat: "x" }, { seat: -1 }, { org: "x" }, { id: "1" }, { newCard: { type: "gold" } }]) {
    const r = await call(token, "POST", "/loads", { ...good, ...bad });
    assert.equal(r.status, 400, JSON.stringify(bad));
    assert.match(r.error, /missing or wrong/);
  }
  assert.equal((await call(token, "POST", "/loads", { ...good, seat: 99 })).status, 404);
  assert.equal((await call(token, "GET", "/nothing")).status, 404);
  assert.deepEqual(log, []);
});

test("only the person in the seat sees card details, each time with a new signature", async () => {
  await c.card();
  const [member, manager] = [await login(c.member), await login(c.manager)];
  const shown = await confirmed(c.member, member, 2, "reveal");
  assert.ok(shown.number && shown.cvv);
  assert.equal((await confirmed(c.manager, manager, 2, "reveal")).status, 403);
  // A signature for one action does not work for another, for another session, or twice.
  const ask = () => call(member, "POST", `/orgs/${c.org}/seats/2/confirm`, { action: "codes" });
  const codes = await signed(c.member, (await ask()).message);
  assert.equal((await call(member, "POST", `/orgs/${c.org}/seats/2/reveal`, codes)).status, 401);
  const again = await signed(c.member, (await ask()).message);
  assert.equal((await call(manager, "POST", `/orgs/${c.org}/seats/2/codes`, again)).status, 401);
  const once = await signed(c.member, (await ask()).message);
  assert.ok((await call(member, "POST", `/orgs/${c.org}/seats/2/codes`, once)).codes);
  assert.equal((await call(member, "POST", `/orgs/${c.org}/seats/2/codes`, once)).status, 401);
  assert.deepEqual(log, []);
});

test("a freeze from above cannot be undone from below", async () => {
  await c.card();
  const [member, manager, stranger] = [await login(c.member), await login(c.manager), await login(c.stranger)];
  const at = `/orgs/${c.org}/seats/2`;
  assert.equal((await call(stranger, "POST", `${at}/freeze`)).status, 403);
  assert.equal((await call(stranger, "GET", `${at}/card`)).status, 403);
  assert.equal((await call(member, "POST", `${at}/freeze`)).frozen, true);
  assert.equal((await call(member, "POST", `${at}/unfreeze`)).frozen, false);
  await call(manager, "POST", `${at}/freeze`);
  await call(member, "POST", `${at}/freeze`);
  assert.equal((await call(member, "POST", `${at}/unfreeze`)).status, 403);
  assert.equal((await call(member, "GET", `${at}/card`)).card.frozenBy, "above");
  assert.equal((await call(manager, "POST", `${at}/unfreeze`)).frozen, false);
});

test("the tree is built and changed over HTTP", async () => {
  const owner = await login(c.owner);
  const terms = { limit: "500", signMax: "100" };
  const made = await change(c.owner, owner, { kind: "createOrg", ...terms, holder: c.manager.address });
  assert.ok(made.signature, made.error);
  const org = made.org;
  const manager = await login(c.manager);
  for (const parent of [0, 1]) {
    const r = await change(c.manager, manager, { kind: "createSeat", org, parent, ...terms, canManage: true });
    assert.ok(r.signature, r.error);
  }
  assert.ok((await change(c.manager, manager, { kind: "setHolder", org, seat: 1, holder: c.member.address })).signature);
  const member = await login(c.member);
  assert.ok((await change(c.member, member, { kind: "setTerms", org, seat: 2, limit: "50" })).signature);
  assert.ok((await change(c.manager, manager, { kind: "moveSeat", org, seat: 2, newParent: 0 })).signature);
  const [seat] = await c.chain.seatPath(org, 2);
  assert.deepEqual([seat!.parent, seat!.limit, seat!.signMax], [0, toBase("50"), toBase("100")]);

  const refused = [
    [member, { kind: "setTerms", org, seat: 2, limit: "50" }, 403], // moved away from this person
    [member, { kind: "setHolder", org, seat: 1, holder: null }, 403], // their own seat
    [owner, { kind: "setHolder", org, seat: 0, holder: null }, 403],
    [owner, { kind: "setHolder", org, seat: 1, holder: c.service.address }, 400],
    [owner, { kind: "moveSeat", org, seat: 1, newParent: 1 }, 409],
    [owner, { kind: "withdraw", org, amount: "1" }, 400],
  ] as const;
  for (const [token, body, status] of refused) assert.equal((await call(token, "POST", "/changes", body)).status, status, JSON.stringify(body));
});

test("removing a person freezes their card and leaves the team alone", async () => {
  const card = await c.card();
  const manager = await login(c.manager);
  assert.equal((await confirmed(c.member, await login(c.member), 2, "removal")).status, 403);
  const { cards } = await confirmed(c.manager, manager, 2, "removal");
  assert.deepEqual(cards.map((x: any) => [x.id, x.frozen]), [[card, true]]);
  assert.equal((await call(manager, "POST", `/orgs/${c.org}/seats/2/unfreeze`)).status, 404);
  assert.ok((await change(c.manager, manager, { kind: "setHolder", org: c.org, seat: 2, holder: null })).signature);
  assert.equal((await call(manager, "GET", `/orgs/${c.org}/seats/2/removal`)).cards.length, 1);
});

test("a manager who is being removed has no power left, and their team still loads", async () => {
  await c.card();
  const [owner, manager] = [await login(c.owner), await login(c.manager)];
  await confirmed(c.owner, owner, 1, "removal");
  assert.equal((await call(manager, "POST", `/orgs/${c.org}/seats/2/freeze`)).status, 403);
  assert.equal((await confirmed(c.manager, manager, 2, "removal")).status, 403);
  assert.equal((await call(manager, "POST", "/changes", { kind: "setHolder", org: c.org, seat: 2, holder: null })).status, 403);
  assert.ok((await change(c.owner, owner, { kind: "setHolder", org: c.org, seat: 1, holder: null })).signature);
  assert.equal((await tap(c, randomUUID(), "100")).state, "sent");
});

test("seating someone's wallet and removing it does not touch their real card", async () => {
  const card = await c.card(); // the member's, in seat 2 under the manager
  const owner = await login(c.owner);
  // Seat 3 belongs to a second branch, whose head is the stranger.
  await change(c.owner, owner, { kind: "createSeat", org: c.org, parent: 0, limit: "10", signMax: "10", canManage: true });
  await change(c.owner, owner, { kind: "createSeat", org: c.org, parent: 3, limit: "10", signMax: "10", canManage: false });
  await change(c.owner, owner, { kind: "setHolder", org: c.org, seat: 3, holder: c.stranger.address });
  const stranger = await login(c.stranger);
  assert.ok((await change(c.stranger, stranger, { kind: "setHolder", org: c.org, seat: 4, holder: c.member.address })).signature);
  assert.deepEqual((await confirmed(c.stranger, stranger, 4, "removal")).cards, [{ id: card, seat: 2, outOfReach: true }]);
  assert.equal((await c.vibed.card(card)).frozen, false);
  assert.equal((await tap(c, randomUUID(), "50")).state, "sent");
});

test("a webhook needs the right signature", async () => {
  assert.equal((await call(null, "POST", "/webhooks/vibed", { id: "e", type: "payment.completed" })).status, 401);
});

test("a webhook looks at recent loads only, and leaves the rest to the timer", async () => {
  await c.card();
  await tap(c, "old", "10");
  await c.loads.sweep(); // lands
  await c.pass(6 * 60);
  await c.place(2, c.stranger.address); // so that both can be under way at once
  await c.fake.control("/cards", { balance_usd: 0, type: "standard" }).then(({ id }: { id: string }) => c.store.addCard({ id, org: c.org, seat: 2, holderSeq: 2, holder: c.stranger.address, type: "standard", frozenBy: null, left: false }));
  await tap(c, "new", "10", c.stranger);
  const body = JSON.stringify({ id: "e", type: "payment.completed" });
  const res = await fetch(`${base}/webhooks/vibed`, { method: "POST", headers: { "x-vibed-signature": sign(body, "hook") }, body });
  assert.equal(res.status, 200);
  for (let i = 0; i < 40 && c.store.request("new")!.state === "sent"; i++) await new Promise((done) => setTimeout(done, 50));
  assert.deepEqual(["new", "old"].map((id) => c.store.request(id)!.state), ["landed", "landed"]);
  await new Promise((done) => setTimeout(done, 300));
  assert.equal(c.store.cards({ holder: c.member.address })[0]!.left, false, "it looked for people who left, which reads every seat");
  await c.loads.sweep();
  assert.equal(c.store.cards({ holder: c.member.address })[0]!.left, true);
});

test("the ID check follows the seat, not the person", async () => {
  const [owner, member] = [await login(c.owner), await login(c.member)];
  assert.deepEqual(await confirmed(c.member, member, 2, "identity"), { status: 200, holds: true, holderSeq: 1 });
  await confirmed(c.owner, owner, 2, "removal");
  assert.equal((await confirmed(c.member, member, 2, "identity")).holds, false);
  assert.equal((await confirmed(c.stranger, await login(c.stranger), 2, "identity")).holds, false);
  assert.equal((await confirmed(c.manager, await login(c.manager), 1, "identity")).holds, true);
  await change(c.owner, owner, { kind: "setTerms", org: c.org, seat: 1, active: false });
  assert.equal((await confirmed(c.manager, await login(c.manager), 1, "identity")).holds, false);
});

test("from the second their time is over someone proves nothing, sees no card details and can take nobody's card away", async () => {
  const card = await c.card();
  await c.place(1, c.manager.address, BigInt(c.now() / 1000 + 60));
  const manager = await login(c.manager);
  assert.equal((await confirmed(c.manager, manager, 1, "identity")).holds, true);
  await c.pass(60);
  assert.equal((await confirmed(c.manager, manager, 1, "identity")).holds, false);
  assert.equal((await confirmed(c.manager, manager, 1, "reveal")).status, 403);
  assert.equal((await confirmed(c.manager, manager, 2, "removal")).status, 403);
  assert.equal((await c.vibed.card(card)).frozen, false);
});

test("someone whose time ran out is listed like a person who was removed, with or without a card, also after the seat is filled again", async () => {
  const owner = await login(c.owner), manager = await login(c.manager);
  const listed = (seat: number, seq: number, who = owner) => call(who, "GET", `/orgs/${c.org}/seats/${seat}/removal/${seq}`);
  await c.place(2, c.stranger.address, BigInt(c.now() / 1000 + 60)); // the second person there
  const card = await c.card();
  await c.pass(60);
  assert.equal((await listed(2, 2)).holder, null, "not certain yet");
  await c.fake.control("/fault", { method: "POST", path: `/cards/${card}/freeze$`, status: 500, code: "INTERNAL", times: 1 });
  await c.pass(121);
  assert.equal((await listed(2, 2, await login(c.member))).status, 403);
  assert.deepEqual((await listed(2, 2, manager)).cards.map((x: any) => [x.id, x.frozen]), [[card, false]]);
  await c.loads.sweep(); // this freeze fails
  assert.equal((await listed(2, 2)).cards[0].frozen, false);
  await c.loads.sweep();
  assert.equal((await listed(2, 2)).cards[0].frozen, true);
  // No card, and somebody else sits there before anyone asks.
  await c.place(1, c.stranger.address, BigInt(c.now() / 1000 + 60));
  await c.pass(60);
  await c.place(1, c.member.address);
  const gone = await listed(1, 2);
  assert.deepEqual([!!gone.holder, gone.cards], [true, []]);
  assert.equal((await listed(1, 3)).holder, null, "sits there now");
});

test("after the seat is empty, the leaver's cards in other seats are still listed, and an earlier leaver's are not", async () => {
  const old = await c.card();
  const owner = await login(c.owner);
  await confirmed(c.owner, owner, 2, "removal");
  await c.place(2, c.stranger.address); // the second person, who also has a card in seat 1
  await c.place(1, c.stranger.address);
  const other = (await c.fake.control("/cards", { balance_usd: 0 })).id;
  c.store.addCard({ id: other, org: c.org, seat: 1, holderSeq: 2, holder: c.stranger.address, type: "standard", frozenBy: null, left: false });
  await confirmed(c.owner, owner, 2, "removal");
  await change(c.owner, owner, { kind: "setHolder", org: c.org, seat: 2, holder: null });
  const r = await call(owner, "GET", `/orgs/${c.org}/seats/2/removal`);
  assert.equal(r.holder, c.stranger.address);
  assert.deepEqual(r.cards.map((x: any) => [x.id, x.frozen]), [[other, true]]);
  const past = await call(owner, "GET", `/orgs/${c.org}/seats/2/card/1`);
  assert.deepEqual(past.cards.map((x: any) => x.card.id), [old]);
  assert.ok(Array.isArray(past.cards[0].purchases.rows));
  assert.equal((await call(await login(c.member), "GET", `/orgs/${c.org}/seats/2/card/1`)).status, 403);
  const first = await call(owner, "GET", `/orgs/${c.org}/seats/2/removal/1`);
  assert.deepEqual([first.holder, first.cards.map((x: any) => x.id)], [c.member.address, [old]]);
  assert.equal((await call(owner, "GET", `/orgs/${c.org}/seats/2/removal/9`)).holder, null);
  assert.equal((await call(owner, "GET", `/orgs/${c.org}/seats/2/removal/x`)).status, 400);
});

test("an unfreeze that takes effect late does not leave a leaver's card working", async () => {
  const card = await c.card();
  await confirmed(c.manager, await login(c.manager), 2, "removal");
  await c.vibed.setFrozen(card, false); // our unfreeze, arriving after the removal
  await c.pass(301);
  await c.loads.sweep();
  await c.loads.sweep();
  assert.equal((await c.vibed.card(card)).frozen, true);
});

test("a team cannot be moved so deep that its loads would fail", async () => {
  const owner = await login(c.owner);
  const org = c.org;
  const terms = { limit: "100", signMax: "100", canManage: true };
  // Seats 3 to 7 hang below each other under seat 0, so seat 7 is on level 6.
  for (const parent of [0, 3, 4, 5, 6]) assert.ok((await change(c.owner, owner, { kind: "createSeat", org, parent, ...terms })).signature);
  const move = (seat: number, newParent: number) => call(owner, "POST", "/changes", { kind: "moveSeat", org, seat, newParent });
  assert.equal((await move(1, 7)).status, 200); // seats 1 and 2 would be on levels 7 and 8
  assert.ok((await change(c.owner, owner, { kind: "createSeat", org, parent: 7, ...terms })).signature);
  const r = await move(1, 8);
  assert.equal(r.status, 409);
  assert.match(r.error, /levels deep/);
});

test("card details are refused while the Solana node is behind", async () => {
  await c.card();
  const member = await login(c.member);
  c.net.age = 6 * 60_000;
  assert.equal((await confirmed(c.member, member, 2, "reveal")).status, 503);
  c.net.age = 0;
  assert.equal((await confirmed(c.member, member, 2, "reveal")).status, 200);
});

test("showing many cards reads the company once, and never decides about details or freezing from an old read", async () => {
  const card = await c.card();
  const [owner, member] = [await login(c.owner), await login(c.member)];
  let reads = 0;
  const { seats, seatPath } = c.chain;
  c.chain.seats = async (org) => { reads++; return seats(org); };
  c.chain.seatPath = async (org, seat) => { reads++; return seatPath.call(c.chain, org, seat); };
  const url = `/orgs/${c.org}/seats/2`;
  await Promise.all([0, 1, 2, 2].map((s) => call(owner, "GET", `/orgs/${c.org}/seats/${s}/card`)));
  assert.equal((await call(member, "GET", `${url}/card`)).card.id, card);
  assert.ok(reads <= 1, `${reads} reads`);
  // Moved out this moment, straight on the chain.
  await c.place(2, c.stranger.address);
  assert.equal((await call(member, "POST", `${url}/freeze`)).status, 403);
  assert.equal((await confirmed(c.member, member, 2, "reveal")).status, 403);
  await new Promise((done) => setTimeout(done, 1050));
  assert.equal((await call(member, "GET", `${url}/card`)).status, 403);
});

test("the state of a load is told without a sign-in, and nothing else about it", async () => {
  await c.card();
  const id = randomUUID();
  await tap(c, id, "10");
  assert.deepEqual(await call(null, "GET", `/loads/${id}/state`), { status: 200, state: "sent" });
  assert.equal((await call(null, "GET", `/loads/${id}`)).status, 401);
  assert.equal((await call(null, "GET", `/loads/${randomUUID()}/state`)).status, 404);
});

test("a refusal over a limit says which seat it is about, so that the site can name it", async () => {
  await c.card();
  const r = await call(await login(c.member), "POST", "/loads", { id: randomUUID(), org: c.org, seat: 2, onCard: "590" });
  assert.deepEqual(r, { status: 409, error: "Seat 2 has $600.00 left this month. This needs $613.60.", org: c.org, seat: 2 });
});
