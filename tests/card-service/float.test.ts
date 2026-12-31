// Moving our own money away from a stolen key, at awkward moments, on a real local node. Ports are moved by 3000.
// Each test states what must hold; a failing one is an open finding.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { after, before, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { client, kit } from "./modules.ts";
import { startLocal } from "../../apps/card-service/dev/local.ts";

let local: Awaited<ReturnType<typeof startLocal>>, rpc: any;
before(async () => {
  local = await startLocal({ quiet: true, shift: 3000, fast: true });
  await local.stopCards();
  rpc = kit.createSolanaRpc(local.rpc);
}, { timeout: 180_000 });
after(() => local?.stop());

type Key = Awaited<ReturnType<typeof local.keyFile>>;
const FEE = 5000n;
const usdc = async (of: any) => {
  const at = await client.findUsdcAccount(of, local.mint);
  const { value } = await rpc.getAccountInfo(at, { encoding: "base64", commitment: "confirmed" }).send();
  return value ? new DataView(Uint8Array.from(Buffer.from(value.data[0], "base64")).buffer).getBigUint64(64, true) : null;
};
const sol = async (of: any) => (await rpc.getBalance(of, { commitment: "confirmed" }).send()).value as bigint;
const u64 = (n: bigint) => new Uint8Array(new BigUint64Array([n]).buffer);

