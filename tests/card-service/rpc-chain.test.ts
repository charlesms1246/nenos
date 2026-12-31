/*
rpcChain against a real local validator. It starts one of its own on port 18899 (VALIDATOR_PORT), with a throwaway
ledger and keys made in memory. Needs solana-test-validator and the test-mint build.

The question: can `outcome` ever call a load dead that later appears? If it can, a second
transaction for the same request could be signed while the first is still able to land.
A blockhash lives about 45 seconds here, so the tests run side by side.
*/
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { kit, client, owner as ownerClient } from "./modules.ts";
import { buildLoad, coSign, rpcChain, type Chain } from "../../apps/card-service/src/chain.ts";

const PORT = Number(process.env.VALIDATOR_PORT ?? 18899); // and the 60 ports after it
const URL_ = `http://127.0.0.1:${PORT}`;
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const LOADER = "BPFLoaderUpgradeab1e11111111111111111111111";
const so = new URL("../../target/deploy/nenos.so", import.meta.url).pathname;
const pause = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const rpc = kit.createSolanaRpc(URL_);

let validator: ChildProcess, dir: string, chain: Chain;
let run: (instructions: any[]) => Promise<void>;
let service: any, holder: any, authority: any, mint: any, org: any;

function accountFile(name: string, address: string, data: Uint8Array) {
  const path = join(dir, name);
  writeFileSync(path, JSON.stringify({ pubkey: address, account: { lamports: 10_000_000, data: [Buffer.from(data).toString("base64"), "base64"], owner: TOKEN, executable: false, rentEpoch: 0 } }));
  return ["--account", address, path];
}
const height = async () => Number((await rpc.getEpochInfo({ commitment: "finalized" }).send()).blockHeight);

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "nenos-validator-"));
  [service, holder, authority] = await Promise.all([1, 2, 3].map(() => kit.generateKeyPairSigner()));
  mint = (await kit.createKeyPairSignerFromPrivateKeyBytes(createHash("sha256").update("nenos test mint").digest())).address;
  [org] = await client.findOrgPda({ orgId: 1n });
  const mintData = new Uint8Array(82);
  mintData[44] = 6;
  mintData[45] = 1;
  const vault = new Uint8Array(165);
  vault.set(kit.getAddressEncoder().encode(mint), 0);
  vault.set(kit.getAddressEncoder().encode(org), 32);
  new DataView(vault.buffer).setBigUint64(64, 1_000_000_000n, true);
  vault[108] = 1;
  validator = spawn("solana-test-validator", [
    "--ledger", join(dir, "ledger"), "--quiet", "--reset", "--mint", service.address, "--bind-address", "127.0.0.1",
    "--rpc-port", `${PORT}`, "--faucet-port", `${PORT + 2}`, "--gossip-port", `${PORT + 3}`, "--dynamic-port-range", `${PORT + 10}-${PORT + 60}`,
    "--upgradeable-program", client.NENOS_PROGRAM_ADDRESS, so, authority.address,
    ...accountFile("mint.json", mint, mintData), ...accountFile("vault.json", await client.findUsdcAccount(org, mint), vault),
  ], { stdio: "ignore" });
  const exited = new Promise<never>((_, fail) => validator.once("exit", (code) => fail(new Error(`validator stopped: ${code}`))));
  exited.catch(() => {});
  const ready = async () => { while (!(await height().then((h) => h > 0, () => false))) await pause(200); };
  await Promise.race([ready(), exited, pause(40_000).then(() => { throw new Error("validator did not start"); })]);

  chain = rpcChain(rpc, mint);
  run = async (instructions) => {
    const message = kit.appendTransactionMessageInstructions(instructions, kit.setTransactionMessageLifetimeUsingBlockhash(
      await chain.lifetime(), kit.setTransactionMessageFeePayerSigner(service, kit.createTransactionMessage({ version: "legacy" }))));
    const tx = await kit.signTransactionMessageWithSigners(message as any);
    await rpc.sendTransaction(kit.getBase64EncodedWireTransaction(tx as any), { encoding: "base64", preflightCommitment: "processed" }).send();
    const signature = kit.getSignatureFromTransaction(tx as any);
    for (let i = 0; i < 200; i++) {
      const [s] = (await rpc.getSignatureStatuses([signature]).send()).value;
      if (s?.err) throw new Error(JSON.stringify(s.err, (_k, v) => (typeof v === "bigint" ? String(v) : v)));
      if (s?.confirmationStatus === "finalized") return;
      await pause(50);
    }
    throw new Error("set-up transaction did not finalize");
  };
  const [programData] = await kit.getProgramDerivedAddress({ programAddress: LOADER as any, seeds: [kit.getAddressEncoder().encode(client.NENOS_PROGRAM_ADDRESS)] });
  await run([await ownerClient.getInitConfigInstructionAsync({ upgradeAuthority: authority, payer: service, programData, admin: authority.address, signer: service.address } as any)]);
  await run([await client.getCreateOrgInstructionAsync({ owner: authority, payer: service, mint, orgId: 1n, limit: 1_000_000_000n, signMax: 1_000_000_000n, holder: holder.address } as any)]);
}, { timeout: 60_000 });

