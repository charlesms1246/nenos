import { test } from "node:test";
import assert from "node:assert/strict";
import { PROGRAM, TOKEN, ZERO, ataOf, idl, ok, refused, world } from "./world.mjs";

const BIG = 10n ** 9n;
async function company(w) {
  const org = await w.createOrg({ limit: BIG });
  const seat = await w.addSeat(org, 0);
  return { org, seat };
}
const tokenTransfer = (from, to, authority, amount) => {
  const data = Buffer.alloc(9);
  data[0] = 3;
  data.writeBigUInt64LE(amount, 1);
  return { programAddress: TOKEN, data, accounts: [{ address: from, role: 1 }, { address: to, role: 1 }, { address: authority, role: 2 }] };
};

test("27: the card service signer alone moves nothing", async () => {
  const w = await world();
  const { org, seat } = await company(w);
  const mine = await w.fund(w.service.address, 0n);
  const vault = w.tokens(org.vault);
  refused(await w.load(org, seat.id, 5n, { by: w.service }), "NotAllowed");
  refused(await w.load(org, seat.id, 5n, { unsigned: ["human"] }), "AccountNotSigner");
  refused(await w.send(w.withdrawIx(org, w.service, 5n, mine)), "NotAllowed");
  refused(await w.send(w.withdrawIx(org, org.owner, 5n, mine, { unsigned: ["owner"] })), "AccountNotSigner");
  refused(await w.send(tokenTransfer(org.vault, mine, w.service.address, 5n)), /owner does not match|0x4\b|Custom/i);
  refused(await w.send(w.ownerIx("propose_owner", org, w.service, { new_owner: w.service.address })), "NotAllowed");
  refused(await w.send(await w.setHolderIx(org, seat.id, w.service, w.service.address)), "NotAllowed");
  refused(await w.send(w.adminIx("set_signer", w.service, { signer: w.service.address })), "NotAllowed");
  assert.equal(w.tokens(org.vault), vault);
});

test("27: no person can load without the card service, and the owner cannot approve", async () => {
  const w = await world();
  const { org, seat } = await company(w);
  refused(await w.load(org, seat.id, 5n, { accounts: { card_service: seat.holder.address } }), "NotAllowed");
  refused(await w.load(org, seat.id, 5n, { unsigned: ["card_service"] }), "AccountNotSigner");
  for (const index of [0, 1]) refused(await w.load(org, seat.id, 5n, { by: org.owner, index }), "NotAllowed");
});

test("27: only load and withdraw can take tokens out", () => {
  const sends = idl.instructions.filter((i) => i.accounts.some((a) => a.name === "vault" && a.writable)).map((i) => i.name).sort();
  assert.deepEqual(sends, ["create_org", "load", "return_load", "withdraw"]);
});

test("31: a replaced signer fails in every company, the new one works at once", async () => {
  const w = await world();
  const companies = [await company(w), await company(w)];
  const old = w.service, fresh = await w.person();
  const { pay } = ok(await w.load(companies[0].org, companies[0].seat.id, 5n));
  refused(await w.send(w.adminIx("set_signer", await w.person(), { signer: fresh.address })), "NotAllowed");
  ok(await w.send(w.adminIx("set_signer", w.admin, { signer: fresh.address })));
  for (const { org, seat } of companies) refused(await w.load(org, seat.id, 5n), "NotAllowed");
  w.setTime(w.time() + 50 * 3600);
  refused(await w.send(await w.closeLoadIx(pay, old)), "NotAllowed");
  w.service = fresh;
  for (const { org, seat } of companies) ok(await w.load(org, seat.id, 5n));
  ok(await w.send(await w.closeLoadIx(pay)));
});

test("31: the owner empties the vault with no server, no service key and no fee payer of ours", async () => {
  const w = await world();
  const { org } = await company(w);
  ok(await w.send(w.adminIx("set_signer", w.admin, { signer: ZERO })));
  const all = w.tokens(org.vault);
  const out = await w.fund((await w.person()).address, 0n);
  const loose = w.putToken((await w.person()).address, org.owner.address, 0n);
  refused(await w.send(w.withdrawIx(org, org.owner, all + 1n, out), { payer: org.owner }), /insufficient|0x1\b|Custom/i);
  ok(await w.send(w.withdrawIx(org, org.owner, 7n, loose), { payer: org.owner }));
  ok(await w.send(w.withdrawIx(org, org.owner, all - 7n, out), { payer: org.owner }));
  assert.deepEqual([w.tokens(org.vault), w.tokens(out), w.tokens(loose)], [0n, all - 7n, 7n]);
});

