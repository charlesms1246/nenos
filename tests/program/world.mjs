/*
A company on an in-process chain, for the program tests.

  NENOS_SO    program built with the test-mint feature   (default target/deploy/nenos.so)
  NENOS_IDL   its interface file                         (default target/idl/nenos.json)
  CPI_SO      tests/cpi-caller, built                    (default tests/cpi-caller/target/deploy/cpi_caller.so)

Every helper builds the honest call from what is on chain. A test passes `over` to replace
any account, path, index or argument with a hostile one.
*/
import assert from "node:assert/strict";
import { createHash, createPrivateKey, createPublicKey } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  appendTransactionMessageInstructions, compileTransaction, createTransactionMessage, generateKeyPairSigner, getAddressDecoder,
  getAddressEncoder, getProgramDerivedAddress, getTransactionEncoder, lamports, partiallySignTransaction, pipe, setTransactionMessageFeePayer,
} from "@solana/kit";
import { FailedTransactionMetadata, LiteSVM } from "litesvm";

const root = new URL("../../", import.meta.url);
const file = (env, path) => process.env[env] ?? new URL(path, root).pathname;
export const idl = JSON.parse(readFileSync(file("NENOS_IDL", "target/idl/nenos.json"), "utf8"));
const programBytes = readFileSync(file("NENOS_SO", "target/deploy/nenos.so"));

export const PROGRAM = idl.address;
export const ZERO = "11111111111111111111111111111111";
export const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const ATA = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const LOADER = "BPFLoaderUpgradeab1e11111111111111111111111";
export const U64_MAX = 2n ** 64n - 1n;

const encodeAddress = (a) => Buffer.from(getAddressEncoder().encode(a));
const decodeAddress = (b) => getAddressDecoder().decode(b);
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
export const pda = async (seeds, programAddress = PROGRAM) => (await getProgramDerivedAddress({ programAddress, seeds }))[0];
export const ataOf = (owner, mint = MINT) => pda([encodeAddress(owner), encodeAddress(TOKEN), encodeAddress(mint)], ATA);

