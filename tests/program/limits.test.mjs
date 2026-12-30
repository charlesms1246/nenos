import { test } from "node:test";
import assert from "node:assert/strict";
import { ATA, MINT, PROGRAM, TOKEN, U64_MAX, ZERO, ataOf, ok, refused, world } from "./world.mjs";

const BROKEN_PATH = ["BadPath", "TooDeep", "AccountOwnedByWrongProgram", "AccountDiscriminatorMismatch", "AccountNotInitialized"];
const BIG = 10n ** 9n;

// Seat 0 -> manager -> member, with limits that never matter unless a test says so.
async function team(terms = {}) {
  const w = await world();
  const boss = await w.person();
  const org = await w.createOrg({ limit: BIG, sign_max: BIG, holder: boss.address, ...terms.top });
  const mid = await w.addSeat(org, 0, { limit: BIG, ...terms.mid });
  const member = await w.addSeat(org, mid.id, { limit: BIG, can_manage: false, ...terms.member });
  return { w, org, boss, mid, member };
}
const spent = async (w, org, ...ids) => Promise.all(ids.map(async (i) => (await w.seat(org, i)).spent));

test("1: exactly at the limit passes; one unit over fails and changes nothing", async () => {
  const { w, org, mid, member } = await team({ member: { limit: 100n, sign_max: BIG } });
  const before = w.tokens(org.vault);
  const over = await w.load(org, member.id, 101n);
  refused(over, "OverLimit");
  assert.deepEqual(await spent(w, org, member.id, mid.id, 0), [0n, 0n, 0n]);
  assert.equal(w.tokens(org.vault), before);
  assert.equal(await w.readLoad(over.pay), null);
  const r = ok(await w.load(org, member.id, 100n));
  assert.deepEqual(await spent(w, org, member.id, mid.id, 0), [100n, 100n, 100n]);
  assert.equal(w.tokens(org.vault), before - 100n);
  assert.equal(w.tokens(await ataOf(r.pay)), 100n);
  refused(await w.load(org, member.id, 1n), "OverLimit");
});

for (const level of ["member", "mid", "top"]) {
  test(`2: ${level} alone can block`, async () => {
    const { w, org, member } = await team({ [level]: { limit: 60n, sign_max: BIG } });
    ok(await w.load(org, member.id, 40n));
    refused(await w.load(org, member.id, 21n), "OverLimit");
    ok(await w.load(org, member.id, 20n));
  });
}

test("2: an empty seat still counts and enforces", async () => {
  const { w, org, mid, member } = await team({ mid: { limit: 60n, sign_max: BIG } });
  ok(await w.send(await w.setHolderIx(org, mid.id, org.owner, ZERO)));
  ok(await w.load(org, member.id, 60n));
  refused(await w.load(org, member.id, 1n), "OverLimit");
});

// Every way to hand over a wrong chain of seats. `target` is false when the list starts above the target.
async function wrongPaths(w, org, chain, target) {
  const other = await w.createOrg({ limit: BIG });
  const foreign = await w.seatAddress(other, 0);
  const sibling = await w.addSeat(org, 0);
  const fake = (await w.person()).address;
  w.put(fake, TOKEN, w.data(chain[1]));
  const twin = (await w.person()).address;
  const twinData = Buffer.from(w.data(chain.at(-1)));
  twinData.fill(9, 0, 8);
  w.put(twin, PROGRAM, twinData);
  const top = chain.at(-1), first = chain[0];
  const cases = {
    "cut short": chain.slice(0, -1), "nothing at all": [], "seat 0 twice": [...chain, top],
    "first seat repeated": [first, ...chain], "last seat from another company": [...chain.slice(0, -1), foreign],
    "seat 0 copied into another program's account": [...chain.slice(0, -1), fake],
    "an account of ours that is not a seat": [...chain.slice(0, -1), twin],
    "the company account as a seat": [...chain.slice(0, -1), org.address],
    "seats in the wrong order": [...chain].reverse(),
    "a sibling in place of the parent": [first, await w.seatAddress(org, sibling.id), ...(target ? [top] : [])],
    "a seat skipped": target ? [first, top] : [top],
    "extra account after seat 0": [...chain, w.config],
  };
  return Object.entries(cases);
}

test("3: load refuses a skipped, repeated, reordered, foreign or fake seat", async () => {
  const { w, org, member } = await team();
  const chain = await w.pathOf(org, member.id);
  for (const [name, path] of await wrongPaths(w, org, chain, true)) {
    const r = await w.load(org, member.id, 5n, { path, index: 0 });
    assert.ok(!r.ok, `load accepted: ${name}`);
    // The target is wrong in some of these, so the holder check may speak first.
    refused(r, ...BROKEN_PATH, "NotAllowed");
    assert.deepEqual(await spent(w, org, member.id, 0), [0n, 0n]);
  }
  ok(await w.load(org, member.id, 5n));
});

