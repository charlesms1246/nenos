import { test } from "node:test";
import assert from "node:assert/strict";
import { U64_MAX, ZERO, ataOf, ok, refused, world } from "./world.mjs";

const BIG = 10n ** 9n, HOUR = 3600;
async function loaded(amount = 100n) {
  const w = await world();
  const boss = await w.person();
  const org = await w.createOrg({ limit: BIG, holder: boss.address });
  const mid = await w.addSeat(org, 0), member = await w.addSeat(org, mid.id);
  const { pay } = ok(await w.load(org, member.id, amount));
  const giver = await w.person();
  await w.fund(giver.address, BIG);
  const spent = async () => Promise.all([member.id, mid.id, 0].map(async (i) => (await w.seat(org, i)).spent));
  const giveBack = async (n, over) => w.send(await w.returnIx(org, pay, n, over?.by ?? giver, over));
  return { w, org, boss, mid, member, pay, giver, spent, giveBack };
}

test("23: a return brings the money in and gives exactly that much limit back", async () => {
  const { w, org, pay, spent, giveBack } = await loaded();
  const vault = w.tokens(org.vault);
  ok(await giveBack(30n));
  assert.deepEqual([await spent(), w.tokens(org.vault), (await w.readLoad(pay)).amount_left], [[70n, 70n, 70n], vault + 30n, 70n]);
  refused(await giveBack(71n), "OverReturn");
  ok(await giveBack(70n));
  assert.deepEqual([await spent(), w.tokens(org.vault), (await w.readLoad(pay)).amount_left], [[0n, 0n, 0n], vault + 100n, 0n]);
  refused(await giveBack(1n), "OverReturn");
  refused(await giveBack(0n), "ZeroAmount");
  refused(await giveBack(U64_MAX), "OverReturn");
});

test("23: no money, no credit", async () => {
  const { w, org, spent, giveBack } = await loaded();
  const poor = await w.person();
  await w.fund(poor.address, 5n);
  refused(await giveBack(6n, { by: poor }), /insufficient|0x1\b|Custom/i);
  const rich = await ataOf((await w.person()).address);
  w.putToken(rich, (await w.person()).address, 500n);
  refused(await giveBack(6n, { accounts: { source: rich } }), /owner does not match|0x4\b|Custom/i, "ConstraintTokenOwner");
  // Paying from the vault to itself.
  refused(await giveBack(6n, { accounts: { source: org.vault } }), /owner does not match|0x4\b|Custom/i, "ConstraintTokenOwner", "ConstraintDuplicateMutableAccount");
  refused(await giveBack(6n, { unsigned: ["source_authority"] }), "AccountNotSigner");
  assert.deepEqual(await spent(), [100n, 100n, 100n]);
});

test("23: money of another token, or into another vault, earns nothing", async () => {
  const { w, spent, giver, giveBack } = await loaded();
  const other = await w.createOrg();
  refused(await giveBack(6n, { accounts: { vault: other.vault } }), "ConstraintAssociated", "ConstraintTokenOwner", "AccountNotAssociatedTokenAccount");
  refused(await giveBack(6n, { accounts: { vault: await w.fund(w.payer.address, 0n) } }), "ConstraintAssociated", "ConstraintTokenOwner", "AccountNotAssociatedTokenAccount");
  const mint = (await w.person()).address;
  w.putMint(mint);
  refused(await giveBack(6n, { accounts: { source: await w.fund(giver.address, 50n, mint) } }), "ConstraintTokenMint");
  refused(await giveBack(6n, { accounts: { mint } }), "ConstraintAddress", "ConstraintTokenMint");
  // Everything but the vault agrees on the other token.
  refused(await giveBack(6n, { accounts: { mint, source: await w.fund(giver.address, 50n, mint) } }), "ConstraintAddress");
  assert.deepEqual(await spent(), [100n, 100n, 100n]);
});

test("23: seats repeated, reordered, missing, foreign or added", async () => {
  const { w, org, member, spent, giveBack } = await loaded();
  const [a, b, c] = await w.pathOf(org, member.id);
  const other = await w.seatAddress(await w.createOrg(), 0);
  const extra = await w.seatAddress(org, (await w.addSeat(org, 0)).id);
  for (const path of [[a, a, c], [a, b, b], [b, a, c], [c, b, a], [a, b], [a, c], [], [a, b, c, c], [a, b, other], [a, extra, c], [a, b, c, extra], [a, b, org.address]])
    refused(await giveBack(10n, { path }), "BadPath", "AccountDiscriminatorMismatch");
  assert.deepEqual(await spent(), [100n, 100n, 100n]);
});

test("23: a read-only seat cannot be left out of the credit unnoticed", async () => {
  const { w, org, pay, giver, spent } = await loaded();
  const ix = await w.returnIx(org, pay, 10n, giver);
  ix.accounts.at(-1).role = 0;
  assert.ok(!(await w.send(ix)).ok);
  assert.deepEqual(await spent(), [100n, 100n, 100n]);
});