test("31: withdraw refuses anyone else, and one company's owner on another's vault", async () => {
  const w = await world();
  const { org, seat } = await company(w);
  const other = await w.createOrg();
  const out = await w.fund((await w.person()).address, 0n);
  for (const by of [seat.holder, w.admin, w.upgradeAuthority, w.payer, other.owner]) refused(await w.send(w.withdrawIx(org, by, 5n, out)), "NotAllowed");
  refused(await w.send(w.withdrawIx(other, other.owner, 5n, out, { accounts: { vault: org.vault } })), "ConstraintAssociated", "ConstraintTokenOwner", "AccountNotAssociatedTokenAccount");
});

test("31: two-step owner change; proposing zero cancels; the old owner loses everything", async () => {
  const w = await world();
  const { org } = await company(w);
  const next = await w.person(), other = await w.person(), old = org.owner;
  const out = await w.fund(next.address, 0n);
  const propose = (who, by = org.owner) => w.send(w.ownerIx("propose_owner", org, by, { new_owner: who }));
  const accept = (by) => w.send(w.ownerIx("accept_owner", org, by));
  refused(await accept(next), "NotAllowed");
  ok(await propose(next.address));
  refused(await accept(other), "NotAllowed");
  refused(await w.send(w.withdrawIx(org, next, 5n, out)), "NotAllowed");
  ok(await propose(ZERO));
  refused(await accept(next), "NotAllowed");
  ok(await propose(next.address));
  ok(await accept(next));
  refused(await w.send(w.withdrawIx(org, old, 5n, out)), "NotAllowed");
  refused(await propose(old.address, old), "NotAllowed");
  // Accepting used the proposal up.
  org.owner = next;
  refused(await accept(next), "NotAllowed");
  ok(await propose(other.address));
  ok(await accept(other));
  refused(await accept(next), "NotAllowed");
});

test("31: the same two steps for our own admin", async () => {
  const w = await world();
  const next = await w.person(), old = w.admin;
  const propose = (who, by) => w.send(w.adminIx("propose_admin", by, { new_admin: who }));
  const accept = (by) => w.send(w.adminIx("accept_admin", by));
  refused(await propose(next.address, next), "NotAllowed");
  ok(await propose(next.address, old));
  refused(await accept(old), "NotAllowed");
  ok(await propose(ZERO, old));
  refused(await accept(next), "NotAllowed");
  ok(await propose(next.address, old));
  ok(await accept(next));
  refused(await w.send(w.adminIx("set_signer", old, { signer: old.address })), "NotAllowed");
  ok(await w.send(w.adminIx("set_signer", next, { signer: w.service.address })));
  refused(await accept(next), "NotAllowed");
});

test("32: a stranger cannot call init_config; the upgrade authority can, once", async () => {
  const w = await world({ config: false });
  const stranger = await w.person();
  const owner = await w.person();
  refused(await w.send((await w.createOrgIx(owner)).ix), "AccountNotInitialized");
  const mine = { args: { admin: stranger.address, signer: stranger.address } };
  refused(await w.send(w.initConfig(stranger, mine)), "NotAllowed");
  refused(await w.send(w.initConfig(w.upgradeAuthority, { ...mine, unsigned: ["upgrade_authority"] })), "AccountNotSigner");
  // Program data the stranger does control: a copy elsewhere, and another program's.
  const head = Buffer.from(w.data(w.programData).subarray(0, 200));
  const forged = (await w.person()).address;
  const { getAddressEncoder } = await import("@solana/kit");
  Buffer.from(getAddressEncoder().encode(stranger.address)).copy(head, 13);
  w.put(forged, PROGRAM, head);
  refused(await w.send(w.initConfig(stranger, { ...mine, accounts: { program_data: forged } })), "NotAllowed", "AccountOwnedByWrongProgram");
  w.put(forged, "BPFLoaderUpgradeab1e11111111111111111111111", head);
  refused(await w.send(w.initConfig(stranger, { ...mine, accounts: { program_data: forged } })), "NotAllowed");
  refused(await w.send(w.initConfig(stranger, { ...mine, accounts: { program: TOKEN, program_data: forged } })), "InvalidProgramId", "ConstraintAddress", "NotAllowed");
  ok(await w.send(w.initConfig(w.upgradeAuthority)));
  refused(await w.send(w.initConfig(w.upgradeAuthority, mine)), /already in use|Custom/i);
  ok(await w.send((await w.createOrgIx(owner)).ix));
});

test("32: with no upgrade authority, nobody can call init_config", async () => {
  const w = await world({ config: false, programAuthority: null });
  refused(await w.send(w.initConfig(w.upgradeAuthority)), "NotAllowed");
  refused(await w.send(w.initConfig(w.payer)), "NotAllowed");
});