test("3: every admin action refuses the same wrong paths", async () => {
  const { w, org, boss, mid, member } = await team();
  const above = (await w.pathOf(org, member.id)).slice(1);
  const top = above.at(-1);
  const someone = await w.person();
  for (const [name, path] of await wrongPaths(w, org, above, false)) {
    const index = Math.max(0, path.indexOf(top));
    const attempts = {
      set_holder: await w.setHolderIx(org, member.id, boss, someone.address, { path, index }),
      set_terms: await w.setTermsIx(org, member.id, boss, { limit: 1n }, { path, index }),
      create_seat: (await w.createSeatIx(org, mid.id, boss, {}, { path, index })).ix,
      move_from: await w.moveIx(org, member.id, 0, boss, { from: path }),
    };
    // Alone, seat 0's own path is a valid parent path for create_seat: that is a seat under seat 0.
    if (name === "a seat skipped") delete attempts.create_seat;
    for (const [action, ix] of Object.entries(attempts)) {
      const r = await w.send(ix);
      assert.ok(!r.ok, `${action} accepted: ${name}`);
      refused(r, ...BROKEN_PATH, "NotAllowed");
    }
  }
  assert.equal((await w.seat(org, member.id)).holder, member.holder.address);
});

test("3: a seat on the path passed as read-only cannot dodge its counter", async () => {
  const { w, org, member } = await team();
  for (const i of [0, 1, 2]) {
    const ix = await w.loadIx(org, member.id, 5n);
    ix.accounts.at(-3 + i).role = 0;
    const r = await w.send(ix);
    assert.ok(!r.ok, `seat ${i} read-only`);
  }
  assert.deepEqual(await spent(w, org, member.id, 0), [0n, 0n]);
});

test("4: a path of 8 loads; a ninth level cannot be made, or loaded if a move creates it", async (t) => {
  const w = await world();
  const org = await w.createOrg({ limit: BIG });
  let last = { id: 0 };
  const chain = [0];
  for (let level = 2; level <= 8; level++) chain.push((last = await w.addSeat(org, last.id)).id);
  // The real shape: the card service pays the fee, so there are two signatures.
  const ix = await w.loadIx(org, last.id, 5n, { accounts: { payer: w.service.address } });
  const r = { ...ok(await w.send(ix, { payer: w.service })), pay: ix.pay };
  t.diagnostic(`8 levels, one human: ${r.bytes} bytes, ${r.units} compute units`);
  assert.ok(r.bytes <= 1232);
  assert.deepEqual((await w.readLoad(r.pay)).path, [...chain].reverse());
  refused(await w.send((await w.createSeatIx(org, last.id, org.owner)).ix), "TooDeep");

  // A pair hangs under seat 0. Its top moves to level 8, so its bottom is at level 9.
  const pair = await w.addSeat(org, 0);
  const below = await w.addSeat(org, pair.id);
  refused(await w.send(await w.moveIx(org, pair.id, last.id, org.owner)), "TooDeep");
  ok(await w.send(await w.moveIx(org, pair.id, chain[6], org.owner)));
  ok(await w.load(org, pair.id, 5n));
  const ninth = await w.loadIx(org, below.id, 5n);
  refused(await w.send(ninth), "TooDeep");
  ok(await w.send(await w.moveIx(org, pair.id, 0, org.owner)));
  ok(await w.load(org, below.id, 5n));
});

const MONTHS = [
  ["2027-01-31T23:59:59Z", "2027-02-01T00:00:00Z"],
  ["2027-12-31T23:59:59Z", "2028-01-01T00:00:00Z"],
  ["2028-02-29T23:59:59Z", "2028-03-01T00:00:00Z"],
  ["2027-02-28T23:59:59Z", "2027-03-01T00:00:00Z"],
  ["2100-02-28T23:59:59Z", "2100-03-01T00:00:00Z"],
];
for (const [end, start] of MONTHS) {
  test(`5: a full limit at ${end} and another at ${start}`, async () => {
    const { w, org, member } = await team({ member: { limit: 100n, sign_max: BIG } });
    w.setTime(`${end.slice(0, 8)}01T00:00:00Z`);
    ok(await w.load(org, member.id, 60n));
    w.setTime(end);
    ok(await w.load(org, member.id, 40n));
    refused(await w.load(org, member.id, 1n), "OverLimit");
    const { month } = await w.seat(org, member.id);
    w.setTime(start);
    ok(await w.load(org, member.id, 100n));
    refused(await w.load(org, member.id, 1n), "OverLimit");
    const [y, m] = start.split("-").map(Number);
    assert.equal((await w.seat(org, member.id)).month, month + 1);
    assert.equal(month + 1, y * 12 + m);
  });
}

