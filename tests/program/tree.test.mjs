import { test } from "node:test";
import assert from "node:assert/strict";
import { ZERO, ok, refused, world } from "./world.mjs";

const BIG = 10n ** 9n;
//        0 boss
//      /        \
//    a (ann)    b (bob)
//    |
//   a1 (amy)
async function tree() {
  const w = await world();
  const boss = await w.person();
  const org = await w.createOrg({ limit: BIG, holder: boss.address });
  const a = await w.addSeat(org, 0), b = await w.addSeat(org, 0);
  const a1 = await w.addSeat(org, a.id);
  return { w, org, boss, a, b, a1 };
}

test("create_org: seat 0 as asked; a zero holder leaves it empty with no person number", async () => {
  const w = await world();
  const boss = await w.person();
  const org = await w.createOrg({ limit: 7n, sign_max: 3n, holder: boss.address });
  const s = await w.seat(org, 0);
  assert.deepEqual([s.holder, s.holder_seq, s.limit, s.sign_max, s.spent, s.can_manage, s.active], [boss.address, 1, 7n, 3n, 0n, true, true]);
  const empty = await w.seat(await w.createOrg({ limit: 7n }), 0);
  assert.deepEqual([empty.holder, empty.holder_seq], [ZERO, 0]);
});

test("create_org: the vault may already exist; a taken org_id is refused", async () => {
  const w = await world();
  const owner = await w.person();
  const { org, ix } = await w.createOrgIx(owner, { id: 42n });
  w.putToken(org.vault, org.address, 9n);
  ok(await w.send(ix));
  assert.equal(w.tokens(org.vault), 9n);
  const { ix: again } = await w.createOrgIx(await w.person(), { id: 42n });
  refused(await w.send(again), /already in use|Custom/i);
});

test("create_seat: by the parent's holder, someone above or the owner; new seats start empty", async () => {
  const { w, org, boss, a, b, a1 } = await tree();
  for (const by of [a.holder, boss, org.owner]) {
    const { id, ix } = await w.createSeatIx(org, a.id, by, { limit: 5n, sign_max: 4n, can_manage: false });
    ok(await w.send(ix));
    const s = await w.seat(org, id);
    assert.deepEqual([s.seat_id, s.parent, s.holder, s.holder_seq, s.limit, s.sign_max, s.can_manage, s.active, s.spent], [id, a.id, ZERO, 0, 5n, 4n, false, true, 0n]);
  }
  const make = async (parent, by, over) => w.send((await w.createSeatIx(org, parent, by, {}, over)).ix);
  refused(await make(a.id, b.holder), "NotAllowed");
  refused(await make(a.id, a1.holder), "NotAllowed");
  refused(await make(0, a.holder), "NotAllowed");
  refused(await make(a.id, boss, { unsigned: ["authority"] }), "AccountNotSigner");
  ok(await w.send(await w.setTermsIx(org, a.id, boss, { can_manage: false })));
  for (const by of [a.holder, boss, org.owner]) refused(await make(a.id, by), "ParentCannotManage", "NotAllowed");
});

test("set_holder and set_terms: only from strictly above, or the owner", async () => {
  const { w, org, boss, a, b, a1 } = await tree();
  const x = (await w.person()).address;
  for (const by of [a1.holder, b.holder, w.service, w.admin]) {
    refused(await w.send(await w.setHolderIx(org, a1.id, by, x)), "NotAllowed");
    refused(await w.send(await w.setTermsIx(org, a1.id, by, { limit: 1n })), "NotAllowed");
  }
  refused(await w.send(await w.setTermsIx(org, a.id, a.holder, { limit: BIG * 2n })), "NotAllowed");
  // A stranger claims to be the owner by leaving the path out.
  refused(await w.send(await w.setHolderIx(org, a1.id, b.holder, x, { path: [] })), "NotAllowed", "BadPath");
  // The owner of one company on a seat of another.
  const other = await w.createOrg();
  refused(await w.send(await w.setHolderIx(org, a1.id, other.owner, x, { path: [], accounts: { org: other.address } })), "BadPath");
  refused(await w.send(await w.setTermsIx(org, a1.id, other.owner, { limit: 1n }, { path: [], accounts: { org: other.address } })), "BadPath");
  for (const by of [a.holder, boss, org.owner]) ok(await w.send(await w.setTermsIx(org, a1.id, by, { limit: 5n })));
  refused(await w.send(await w.setTermsIx(org, a1.id, boss, { limit: 1n }, { unsigned: ["authority"] })), "AccountNotSigner");
});

test("a manager without can_manage has no admin power", async () => {
  const { w, org, boss, a, a1 } = await tree();
  ok(await w.send(await w.setTermsIx(org, a.id, boss, { can_manage: false })));
  refused(await w.send(await w.setHolderIx(org, a1.id, a.holder, ZERO)), "NotAllowed");
  refused(await w.send(await w.setTermsIx(org, a1.id, a.holder, { limit: 1n })), "NotAllowed");
});