after(async () => {
  if (validator && validator.exitCode === null) {
    const gone = new Promise((ok) => validator.once("exit", ok));
    validator.kill();
    await gone;
  }
  if (dir) rmSync(dir, { recursive: true, force: true });
});

/** A finished load for a fresh payment address, signed by both, not sent. */
async function signedLoad() {
  const lifetime = await chain.lifetime();
  const payAddress = (await kit.generateKeyPairSigner()).address;
  const built = await buildLoad({ service: service.address, human: holder.address, org, mint, payAddress, path: [0], amount: 1n, holderSeq: 1, signerIndex: 0, lifetime });
  const byHuman = await kit.partiallySignTransaction([holder.keyPair], kit.getTransactionDecoder().decode(built));
  const { tx } = await coSign(built, new Uint8Array(kit.getTransactionEncoder().encode(byHuman)), holder.address, service);
  return { tx, payAddress, last: lifetime.lastValidBlockHeight };
}

describe("rpcChain", { concurrency: true }, () => {
test("a load is landed only once finalized, and its record reads back", { timeout: 100_000 }, async () => {
  const l = await signedLoad();
  assert.equal(await chain.outcome(l.payAddress, l.last), "unknown");
  await chain.send(l.tx);
  let seen = "unknown";
  for (let i = 0; i < 200 && seen === "unknown"; i++) { await pause(50); seen = await chain.outcome(l.payAddress, l.last); }
  assert.equal(seen, "landed");
  assert.equal((await chain.record(l.payAddress))!.amountLeft, 1n);
  assert.equal(await chain.usdc(l.payAddress), 1n);
  // The list holds load records only: the config, company and seat accounts are not in it.
  const open = await chain.records();
  assert.deepEqual(open.filter((r) => r.payAddress === l.payAddress).map((r) => [r.org, r.seatId, r.amountLeft]), [[org, 0, 1n]]);
  assert.ok(open.every((r) => r.org === org && r.pathLen === 1));
  assert.equal((await chain.org(org))!.owner, authority.address);
  assert.equal(await chain.org(l.payAddress), null);
  assert.equal((await chain.seatPath(org, 0))[0]!.holder, holder.address);
  // More than one request can hold, with a seat that does not exist in the middle.
  const many = Array.from({ length: 150 }, (_, i) => ({ org: org as any, seat: i === 120 ? 7 : 0 }));
  assert.deepEqual((await chain.someSeats(many)).map((s) => s?.holder ?? null), many.map((m) => (m.seat ? null : holder.address)));
});

test("unsent: unknown until its last block has passed, then dead, and sending it then fails", { timeout: 100_000 }, async () => {
  const l = await signedLoad();
  for (;;) {
    const before = await height();
    const seen = await chain.outcome(l.payAddress, l.last);
    if (seen === "dead") break;
    assert.equal(seen, "unknown");
    assert.ok(before <= Number(l.last), `still unknown at ${before}, last ${l.last}`);
    await pause(100);
  }
  assert.ok((await height()) > Number(l.last));
  await assert.rejects(chain.send(l.tx));
});

test("sent around its last block: once called dead, it never appears", { timeout: 100_000 }, async (t) => {
  const count = { landed: 0, dead: 0 };
  const processed = async () => Number((await rpc.getEpochInfo({ commitment: "processed" }).send()).blockHeight);
  await Promise.all(Array.from({ length: 24 }, async (_, i) => {
    const l = await signedLoad();
    const target = Number(l.last) - 12 + i; // from 12 blocks before the end to 11 after
    while ((await processed()) < target) await pause(40);
    // Straight to the leader, skipping the node's own check, which would hide the late ones.
    await rpc.sendTransaction(Buffer.from(l.tx).toString("base64") as any, { encoding: "base64", skipPreflight: true, maxRetries: 0n }).send();
    let seen = "unknown";
    while (seen === "unknown") { await pause(50); seen = await chain.outcome(l.payAddress, l.last); }
    count[seen as "landed" | "dead"]++;
    if (seen === "dead") {
      const end = (await height()) + 30;
      while ((await height()) < end) await pause(100);
      assert.equal(await chain.record(l.payAddress), null, `transaction ${i} was called dead and then landed`);
    }
  }));
  t.diagnostic(`landed ${count.landed}, dead ${count.dead}`);
  assert.ok(count.landed && count.dead, "the trial did not reach both sides of the boundary");
});

test("a node that is behind: an error, never dead", { timeout: 100_000 }, async () => {
  const l = await signedLoad();
  await chain.send(l.tx);
  // Two nodes behind one address: the height comes from one that is ahead, everything else from ours.
  const ahead = http.createServer(async (req, res) => {
    let raw = "";
    for await (const part of req) raw += part;
    const answer = await (await fetch(URL_, { method: "POST", headers: { "content-type": "application/json" }, body: raw })).json() as any;
    if (JSON.parse(raw).method === "getEpochInfo") {
      answer.result.blockHeight += 5000;
      answer.result.absoluteSlot += 5000;
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(answer));
  });
  await new Promise<void>((ok) => ahead.listen(0, "127.0.0.1", ok));
  try {
    const mixed = rpcChain(kit.createSolanaRpc(`http://127.0.0.1:${(ahead.address() as any).port}`), mint);
    await assert.rejects(mixed.outcome(l.payAddress, l.last), /slot/i);
  } finally {
    ahead.closeAllConnections();
    ahead.close();
  }
});

test("a seat that was moved below the last level can still be read with all above it", { timeout: 100_000 }, async () => {
  const [deep] = await client.findOrgPda({ orgId: 2n });
  const terms = { limit: 1n, signMax: 1n };
  await run([await client.getCreateOrgInstructionAsync({ owner: authority, payer: service, mint, orgId: 2n, ...terms, holder: holder.address } as any)]);
  const make = (seatId: number, parentPath: number[]) => client.createSeat({ authority, payer: service, org: deep, seatId, parentPath, canManage: true, ...terms });
  const path = [0];
  for (let id = 1; id <= 6; id++) { await run([await make(id, [...path])]); path.unshift(id); }
  await run([await make(7, [0]), await make(8, [7, 0])]);
  await run([await client.moveSeat({ authority, org: deep, seatId: 7, newParentPath: path, above: [] })]);
  assert.deepEqual((await chain.seatPath(deep, 8)).map((s) => s.seatId), [8, 7, 6, 5, 4, 3, 2, 1, 0]);
  assert.equal((await chain.seat(deep, 8)).parent, 7);
  assert.ok((await chain.age()) < 60_000);
});
});