test("5: 29 February exists in 2028: the month has not turned", async () => {
  const { w, org, member } = await team({ member: { limit: 100n, sign_max: BIG } });
  w.setTime("2028-02-28T23:59:59Z");
  ok(await w.load(org, member.id, 100n));
  w.setTime("2028-02-29T00:00:00Z");
  refused(await w.load(org, member.id, 1n), "OverLimit");
});

test("7: a fake subordinate cannot sign above the manager's own sign_max", async () => {
  const { w, org, mid } = await team({ mid: { sign_max: 100n } });
  const second = await w.person();
  const { id, ix } = await w.createSeatIx(org, mid.id, mid.holder, { limit: BIG, sign_max: BIG });
  ok(await w.send(ix));
  ok(await w.send(await w.setHolderIx(org, id, mid.holder, second.address)));
  refused(await w.load(org, id, 101n), "OverSignMax");
  refused(await w.load(org, id, 101n, { by: mid.holder }), "OverSignMax");
  refused(await w.load(org, mid.id, 101n), "OverSignMax");
  ok(await w.load(org, id, 100n));
});

test("7: the signer's own sign_max holds; a manager above may sign for more than the member could", async () => {
  const { w, org, boss, member } = await team({ mid: { sign_max: 100n }, member: { sign_max: 10n } });
  refused(await w.load(org, member.id, 11n), "OverSignMax");
  ok(await w.load(org, member.id, 101n, { by: boss }));
  // Claiming a higher place in the path than one has.
  refused(await w.load(org, member.id, 11n, { by: member.holder, index: 2 }), "NotAllowed");
  refused(await w.load(org, member.id, 5n, { by: member.holder, index: 3 }), "NotAllowed", "BadPath");
  refused(await w.load(org, member.id, 5n, { by: member.holder, index: 255 }), "NotAllowed", "BadPath");
});

test("7: a holder above without can_manage cannot sign for the seat below", async () => {
  const { w, org, mid, member } = await team();
  ok(await w.send(await w.setTermsIx(org, mid.id, org.owner, { can_manage: false })));
  refused(await w.load(org, member.id, 5n, { by: mid.holder }), "NotAllowed");
  ok(await w.load(org, member.id, 5n));
  ok(await w.load(org, mid.id, 5n));
});

test("8: zero, overflow and more than the vault holds", async () => {
  const { w, org, member } = await team({ top: { limit: U64_MAX, sign_max: U64_MAX }, mid: { limit: U64_MAX }, member: { limit: U64_MAX } });
  refused(await w.load(org, member.id, 0n), "ZeroAmount");
  ok(await w.load(org, member.id, 5n));
  refused(await w.load(org, member.id, U64_MAX), "Overflow");
  refused(await w.load(org, member.id, U64_MAX - 5n), /insufficient funds|0x1\b|Custom/i);
  assert.deepEqual(await spent(w, org, member.id, 0), [5n, 5n]);
});

test("8: wrong mint, wrong token account, and the vault as destination", async () => {
  const { w, org, member } = await team();
  const fakeMint = (await w.person()).address;
  w.putMint(fakeMint);
  const pay = (await w.person()).address;
  const attempt = (accounts, more) => w.load(org, member.id, 5n, { pay, accounts, ...more });
  refused(await attempt({ mint: fakeMint }), "ConstraintAddress", /MissingAccount/);
  refused(await attempt({ mint: fakeMint, vault: await w.fund(org.address, 100n, fakeMint), destination: await ataOf(pay, fakeMint) }), "ConstraintAddress");
  const loose = w.putToken((await w.person()).address, pay, 0n);
  refused(await attempt({ destination: loose }), "AccountNotAssociatedTokenAccount", "ConstraintAssociated", "ConstraintSeeds");
  const thief = await w.fund((await w.person()).address, 0n);
  refused(await attempt({ destination: thief }), "AccountNotAssociatedTokenAccount", "ConstraintAssociated", "ConstraintTokenOwner");
  const other = await w.createOrg();
  refused(await attempt({ vault: other.vault }), "ConstraintAssociated", "ConstraintTokenOwner", "AccountNotAssociatedTokenAccount");
  refused(await attempt({ vault: w.putToken((await w.person()).address, org.address, 50n) }), "ConstraintAssociated", "AccountNotAssociatedTokenAccount");
  refused(await w.load(org, member.id, 5n, { pay: org.address }), "PaysVault", "ConstraintDuplicateMutableAccount");
  refused(await attempt({ destination: org.vault }), "AccountNotAssociatedTokenAccount", "ConstraintAssociated", "ConstraintTokenOwner", "PaysVault", "ConstraintDuplicateMutableAccount");
  refused(await attempt({ load: await w.loadAddress((await w.person()).address) }), "ConstraintSeeds");
  refused(await attempt({ instructions: w.config }), "ConstraintAddress");
  ok(await attempt({}));
});