// The test mint's key pair comes from a fixed seed, so every build and test agrees on it.
const seed = createHash("sha256").update("nenos test mint").digest();
const pkcs8 = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]);
export const MINT = decodeAddress(createPublicKey(createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" })).export({ format: "der", type: "spki" }).subarray(-32));

// ---- encoding, driven by the interface file
function encodeArg(type, v) {
  if (type === "u8") return Buffer.from([v]);
  if (type === "u16") return u16(v);
  if (type === "u32") return u32(v);
  if (type === "u64") return u64(v);
  if (type === "i64") { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(v)); return b; }
  if (type === "bool") return Buffer.from([v ? 1 : 0]);
  if (type === "pubkey") return encodeAddress(v);
  if (type.option) return v === undefined || v === null ? Buffer.from([0]) : Buffer.concat([Buffer.from([1]), encodeArg(type.option, v)]);
  throw new Error(`type ${JSON.stringify(type)}`);
}
export function instruction(name, accounts, args = {}, remaining = [], { unsigned = [], writableRest = false } = {}) {
  const def = idl.instructions.find((i) => i.name === name);
  assert.ok(def, `no instruction ${name}`);
  const metas = def.accounts.map((a) => {
    const address = accounts[a.name] ?? a.address;
    assert.ok(address, `${name} needs account ${a.name}`);
    return { address, role: (a.signer && !unsigned.includes(a.name) ? 2 : 0) + (a.writable ? 1 : 0) };
  });
  const data = Buffer.concat([Buffer.from(def.discriminator), ...def.args.map((a) => {
    assert.ok(a.name in args || a.type.option, `${name} needs argument ${a.name}`);
    return encodeArg(a.type, args[a.name]);
  })]);
  return { programAddress: PROGRAM, accounts: [...metas, ...remaining.map((address) => ({ address, role: writableRest ? 1 : 0 }))], data };
}

// ---- decoding, from the design's field lists
function reader(data) {
  let at = 8;
  const take = (n) => data.subarray(at, (at += n));
  return {
    key: () => decodeAddress(take(32)), u8: () => take(1)[0], u16: () => Buffer.from(take(2)).readUInt16LE(),
    u32: () => Buffer.from(take(4)).readUInt32LE(), u64: () => Buffer.from(take(8)).readBigUInt64LE(), end: () => assert.equal(at, data.length),
  };
}

export async function world({ config = true, programAuthority } = {}) {
  const svm = new LiteSVM();
  const people = new Map();
  const w = { svm, people };

  w.person = async (sol = 100n) => {
    const p = await generateKeyPairSigner();
    people.set(p.address, p);
    if (sol) svm.airdrop(p.address, lamports(sol * 1_000_000_000n));
    return p;
  };
  w.put = (address, programAddress, data, lamportsHeld) => svm.setAccount({
    address, programAddress, data: new Uint8Array(data), executable: false, space: BigInt(data.length),
    lamports: lamports(lamportsHeld ?? svm.minimumBalanceForRentExemption(BigInt(data.length))),
  });
  w.data = (address) => { const a = svm.getAccount(address); return a.exists && a.data.length ? Buffer.from(a.data) : null; };

  w.setTime = (when) => {
    const c = svm.getClock();
    c.unixTimestamp = typeof when === "string" ? BigInt(Date.parse(when) / 1000) : BigInt(when);
    svm.setClock(c);
  };
  w.time = () => Number(svm.getClock().unixTimestamp);

  // ---- sending
  w.message = (instructions, payer) => pipe(
    createTransactionMessage({ version: "legacy" }),
    (m) => setTransactionMessageFeePayer(payer.address, m),
    (m) => svm.setTransactionMessageLifetimeUsingLatestBlockhash(m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  w.send = async (instructions, { payer = w.payer } = {}) => {
    const list = [instructions].flat();
    const tx = compileTransaction(w.message(list, payer));
    const signed = await partiallySignTransaction(Object.keys(tx.signatures).map((a) => {
      assert.ok(people.has(a), `no key for signer ${a}`);
      return people.get(a).keyPair;
    }), tx);
    const result = svm.sendTransaction(signed);
    svm.expireBlockhash();
    const failed = result instanceof FailedTransactionMetadata;
    const meta = failed ? result.meta() : result;
    const logs = meta.logs();
    const named = logs.map((l) => /Error Code: (\w+)/.exec(l)?.[1]).find(Boolean);
    return { ok: !failed, error: failed ? named ?? [result.err().toString(), ...logs.slice(-3)].join(" | ") : null, logs, units: meta.computeUnitsConsumed(), bytes: getTransactionEncoder().encode(signed).length };
  };

  // ---- tokens
  w.putToken = (address, owner, amount, mint = MINT) => {
    const data = Buffer.alloc(165);
    encodeAddress(mint).copy(data, 0);
    encodeAddress(owner).copy(data, 32);
    data.writeBigUInt64LE(BigInt(amount), 64);
    data[108] = 1;
    w.put(address, TOKEN, data);
    return address;
  };
  w.putMint = (address) => {
    const data = Buffer.alloc(82);
    data.writeBigUInt64LE(10n ** 15n, 36);
    data[44] = 6;
    data[45] = 1;
    w.put(address, TOKEN, data);
  };
  w.fund = async (owner, amount, mint) => w.putToken(await ataOf(owner, mint), owner, amount, mint);
  w.tokens = (address) => w.data(address)?.readBigUInt64LE(64) ?? 0n;

  // ---- reading
  w.seatAddress = (org, id) => pda(["seat", encodeAddress(org.address), u32(id)]);
  w.decodeSeat = (data) => {
    const r = reader(data);
    const s = {
      org: r.key(), seat_id: r.u32(), parent: r.u32(), holder: r.key(), holder_seq: r.u16(), limit: r.u64(), spent: r.u64(),
      month: r.u16(), sign_max: r.u64(), can_manage: r.u8() === 1, active: r.u8() === 1, bump: r.u8(), until: r.u64(),
    };
    r.end();
    return s;
  };
  w.seat = async (org, id) => { const d = w.data(await w.seatAddress(org, id)); return d && w.decodeSeat(d); };
  w.loadAddress = (pay) => pda(["load", encodeAddress(pay)]);
  w.readLoad = async (pay) => {
    const d = w.data(await w.loadAddress(pay));
    if (!d) return null;
    const r = reader(d);
    const l = { org: r.key(), pay_address: r.key(), seat_id: r.u32(), holder_seq: r.u16(), amount_left: r.u64(), month: r.u16(), path: Array.from({ length: 8 }, r.u32), path_len: r.u8(), created_at: r.u64(), bump: r.u8() };
    r.end();
    return l;
  };
  w.idsUp = async (org, id) => {
    const ids = [id];
    while (ids.at(-1) !== 0) ids.push((await w.seat(org, ids.at(-1))).parent);
    return ids;
  };
  w.pathOf = async (org, id) => Promise.all((await w.idsUp(org, id)).map((i) => w.seatAddress(org, i)));
  const holderAt = (path, by) => Math.max(0, path.findIndex((a) => { const d = w.data(a); return d?.length === 119 && w.decodeSeat(d).holder === by.address; }));

  // ---- instructions. `by` signs. `over` replaces accounts, args, path or signer_index.
  const built = (name, accounts, args, path, over, options) => instruction(
    name, { ...accounts, ...over.accounts }, { ...args, ...over.args }, path, { ...options, unsigned: over.unsigned });

  w.initConfig = (by, over = {}) => built("init_config", { upgrade_authority: by.address, payer: w.payer.address, config: w.config, program: PROGRAM, program_data: w.programData }, { admin: w.admin.address, signer: w.service.address }, [], over);
  w.adminIx = (name, by, args = {}) => instruction(name, { admin: by.address, pending_admin: by.address, config: w.config }, args);

  w.createOrgIx = async (owner, { id = BigInt(Math.floor(Math.random() * 2 ** 48)), limit = 1_000_000_000n, sign_max = limit, holder = ZERO } = {}, over = {}) => {
    const address = await pda(["org", u64(id)]);
    const org = { id, address, owner, vault: await ataOf(address) };
    const ix = built("create_org", {
      owner: owner.address, payer: w.payer.address, config: w.config, org: address, mint: MINT, vault: org.vault, seat: await w.seatAddress(org, 0),
      token_program: TOKEN, associated_token_program: ATA, system_program: ZERO,
    }, { org_id: id, limit, sign_max, holder }, [], over);
    return { org, ix };
  };
  w.createOrg = async (terms = {}, funds = 10n ** 12n) => {
    const owner = await w.person();
    const { org, ix } = await w.createOrgIx(owner, terms);
    ok(await w.send(ix));
    w.putToken(org.vault, org.address, funds);
    return org;
  };
  w.createSeatIx = async (org, parent, by, { limit = 1_000_000_000n, sign_max = limit, can_manage = true } = {}, over = {}) => {
    const path = over.path ?? await w.pathOf(org, parent);
    const id = w.data(org.address).readUInt32LE(8 + 8 + 32 + 32);
    const ix = built("create_seat", { authority: by.address, payer: w.payer.address, org: org.address, seat: await w.seatAddress(org, id), system_program: ZERO },
      { limit, sign_max, can_manage, signer_index: over.index ?? holderAt(path, by) }, path, over);
    return { id, ix };
  };
  const editIx = async (name, org, id, by, args, over) => {
    const path = over.path ?? (by.address === org.owner.address ? [] : (await w.pathOf(org, id)).slice(1));
    return built(name, { authority: by.address, org: org.address, seat: await w.seatAddress(org, id) }, { ...args, signer_index: over.index ?? holderAt(path, by) }, path, over);
  };
  w.setHolderIx = (org, id, by, holder, over = {}) => editIx("set_holder", org, id, by, { holder, until: 0 }, over);
  w.setTermsIx = (org, id, by, terms, over = {}) => editIx("set_terms", org, id, by, terms, over);
  w.moveIx = async (org, id, parent, by, over = {}) => {
    const to = over.to ?? await w.pathOf(org, parent);
    const from = over.from ?? (by.address === org.owner.address ? [] : (await w.pathOf(org, id)).slice(1));
    return built("move_seat", { authority: by.address, org: org.address, seat: await w.seatAddress(org, id) },
      { new_path_len: to.length, signer_index: over.index ?? holderAt(to, by) }, [...to, ...from], over);
  };
  // Makes a seat as the owner and seats a new person in it.
  w.addSeat = async (org, parent, terms = {}) => {
    const { id, ix } = await w.createSeatIx(org, parent, org.owner, terms);
    ok(await w.send(ix));
    if (terms.holder === null) return { id, holder: null };
    const holder = terms.holder ?? await w.person();
    ok(await w.send(await w.setHolderIx(org, id, org.owner, holder.address)));
    return { id, holder };
  };

  w.loadIx = async (org, id, amount, over = {}) => {
    const seat = await w.seat(org, id);
    const human = over.by ?? people.get(seat.holder) ?? w.service;
    const pay = over.pay ?? (await generateKeyPairSigner()).address;
    const path = over.path ?? await w.pathOf(org, id);
    const ix = built("load", {
      card_service: w.service.address, human: human.address, payer: w.payer.address, config: w.config, org: org.address, mint: MINT, vault: org.vault,
      pay_address: pay, destination: await ataOf(pay), load: await w.loadAddress(pay), instructions: "Sysvar1nstructions1111111111111111111111111",
      token_program: TOKEN, associated_token_program: ATA, system_program: ZERO,
    }, { amount, holder_seq: over.seq ?? seat.holder_seq, signer_index: over.index ?? holderAt(path, human) }, path, over, { writableRest: true });
    ix.pay = pay;
    return ix;
  };
  w.load = async (org, id, amount, over) => { const ix = await w.loadIx(org, id, amount, over); return { ...(await w.send(ix)), pay: ix.pay }; };
  w.returnIx = async (org, pay, amount, by, over = {}) => {
    const l = await w.readLoad(pay);
    const path = over.path ?? await Promise.all(l.path.slice(0, l.path_len).map((i) => w.seatAddress(org, i)));
    return built("return_load", { source_authority: by.address, source: await ataOf(by.address), mint: MINT, vault: org.vault, load: await w.loadAddress(pay), token_program: TOKEN }, { amount }, path, over, { writableRest: true });
  };
  w.closeLoadIx = async (pay, by = w.service, over = {}) => built("close_load", { card_service: by.address, config: w.config, load: await w.loadAddress(pay) }, {}, [], over);
  w.withdrawIx = (org, by, amount, destination, over = {}) => built("withdraw", { owner: by.address, org: org.address, mint: MINT, vault: org.vault, destination, token_program: TOKEN }, { amount }, [], over);
  w.ownerIx = (name, org, by, args = {}) => instruction(name, { owner: by.address, pending_owner: by.address, org: org.address }, args);

  // ---- set-up
  svm.addProgram(PROGRAM, new Uint8Array(programBytes));
  w.payer = await w.person(10_000n);
  w.admin = await w.person();
  w.service = await w.person();
  w.upgradeAuthority = await w.person();
  w.config = await pda(["config"]);
  w.programData = await pda([encodeAddress(PROGRAM)], LOADER);
  // Loader state: tag 3, slot, then an optional upgrade authority; the code starts at byte 45.
  w.setUpgradeAuthority = (authority) => {
    const head = Buffer.alloc(45);
    head.writeUInt32LE(3, 0);
    if (authority) { head[12] = 1; encodeAddress(authority).copy(head, 13); }
    w.put(w.programData, LOADER, Buffer.concat([head, programBytes]));
  };
  w.setUpgradeAuthority(programAuthority === undefined ? w.upgradeAuthority.address : programAuthority);
  w.putMint(MINT);
  w.setTime("2027-03-10T12:00:00Z");
  if (config) ok(await w.send(w.initConfig(w.upgradeAuthority)));
  return w;
}

export function ok(result) {
  assert.ok(result.ok, `expected success, got: ${result.error}`);
  return result;
}
// The reason matters: a call refused for the wrong reason proves nothing about the check under test.
export function refused(result, ...codes) {
  assert.ok(!result.ok, `expected ${codes}, but it went through`);
  assert.ok(codes.some((c) => result.error === c || (c instanceof RegExp && c.test(result.error))), `expected ${codes}, got: ${result.error}`);
}