/** Signed by the old key, as the thief would. The fee is taken from it too. */
async function take(old: Key, to: any, { dollars = 0n, lamports = 0n }) {
  const from = old.signer;
  const instructions: any[] = [];
  if (dollars) instructions.push({ programAddress: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", data: new Uint8Array([3, ...u64(dollars)]), accounts: [{ address: await client.findUsdcAccount(from.address, local.mint), role: 1 }, { address: await client.findUsdcAccount(to, local.mint), role: 1 }, { address: from.address, role: 2 }] });
  if (lamports) instructions.push({ programAddress: "11111111111111111111111111111111", data: new Uint8Array([2, 0, 0, 0, ...u64(lamports)]), accounts: [{ address: from.address, role: 3 }, { address: to, role: 1 }] });
  const { value } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  const tx = await kit.partiallySignTransaction([from.keyPair], kit.compileTransaction(kit.appendTransactionMessageInstructions(instructions, kit.setTransactionMessageLifetimeUsingBlockhash(value, kit.setTransactionMessageFeePayer(from.address, kit.createTransactionMessage({ version: "legacy" })))) as any));
  await rpc.sendTransaction(kit.getBase64EncodedWireTransaction(tx as any), { encoding: "base64", preflightCommitment: "confirmed" }).send();
  for (let i = 0; ; i++) {
    const { value: [status] } = await rpc.getSignatureStatuses([kit.getSignatureFromTransaction(tx as any)]).send();
    assert.equal(status?.err ?? null, null);
    if (status?.confirmationStatus === "finalized") return;
    assert.ok(i < 200, "the thief's transfer never landed");
    await sleep(100);
  }
}
/** An old key with this much, and a new one. `ready`: the new one has a token account already. */
async function pair(name: string, { dollars = "", lamports = 0n, ready = true }) {
  const [old, next] = [await local.keyFile(`${name}-old.json`), await local.keyFile(`${name}-new.json`)];
  await local.fund(old.signer.address, { sol: "1", ...(dollars && { usdc: dollars }) });
  if (ready) await local.fund(next.signer.address, { usdc: "1", sol: "1" });
  // Down to exactly this much SOL. Solana allows none at all, or at least 890,880.
  const sink = (await kit.generateKeyPairSigner()).address;
  await take(old, sink, { lamports: (await sol(old.signer.address)) - FEE - lamports });
  assert.equal(await sol(old.signer.address), lamports);
  return { old, next, at: { old: old.signer.address, next: next.signer.address } };
}
async function moveFloat(old: Key, to: string, answer = "yes\n", between = async () => {}, more: string[] = []) {
  const tool = spawn(process.execPath, [new URL("../../apps/card-service/src/incident.ts", import.meta.url).pathname, "move-float", "--from", old.file, "--new", to, ...more], { env: local.settings });
  let out = "";
  for (const s of [tool.stdout, tool.stderr]) s.on("data", (d) => (out += d));
  const ended = new Promise((done) => tool.on("close", done));
  for (let i = 0; !out.includes("Type yes"); i++) { assert.ok(i < 200 && tool.exitCode === null, out); await sleep(50); }
  await between();
  tool.stdin.end(answer);
  return { code: await ended, out };
}

describe("move-float", { concurrency: true }, () => {
  test("a new address without a token account gets everything; a second run finds nothing and does no harm", async () => {
    const { old, at } = await pair("bare", { dollars: "70", lamports: 500_000_000n, ready: false });
    const first = await moveFloat(old, at.next);
    assert.equal(first.code, 0, first.out);
    assert.deepEqual([await usdc(at.old), await sol(at.old), await usdc(at.next)], [0n, 0n, 70_000_000n], first.out);
    const got = await sol(at.next);
    assert.ok(got > 497_000_000n, `${got}`);
    const again = await moveFloat(old, at.next);
    assert.equal(again.code, 0, again.out);
    assert.deepEqual([await usdc(at.next), await sol(at.next)], [70_000_000n, got]);
  });
  test("no USDC: the SOL still moves", async () => {
    const { old, at } = await pair("no-usdc", { lamports: 500_000_000n });
    const r = await moveFloat(old, at.next);
    assert.equal(r.code, 0, r.out);
    assert.equal(await sol(at.old), 0n);
  });
  test("almost no SOL: the USDC still moves", async () => {
    const { old, at } = await pair("one-fee", { dollars: "70", lamports: 900_000n });
    const r = await moveFloat(old, at.next);
    assert.deepEqual([r.code, await usdc(at.old), await usdc(at.next)], [0, 0n, 71_000_000n], r.out);
  });
  for (const [name, lamports, ready] of [["no SOL at all", 0n, true], ["too little SOL for the new token account", 1_000_000n, false]] as const) {
    test(`${name}: nothing is lost, and the person is told that SOL is missing`, async () => {
      const { old, at } = await pair(`poor-${ready}`, { dollars: "70", lamports, ready });
      const r = await moveFloat(old, at.next);
      assert.equal(await usdc(at.old), 70_000_000n);
      assert.notEqual(r.code, 0);
      assert.match(r.out.split("Type yes to send: ")[1]!, /SOL/, "the message after the answer does not name SOL");
    });
  }
  test("SOL that cannot pay a fee, and another key pays the fees: everything moves", async () => {
    const { old, next, at } = await pair("paid", { dollars: "70", lamports: 890_880n });
    const r = await moveFloat(old, at.next, "yes\n", undefined, ["--payer", next.file]);
    assert.deepEqual([r.code, await usdc(at.old), await sol(at.old), await usdc(at.next)], [0, 0n, 0n, 71_000_000n], r.out);
  });
  test("the old key named as the payer is the same as naming none", async () => {
    const { old, at } = await pair("same", { dollars: "70", lamports: 500_000_000n });
    const r = await moveFloat(old, at.next, "yes\n", undefined, ["--payer", old.file]);
    assert.deepEqual([r.code, await usdc(at.old), await sol(at.old)], [0, 0n, 0n], r.out);
  });
  test("answering no, or nothing, moves nothing", async () => {
    const { old, at } = await pair("no", { dollars: "70", lamports: 500_000_000n });
    for (const answer of ["no\n", "\n", "y\n"]) assert.equal((await moveFloat(old, at.next, answer)).code, 1);
    assert.deepEqual([await usdc(at.old), await sol(at.old)], [70_000_000n, 500_000_000n]);
    const closed = await moveFloat(old, at.next, "");
    assert.deepEqual([await usdc(at.old), await sol(at.old)], [70_000_000n, 500_000_000n]);
    assert.notEqual(closed.code, 0, "it ended as if all was well, without an answer");
  });
  test("a thief takes part of the USDC before the answer: the rest is moved in the same run", async () => {
    const { old, at } = await pair("part", { dollars: "70", lamports: 500_000_000n });
    const thief = (await pair("part-thief", { lamports: 10_000_000n })).at.next;
    const r = await moveFloat(old, at.next, "yes\n", () => take(old, thief, { dollars: 1_000_000n }));
    assert.deepEqual([await usdc(at.old), await sol(at.old), r.code], [0n, 0n, 0], r.out);
  });
  test("a thief takes all of the USDC before the answer: the SOL is still moved", async () => {
    const { old, at } = await pair("all", { dollars: "70", lamports: 500_000_000n });
    const thief = (await pair("all-thief", { lamports: 10_000_000n })).at.next;
    const r = await moveFloat(old, at.next, "yes\n", () => take(old, thief, { dollars: 70_000_000n }));
    assert.deepEqual([await sol(at.old), r.code], [0n, 0], r.out);
  });
  test("a thief takes most of the SOL before the answer: the USDC is still moved", async () => {
    const { old, at } = await pair("sol", { dollars: "70", lamports: 500_000_000n });
    const thief = (await pair("sol-thief", { lamports: 10_000_000n })).at.next;
    const r = await moveFloat(old, at.next, "yes\n", () => take(old, thief, { lamports: 498_000_000n }));
    assert.deepEqual([await usdc(at.old), r.code], [0n, 0], r.out);
  });
});