test("9: two loads in one transaction fail, in any arrangement", async () => {
  const { w, org, member } = await team();
  const one = () => w.loadIx(org, member.id, 5n);
  const harmless = { programAddress: "ComputeBudget111111111111111111111111111111", accounts: [], data: Buffer.from([2, 0, 0, 10, 0]) };
  refused(await w.send([await one(), await one()]), "LoadNotAlone");
  refused(await w.send([await one(), harmless, await one()]), "LoadNotAlone");
  ok(await w.send([harmless, await one()]));
  ok(await w.send(await one()));
});

test("9: load called from another program fails, alone or beside a top-level load", async () => {
  const { w, org, member } = await team();
  const caller = (await w.person()).address;
  const { readFileSync } = await import("node:fs");
  const so = process.env.CPI_SO ?? new URL("../cpi-caller/target/deploy/cpi_caller.so", import.meta.url).pathname;
  w.svm.addProgram(caller, new Uint8Array(readFileSync(so)));
  const wrap = (ix) => ({ programAddress: caller, data: ix.data, accounts: [{ address: PROGRAM, role: 0 }, ...ix.accounts] });
  const load = () => w.loadIx(org, member.id, 5n);
  // The caller works: an ordinary instruction goes through it.
  ok(await w.send(wrap(await w.setTermsIx(org, member.id, org.owner, { limit: BIG }))));
  refused(await w.send(wrap(await load())), "LoadNotAlone");
  refused(await w.send([await load(), wrap(await load())]), "LoadNotAlone");
  refused(await w.send([wrap(await load()), await load()]), "LoadNotAlone");
  assert.deepEqual(await spent(w, org, member.id), [0n]);
});

test("10: two loads that fit alone but not together: exactly one passes, whichever is first", async () => {
  const { w, org, mid, member } = await team({ mid: { limit: 100n, sign_max: BIG } });
  const second = await w.addSeat(org, mid.id, { limit: BIG });
  const a = await w.loadIx(org, member.id, 60n), b = await w.loadIx(org, second.id, 60n);
  ok(await w.send(a));
  refused(await w.send(b), "OverLimit");
  w.setTime("2027-04-10T12:00:00Z");
  const c = await w.loadIx(org, member.id, 60n), d = await w.loadIx(org, second.id, 60n);
  ok(await w.send(d));
  refused(await w.send(c), "OverLimit");
});

test("11: a prepared load after a limit cut, a replacement, a move and a branch closing", async () => {
  const { w, org, mid, member } = await team();
  const other = await w.addSeat(org, 0);
  const prepared = () => w.loadIx(org, member.id, 50n);
  let ix = await prepared();
  ok(await w.send(await w.setTermsIx(org, mid.id, org.owner, { limit: 49n })));
  refused(await w.send(ix), "OverLimit");
  ok(await w.send(await w.setTermsIx(org, mid.id, org.owner, { limit: BIG })));

  ix = await prepared();
  ok(await w.send(await w.setHolderIx(org, member.id, org.owner, (await w.person()).address)));
  refused(await w.send(ix), "HolderChanged", "NotAllowed");

  ix = await prepared();
  ok(await w.send(await w.moveIx(org, member.id, other.id, org.owner)));
  refused(await w.send(ix), "BadPath");
  ok(await w.send(await w.moveIx(org, member.id, mid.id, org.owner)));

  ix = await prepared();
  ok(await w.send(await w.setTermsIx(org, mid.id, org.owner, { active: false })));
  refused(await w.send(ix), "SeatClosed");
});

test("25: tokens and SOL sent ahead to the payment address and the record do not block a load", async () => {
  const { w, org, member } = await team();
  const pay = (await w.person(0n)).address;
  await w.fund(pay, 7n);
  w.svm.airdrop(await w.loadAddress(pay), 1_000_000n);
  ok(await w.load(org, member.id, 5n, { pay }));
  assert.equal(w.tokens(await ataOf(pay)), 12n);
  assert.equal((await w.readLoad(pay)).amount_left, 5n);
  refused(await w.load(org, member.id, 5n, { pay }), /already in use|0x0\b|Custom/i);
});