test("seat 0: only the owner may change it", async () => {
  const { w, org, boss } = await tree();
  const zero = await w.seatAddress(org, 0);
  const x = (await w.person()).address;
  for (const path of [[], [zero]]) {
    refused(await w.send(await w.setTermsIx(org, 0, boss, { limit: BIG * 9n }, { path, index: 0 })), "NotAllowed", "BadPath");
    refused(await w.send(await w.setHolderIx(org, 0, boss, x, { path, index: 0 })), "NotAllowed", "BadPath");
  }
  ok(await w.send(await w.setTermsIx(org, 0, org.owner, { limit: 5n })));
  ok(await w.send(await w.setHolderIx(org, 0, org.owner, x)));
});

test("15: two managers on old screens change different fields; neither change is lost", async () => {
  const { w, org, boss, a, a1 } = await tree();
  const before = await w.seat(org, a1.id);
  const one = await w.setTermsIx(org, a1.id, boss, { limit: 77n });
  const two = await w.setTermsIx(org, a1.id, a.holder, { sign_max: 33n });
  ok(await w.send(one));
  ok(await w.send(two));
  assert.deepEqual(await w.seat(org, a1.id), { ...before, limit: 77n, sign_max: 33n });
  ok(await w.send(await w.setTermsIx(org, a1.id, boss, { can_manage: false })));
  ok(await w.send(await w.setTermsIx(org, a1.id, a.holder, { active: false })));
  assert.deepEqual(await w.seat(org, a1.id), { ...before, limit: 77n, sign_max: 33n, can_manage: false, active: false });
  ok(await w.send(await w.setTermsIx(org, a1.id, boss, {})));
  assert.deepEqual(await w.seat(org, a1.id), { ...before, limit: 77n, sign_max: 33n, can_manage: false, active: false });
});

test("16 (program part): with the middle seat empty the member loads, and the old manager can sign nothing", async () => {
  const { w, org, boss, a, a1 } = await tree();
  ok(await w.send(await w.setHolderIx(org, a.id, boss, ZERO)));
  ok(await w.load(org, a1.id, 5n));
  ok(await w.load(org, a1.id, 5n, { by: boss }));
  refused(await w.load(org, a1.id, 5n, { by: a.holder, index: 1 }), "NotAllowed");
  refused(await w.load(org, a.id, 5n, { by: a.holder, index: 0 }), "HolderChanged", "NotAllowed");
  refused(await w.send(await w.setHolderIx(org, a1.id, a.holder, ZERO, { index: 0 })), "NotAllowed");
  refused(await w.send((await w.createSeatIx(org, a.id, a.holder, {}, { index: 0 })).ix), "NotAllowed");
});

test("17: the new holder sees the old spend; an old quote fails; the person number only counts people", async () => {
  const { w, org, boss, a1 } = await tree();
  ok(await w.load(org, a1.id, 40n));
  const quote = await w.loadIx(org, a1.id, 5n, { by: boss });
  ok(await w.send(await w.setHolderIx(org, a1.id, boss, ZERO)));
  assert.deepEqual([(await w.seat(org, a1.id)).holder_seq, (await w.seat(org, a1.id)).spent], [1, 40n]);
  refused(await w.load(org, a1.id, 5n, { by: boss }), "HolderChanged");
  const next = await w.person();
  ok(await w.send(await w.setHolderIx(org, a1.id, boss, next.address)));
  const s = await w.seat(org, a1.id);
  assert.deepEqual([s.holder, s.holder_seq, s.spent, s.seat_id], [next.address, 2, 40n, a1.id]);
  refused(await w.send(quote), "HolderChanged");
  refused(await w.load(org, a1.id, 5n, { by: a1.holder, index: 0 }), "NotAllowed");
  // The same person placed again is a new number, so an old quote still dies.
  const again = await w.loadIx(org, a1.id, 5n);
  ok(await w.send(await w.setHolderIx(org, a1.id, boss, next.address)));
  refused(await w.send(again), "HolderChanged");
  ok(await w.load(org, a1.id, 5n));
});

test("18: a move resets nothing; the old branch keeps what it paid, the new one pays only from now on", async () => {
  const { w, org, boss, a, b, a1 } = await tree();
  ok(await w.send(await w.setTermsIx(org, a1.id, boss, { limit: 100n })));
  ok(await w.load(org, a1.id, 60n));
  ok(await w.send(await w.moveIx(org, a1.id, b.id, boss)));
  const spent = async (id) => (await w.seat(org, id)).spent;
  assert.deepEqual([await spent(a1.id), await spent(a.id), await spent(b.id), await spent(0)], [60n, 60n, 0n, 60n]);
  refused(await w.load(org, a1.id, 41n), "OverLimit");
  ok(await w.load(org, a1.id, 40n));
  assert.deepEqual([await spent(a1.id), await spent(a.id), await spent(b.id), await spent(0)], [100n, 60n, 40n, 100n]);
  assert.equal((await w.seat(org, a1.id)).holder, a1.holder.address);
});