test("23: after a move the credit goes to the seats that paid", async () => {
  const { w, org, mid, member, giveBack } = await loaded();
  const other = await w.addSeat(org, 0);
  ok(await w.send(await w.moveIx(org, member.id, other.id, org.owner)));
  const now = await w.pathOf(org, member.id);
  refused(await giveBack(100n, { path: now }), "BadPath");
  ok(await giveBack(100n));
  const spent = async (id) => (await w.seat(org, id)).spent;
  assert.deepEqual([await spent(member.id), await spent(mid.id), await spent(other.id), await spent(0)], [0n, 0n, 0n, 0n]);
});

test("23: returned next month, it adds nothing to next month", async () => {
  const { w, org, mid, member, giveBack } = await loaded();
  w.setTime("2027-04-02T00:00:00Z");
  ok(await w.load(org, mid.id, 40n));
  ok(await giveBack(100n));
  const s = await Promise.all([member.id, mid.id, 0].map((i) => w.seat(org, i)));
  // The member's seat was not used in April, so it still holds March, and March is what is restored.
  assert.deepEqual(s.map((x) => x.spent), [0n, 40n, 40n]);
  ok(await w.load(org, member.id, 5n));
  assert.deepEqual((await w.seat(org, 0)).spent, 45n);
});

test("23: a return still works when the branch is closed, the seat is empty and the signer was replaced", async () => {
  const { w, org, mid, member, spent, giveBack } = await loaded();
  ok(await w.send(await w.setTermsIx(org, mid.id, org.owner, { active: false })));
  ok(await w.send(await w.setHolderIx(org, member.id, org.owner, ZERO)));
  ok(await w.send(w.adminIx("set_signer", w.admin, { signer: (await w.person()).address })));
  ok(await giveBack(100n));
  assert.deepEqual(await spent(), [0n, 0n, 0n]);
});

test("23: a load of one company cannot be returned into another", async () => {
  const { w, pay, giver } = await loaded();
  const other = await w.createOrg({ limit: BIG });
  const path = [await w.seatAddress(other, 0)];
  refused(await w.send(await w.returnIx(other, pay, 5n, giver, { path })), "ConstraintAssociated", "ConstraintTokenOwner", "AccountNotAssociatedTokenAccount");
});

test("24: close_load is refused for 48 hours, then pays the rent to the card service and frees nothing else", async () => {
  const { w, org, member, pay, spent } = await loaded();
  const start = w.time();
  refused(await w.send(await w.closeLoadIx(pay)), "TooEarly");
  w.setTime(start + 48 * HOUR - 1);
  refused(await w.send(await w.closeLoadIx(pay)), "TooEarly");
  w.setTime(start + 48 * HOUR);
  for (const by of [w.payer, w.admin, org.owner, member.holder]) refused(await w.send(await w.closeLoadIx(pay, by)), "NotAllowed");
  refused(await w.send(await w.closeLoadIx(pay, w.service, { unsigned: ["card_service"] })), "AccountNotSigner");
  const rent = w.svm.getBalance(await w.loadAddress(pay)), had = w.svm.getBalance(w.service.address);
  ok(await w.send(await w.closeLoadIx(pay)));
  assert.equal(w.svm.getBalance(w.service.address), had + rent);
  assert.equal(await w.readLoad(pay), null);
  assert.deepEqual(await spent(), [100n, 100n, 100n]);
});

test("24: a load at zero stays open, so its address cannot be paid again", async () => {
  const { w, org, member, pay, giveBack } = await loaded();
  ok(await giveBack(100n));
  assert.equal((await w.readLoad(pay)).amount_left, 0n);
  refused(await w.load(org, member.id, 5n, { pay }), /already in use|0x0\b|Custom/i);
  refused(await w.send(await w.closeLoadIx(pay)), "TooEarly");
});

test("24: close_load takes only load records", async () => {
  const { w, org, pay } = await loaded();
  w.setTime(w.time() + 100 * 24 * HOUR);
  for (const load of [org.address, await w.seatAddress(org, 0), w.config, org.vault])
    refused(await w.send(await w.closeLoadIx(pay, w.service, { accounts: { load } })), "AccountDiscriminatorMismatch", "AccountOwnedByWrongProgram", "ConstraintDuplicateMutableAccount");
});

test("30: a thief's address is paid if a person signs, and stops at the limit", async () => {
  const w = await world();
  const org = await w.createOrg({ limit: 100n, sign_max: 60n });
  const seat = await w.addSeat(org, 0);
  const thief = await w.person();
  ok(await w.load(org, seat.id, 60n, { pay: thief.address }));
  assert.equal(w.tokens(await ataOf(thief.address)), 60n);
  const second = await w.person();
  refused(await w.load(org, seat.id, 60n, { pay: second.address }), "OverLimit");
  ok(await w.load(org, seat.id, 40n, { pay: second.address }));
  refused(await w.load(org, seat.id, 1n), "OverLimit");
});
