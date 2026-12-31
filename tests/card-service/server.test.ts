// Attacks on the service's interface. Each test states what must hold; a failing one is an open finding.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, test } from "node:test";
import { kit } from "./modules.ts";
import { Access } from "../../apps/card-service/src/access.ts";
import { Cards } from "../../apps/card-service/src/cards.ts";
import { Changes } from "../../apps/card-service/src/changes.ts";
import { toBase } from "../../apps/card-service/src/money.ts";
import { createService } from "../../apps/card-service/src/server.ts";
import { company, EMPTY, tap, type Company } from "../../apps/card-service/test/support.ts";

type Who = Company["member"];
let c: Company, access: Access, base: string, close: () => void, log: string[];
/** Runs inside our call to Vibed, before (true) or after it takes effect there. */
let around: { before?: (frozen: boolean) => Promise<void>; after?: (frozen: boolean) => Promise<void> };

beforeEach(async () => {
  c = await company();
  log = [];
  around = {};
  const { store, chain, loads, service: signer, mint, now } = c;
  const vibed = new Proxy(c.vibed, {
    get(target, key) {
      if (key === "setFrozen") return async (id: string, frozen: boolean) => {
        const { before, after } = around;
        around = {};
        await before?.(frozen);
        await target.setFrozen(id, frozen);
        await after?.(frozen);
      };
      const v = (target as any)[key];
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
  access = new Access("Nenos", "https://nenos.example", now);
  const server = createService({
    access, loads, cards: new Cards({ store, vibed, chain, loads }), changes: new Changes({ store, chain, signer, mint, now }),
    store, chain, webhookSecret: "hook", log: (l) => log.push(l),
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
async function signed(who: Who, message: string) {
  const [s] = await who.signMessages([kit.createSignableMessage(message)]);
  return { message, signature: Buffer.from(s![who.address]!).toString("base64") };
}
async function login(who: Who): Promise<string> {
  const { message } = await call(null, "POST", "/signin/challenge", { wallet: who.address });
  return (await call(null, "POST", "/signin", await signed(who, message))).token;
}
async function confirmed(who: Who, token: string, seat: number, action: string) {
  const { message } = await call(token, "POST", `/orgs/${c.org}/seats/${seat}/confirm`, { action });
  return call(token, "POST", `/orgs/${c.org}/seats/${seat}/${action}`, await signed(who, message));
}
const walletSigns = async (tx: string, who: Who) => Buffer.from(await c.sign(new Uint8Array(Buffer.from(tx, "base64")), who)).toString("base64");
async function change(who: Who, token: string, body: object) {
  const p = await call(token, "POST", "/changes", body);
  if (p.error) return p;
  return { ...(await call(token, "POST", `/changes/${p.id}/submit`, { tx: await walletSigns(p.tx, who) })), org: p.org };
}
const at = (seat: number) => `/orgs/${c.org}/seats/${seat}`;
const terms = { limit: "500", signMax: "100" };

// ---- freezing
test("a freeze from above wins over an unfreeze that was already on its way", async () => {
  const card = await c.card();
  const [member, manager] = [await login(c.member), await login(c.manager)];
  await call(member, "POST", `${at(2)}/freeze`);
  let pressed: any;
  around = { before: async () => { pressed = call(manager, "POST", `${at(2)}/freeze`); await Promise.race([pressed, new Promise((ok) => setTimeout(ok, 500))]); } };
  await call(member, "POST", `${at(2)}/unfreeze`);
  assert.equal((await pressed).frozen, true, "the manager was told that the card is frozen");
  assert.equal((await c.vibed.card(card)).frozen, true);
  assert.equal(c.store.cards({ id: card })[0]!.frozenBy, "above");
});

test("removal during an unfreeze whose answer is lost: the leaver's card ends up frozen", async () => {
  const card = await c.card();
  const [member, manager] = [await login(c.member), await login(c.manager)];
  await call(member, "POST", `${at(2)}/freeze`);
  let removal: any;
  around = {
    before: async () => { removal = confirmed(c.manager, manager, 2, "removal"); await Promise.race([removal, new Promise((ok) => setTimeout(ok, 500))]); },
    after: async () => { throw new Error("the connection was lost"); },
  };
  await call(member, "POST", `${at(2)}/unfreeze`);
  await removal;
  for (let i = 0; i < 3; i++) await c.loads.sweep();
  assert.equal((await c.vibed.card(card)).frozen, true, "marked as frozen, but it works");
});

test("a card that arrives while its holder's removal is starting is frozen by the next sweeps", async () => {
  await tap(c, "r1", "5", c.member, { newCard: { type: "online" } });
  await c.loads.sweep();
  await c.loads.sweep();
  await c.pass(60);
  await c.loads.sweep();
  const [row] = c.store.cards({ seat: 2 });
  // The removal had listed the cards just before this one was written down.
  c.store.startRemoval(c.org, 2, 1, c.member.address, []);
  for (let i = 0; i < 2; i++) await c.loads.sweep();
  assert.equal((await c.vibed.card(row!.id)).frozen, true);
});

// ---- people being removed
test("a change prepared before the removal started cannot be sent after it", async () => {
  await c.card();
  const [owner, manager] = [await login(c.owner), await login(c.manager)];
  const p = await call(manager, "POST", "/changes", { kind: "setHolder", org: c.org, seat: 2, holder: c.stranger.address });
  const tx = await walletSigns(p.tx, c.manager);
  await confirmed(c.owner, owner, 1, "removal");
  const r = await call(manager, "POST", `/changes/${p.id}/submit`, { tx });
  assert.ok(r.status >= 400, "the leaving manager seated a second wallet");
  assert.equal((await c.seat(2)).holder, c.member.address);
});

// ---- other people's things
test("a stranger who knows a request id learns nothing from it", async () => {
  await c.card();
  const id = randomUUID();
  await tap(c, id, "100");
  const r = await call(await login(c.stranger), "POST", `/loads/${id}/submit`, { tx: "AAAA" });
  assert.ok(r.status >= 400 && r.total === undefined, JSON.stringify(r));
});

test("a confirmation is bound to its action, seat, company and wallet", async () => {
  await c.card();
  const [member, stranger] = [await login(c.member), await login(c.stranger)];
  const ask = async (seat = 2, action = "reveal") => signed(c.member, (await call(member, "POST", `${at(seat)}/confirm`, { action })).message);
  assert.equal((await call(member, "POST", `${at(1)}/reveal`, await ask())).status, 401);
  assert.equal((await call(member, "POST", `/orgs/${c.stranger.address}/seats/2/reveal`, await ask())).status, 401);
  assert.equal((await call(member, "POST", `${at(2)}/walletLink`, await ask())).status, 401);
  assert.equal((await call(stranger, "POST", `${at(2)}/reveal`, await ask())).status, 401);
  assert.equal((await call(null, "POST", "/signin", await ask())).status, 401);
  const old = await ask();
  await c.pass(301);
  assert.equal((await call(member, "POST", `${at(2)}/reveal`, old)).status, 401);
  assert.ok((await call(member, "POST", `${at(2)}/reveal`, await ask())).number);
});

test("a former holder reaches nothing, and the next one does not get the old card", async () => {
  await c.card();
  const old = await login(c.member);
  await c.place(2, c.stranger.address);
  for (const action of ["reveal", "codes", "walletLink"]) {
    assert.equal((await confirmed(c.member, old, 2, action)).status, 403);
    assert.equal((await confirmed(c.stranger, await login(c.stranger), 2, action)).status, 404);
  }
  assert.equal((await call(old, "GET", `${at(2)}/card`)).status, 403);
  assert.equal((await call(old, "POST", `${at(2)}/unfreeze`)).status, 403);
});

test("details, codes and phone numbers are in no log, page or error, even when Vibed fails", async () => {
  const phone = "+14155550199";
  const card = await c.card();
  const member = await login(c.member);
  const shown = await confirmed(c.member, member, 2, "reveal");
  await c.fake.control(`/cards/${card}/otp`, { code: "735519" });
  const texts: string[] = [];
  for (const [action, path] of [["reveal", "/cards/[^/]+$"], ["codes", "/codes$"], ["walletLink", "/wallet-code$"]] as const) {
    await c.fake.control("/fault", { path, status: 500, code: "INTERNAL" });
    texts.push(JSON.stringify(await confirmed(c.member, member, 2, action)));
  }
  await c.place(2, EMPTY);
  await c.place(2, c.member.address);
  await c.fake.control("/fault", { method: "POST", path: "/payments$", status: 400, code: "CARDHOLDER_REJECTED" });
  texts.push(JSON.stringify(await call(member, "POST", "/loads", { id: randomUUID(), org: c.org, seat: 2, onCard: "10", newCard: { type: "standard", phone } })));
  const all = [...texts, ...log, ...c.pages].join("\n");
  for (const secret of [shown.number, "735519", phone]) assert.ok(!all.includes(secret), secret);
  assert.ok(log.length >= 3);
});

// ---- one person against everyone
test("anyone asking for sign-in messages cannot stop a removal", async () => {
  await c.card();
  const manager = await login(c.manager);
  let refused = false;
  for (let i = 0; i < 10_000 && !refused; i++) {
    try { access.ask(c.stranger.address, "signin", "sign in"); } catch { refused = true; }
  }
  const r = await call(manager, "POST", `${at(2)}/confirm`, { action: "removal" });
  assert.equal(r.status, 200, r.error);
});

test("one wallet signing in again and again cannot lock everyone out", async () => {
  for (let i = 0; i < 10_000; i++) {
    try { access.open(c.stranger.address); } catch { break; }
  }
  assert.ok(await login(c.member), "nobody can sign in for 12 hours");
});

test("one person preparing companies without making them does not use up everyone's day", async () => {
  const stranger = await login(c.stranger);
  for (let i = 0; i < 50; i++) await call(stranger, "POST", "/changes", { kind: "createOrg", ...terms, holder: null });
  const r = await call(await login(c.owner), "POST", "/changes", { kind: "createOrg", ...terms, holder: null });
  assert.equal(r.status, 200, r.error);
});

test("a manager who uses up the company's changes cannot stop the owner from closing the branch", async () => {
  const [owner, manager] = [await login(c.owner), await login(c.manager)];
  for (let i = 0; i < 300; i++) await call(manager, "POST", "/changes", { kind: "setTerms", org: c.org, seat: 2, limit: "50" });
  const r = await call(owner, "POST", "/changes", { kind: "setTerms", org: c.org, seat: 1, active: false });
  assert.equal(r.status, 200, r.error);
});

test("a stranger with an empty company of their own cannot use up Vibed's card orders for everyone", async () => {
  await c.fake.control("/settings", { rate_limit_at: "create" });
  const stranger = await login(c.stranger);
  const { org } = await change(c.stranger, stranger, { kind: "createOrg", ...terms, holder: c.stranger.address });
  for (let i = 0; i < 60; i++) await call(stranger, "POST", "/loads", { id: randomUUID(), org, seat: 0, onCard: "5", newCard: { type: "online" } });
  const r = await call(await login(c.member), "POST", "/loads", { id: randomUUID(), org: c.org, seat: 2, onCard: "5", newCard: { type: "online" } });
  assert.equal(r.status, "sign", r.error);
});

// ---- smaller
test("a person in two seats may make a move that the program allows them", async () => {
  const [owner, manager] = [await login(c.owner), await login(c.manager)];
  const { org } = await change(c.owner, owner, { kind: "createOrg", ...terms, holder: c.manager.address });
  for (const parent of [0, 0]) assert.ok((await change(c.manager, manager, { kind: "createSeat", org, parent, ...terms, canManage: true })).signature);
  assert.ok((await change(c.manager, manager, { kind: "setHolder", org, seat: 1, holder: c.manager.address })).signature);
  const r = await change(c.manager, manager, { kind: "moveSeat", org, seat: 2, newParent: 1 });
  assert.ok(r.signature, r.error);
});

test("a malformed address in the URL is a bad request, not our error", async () => {
  assert.equal((await call(null, "GET", "/%zz")).status, 400);
  assert.deepEqual(log, []);
});