test("18: loops, seat 0, a closed or unfit new parent", async () => {
  const { w, org, boss, a, b, a1 } = await tree();
  const a2 = await w.addSeat(org, a1.id);
  for (const by of [org.owner, boss]) {
    refused(await w.send(await w.moveIx(org, a.id, a.id, by)), "Loop");
    refused(await w.send(await w.moveIx(org, a.id, a1.id, by)), "Loop");
    refused(await w.send(await w.moveIx(org, a.id, a2.id, by)), "Loop");
  }
  refused(await w.send(await w.moveIx(org, 0, a.id, org.owner)), "Loop", "BadPath", "NotAllowed");
  ok(await w.send(await w.setTermsIx(org, b.id, boss, { active: false })));
  for (const by of [org.owner, boss]) refused(await w.send(await w.moveIx(org, a1.id, b.id, by)), "SeatClosed");
  ok(await w.send(await w.setTermsIx(org, b.id, boss, { active: true, can_manage: false })));
  for (const by of [org.owner, boss]) refused(await w.send(await w.moveIx(org, a1.id, b.id, by)), "ParentCannotManage");
  assert.equal((await w.seat(org, a1.id)).parent, a.id);
  // The owner is held to the path rules too.
  const [top, bSeat] = [await w.seatAddress(org, 0), await w.seatAddress(org, b.id)];
  refused(await w.send(await w.moveIx(org, a1.id, b.id, org.owner, { to: [bSeat] })), "BadPath");
  refused(await w.send(await w.moveIx(org, a1.id, b.id, org.owner, { to: [top, bSeat] })), "BadPath");
});

test("18: one seat must be on both paths, and two seats of one wallet do not add up to one", async () => {
  const { w, org, boss, a, b, a1 } = await tree();
  const move = async (by, over) => w.send(await w.moveIx(org, a1.id, b.id, by, over));
  refused(await move(a.holder), "NotAllowed"); // above the seat, not above the new parent
  refused(await move(b.holder), "NotAllowed"); // at the new parent, not above the seat
  refused(await move(a1.holder), "NotAllowed"); // the seat's own holder
  // Ann now also sits in b: one wallet at or above both, but through two seats.
  ok(await w.send(await w.setHolderIx(org, b.id, boss, a.holder.address)));
  for (const index of [0, 1]) refused(await move(a.holder, { index }), "NotAllowed");
  // The same wallet in seat 0 is one seat on both paths.
  ok(await w.send(await w.setHolderIx(org, 0, org.owner, a.holder.address)));
  refused(await move(a.holder, { index: 0 }), "NotAllowed");
  ok(await move(a.holder, { index: 1 }));
});

test("18: a manager may move inside their own branch, up to directly below themselves", async () => {
  const { w, org, a, a1 } = await tree();
  const a2 = await w.addSeat(org, a1.id);
  ok(await w.send(await w.moveIx(org, a2.id, a.id, a.holder)));
  assert.equal((await w.seat(org, a2.id)).parent, a.id);
  refused(await w.send(await w.moveIx(org, a2.id, 0, a.holder)), "NotAllowed");
});

test("19: a closed branch blocks every level below; a manager above empties seats inside and reopens it", async () => {
  const { w, org, boss, a, b, a1 } = await tree();
  const a2 = await w.addSeat(org, a1.id);
  ok(await w.load(org, a2.id, 30n));
  const before = await w.seat(org, a.id);
  ok(await w.send(await w.setTermsIx(org, a.id, boss, { active: false })));
  for (const s of [a, a1, a2]) {
    refused(await w.load(org, s.id, 5n), "SeatClosed");
    refused(await w.load(org, s.id, 5n, { by: boss }), "SeatClosed");
  }
  ok(await w.load(org, b.id, 5n));
  // Nobody inside can act: not the closed seat's holder, not a manager below it.
  refused(await w.send(await w.setTermsIx(org, a.id, a.holder, { active: true })), "NotAllowed");
  refused(await w.send(await w.setTermsIx(org, a1.id, a.holder, { limit: 1n })), "SeatClosed");
  refused(await w.send(await w.setHolderIx(org, a2.id, a1.holder, ZERO)), "SeatClosed");
  refused(await w.send((await w.createSeatIx(org, a1.id, boss)).ix), "SeatClosed");
  refused(await w.send((await w.createSeatIx(org, a1.id, org.owner)).ix), "SeatClosed");
  ok(await w.send(await w.setHolderIx(org, a1.id, boss, ZERO)));
  ok(await w.send(await w.setTermsIx(org, a.id, boss, { active: true })));
  assert.deepEqual(await w.seat(org, a.id), before);
  ok(await w.load(org, a2.id, 5n));
});

test("19: a manager can close a branch below and still move a seat out of it", async () => {
  const { w, org, boss, a, b, a1 } = await tree();
  ok(await w.send(await w.setTermsIx(org, a.id, boss, { active: false })));
  ok(await w.send(await w.moveIx(org, a1.id, b.id, boss)));
  ok(await w.load(org, a1.id, 5n));
});
