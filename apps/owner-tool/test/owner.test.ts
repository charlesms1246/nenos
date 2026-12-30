// Runs the tool against a local validator with nothing else of ours running.
// Needs target/deploy/nenos.so built with the test-mint feature.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
  AccountRole, address, appendTransactionMessageInstructions, compileTransaction, createKeyPairSignerFromBytes,
  createKeyPairSignerFromPrivateKeyBytes, createSolanaRpc, createTransactionMessage, generateKeyPairSigner, getAddressEncoder,
  getBase58Encoder, getBase64EncodedWireTransaction, getProgramDerivedAddress, getSignatureFromTransaction, getTransactionDecoder,
  partiallySignTransaction, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash,
  type Address, type Instruction, type KeyPairSigner, type Transaction,
} from "@solana/kit";
import { createSeat, fetchOrg, fetchSeat, findOrgPda, findSeatPda, findUsdcAccount, getCreateOrgInstructionAsync, NENOS_PROGRAM_ADDRESS } from "@nenos/client";
import { getInitConfigInstructionAsync } from "@nenos/client/owner";

const TOKEN = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const LOADER = address("BPFLoaderUpgradeab1e11111111111111111111111");
const ZERO = address("11111111111111111111111111111111");
const PORT = 18899;
const url = `http://127.0.0.1:${PORT}`;
const rpc = createSolanaRpc(url);
const dir = mkdtempSync(join(tmpdir(), "nenos-owner-"));
const usd = (n: number) => BigInt(n) * 1_000_000n;

let validator: ReturnType<typeof spawn>;
let owner: KeyPairSigner, nextOwner: KeyPairSigner, stranger: KeyPairSigner;
let mint: Address, org: Address, vault: Address;

async function keyFile(name: string) {
  const pair = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
  const seed = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).slice(-32);
  const bytes = new Uint8Array([...seed, ...new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))]);
  writeFileSync(join(dir, name), JSON.stringify([...bytes]), { mode: 0o600 });
  return createKeyPairSignerFromBytes(bytes);
}

async function submit(tx: Transaction) {
  const wire = getBase64EncodedWireTransaction(tx);
  await rpc.sendTransaction(wire, { encoding: "base64", preflightCommitment: "confirmed" }).send();
  for (let i = 0; i < 120; i++) {
    const { value: [status] } = await rpc.getSignatureStatuses([getSignatureFromTransaction(tx)]).send();
    if (status && status.confirmationStatus !== "processed") return assert.equal(status.err, null);
    await sleep(250);
  }
  assert.fail("not confirmed");
}
async function send(instruction: Instruction) {
  const { value } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  const message = appendTransactionMessageInstructions([instruction], setTransactionMessageLifetimeUsingBlockhash(value,
    setTransactionMessageFeePayer(owner.address, createTransactionMessage({ version: "legacy" }))));
  await submit(await partiallySignTransaction([owner.keyPair], compileTransaction(message)));
}
const mintTo = (to: Address, amount: bigint) => {
  const data = new Uint8Array(9);
  data[0] = 7;
  new DataView(data.buffer).setBigUint64(1, amount, true);
  return send({ programAddress: TOKEN, data, accounts: [
    { address: mint, role: AccountRole.WRITABLE }, { address: to, role: AccountRole.WRITABLE }, { address: owner.address, role: AccountRole.READONLY_SIGNER },
  ] });
};
const tokens = async (account: Address) => BigInt((await rpc.getTokenAccountBalance(account, { commitment: "confirmed" }).send()).value.amount);

async function tool(args: string[], { key = "owner.json", answer = "yes\n" } = {}) {
  const common = ["--rpc", url, "--org", org, "--mint", mint];
  const child = spawn(process.execPath, [new URL("../src/main.ts", import.meta.url).pathname, ...args, ...common, ...(key ? ["--keypair", join(dir, key)] : [])]);
  let out = "", err = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (err += d));
  child.stdin.end(answer);
  const code = await new Promise((resolve) => child.on("close", resolve));
  return { code, out, err };
}
async function succeeds(...args: Parameters<typeof tool>) {
  const result = await tool(...args);
  assert.equal(result.code, 0, result.out + result.err);
  return result.out;
}

before(async () => {
  [owner, nextOwner, stranger] = [await keyFile("owner.json"), await keyFile("next.json"), await keyFile("stranger.json")];
  mint = (await createKeyPairSignerFromPrivateKeyBytes(createHash("sha256").update("nenos test mint").digest())).address;
  const mintData = Buffer.alloc(82);
  mintData[0] = 1;
  mintData.set(getAddressEncoder().encode(owner.address), 4);
  mintData[44] = 6;
  mintData[45] = 1;
  writeFileSync(join(dir, "mint.json"), JSON.stringify({
    pubkey: mint, account: { lamports: 10_000_000, data: [mintData.toString("base64"), "base64"], owner: TOKEN, executable: false, rentEpoch: 0, space: 82 },
  }));

  const so = new URL("../../../target/deploy/nenos.so", import.meta.url).pathname;
  validator = spawn("solana-test-validator", [
    "--ledger", join(dir, "ledger"), "--bind-address", "127.0.0.1", "--rpc-port", `${PORT}`, "--faucet-port", "18910",
    "--gossip-port", "18920", "--dynamic-port-range", "18930-18970", "--mint", owner.address, "--quiet",
    "--account", mint, join(dir, "mint.json"), "--upgradeable-program", NENOS_PROGRAM_ADDRESS, so, owner.address,
  ], { stdio: ["ignore", "ignore", "inherit"] });
  for (let i = 0; ; i++) {
    if (validator.exitCode !== null) assert.fail(`validator stopped with ${validator.exitCode}`);
    // Programs loaded at the start can be called from slot 1.
    if (await rpc.getSlot({ commitment: "confirmed" }).send().then((slot) => slot > 1n, () => false)) break;
    if (i > 240) assert.fail("validator did not start");
    await sleep(250);
  }

  const [programData] = await getProgramDerivedAddress({ programAddress: LOADER, seeds: [getAddressEncoder().encode(NENOS_PROGRAM_ADDRESS)] });
  // The card service signer is a key nobody holds: no server of ours takes part below.
  const nobody = (await generateKeyPairSigner()).address;
  await send(await getInitConfigInstructionAsync({ upgradeAuthority: owner, payer: owner, programData, admin: nobody, signer: nobody }));
  const orgId = 42n;
  [org] = await findOrgPda({ orgId });
  await send(await getCreateOrgInstructionAsync({ owner, payer: owner, mint, orgId, limit: usd(1000), signMax: usd(500), holder: ZERO }));
  await send(await createSeat({ authority: owner, payer: owner, org, seatId: 1, parentPath: [0], limit: usd(300), signMax: usd(100), canManage: false }));
  vault = await findUsdcAccount(org, mint);
  await mintTo(vault, 1_234_560_000n);
}, { timeout: 120_000 });

after(async () => {
  if (validator && validator.exitCode === null) {
    const closed = new Promise((resolve) => validator.on("close", resolve));
    validator.kill();
    await closed;
  }
  rmSync(dir, { recursive: true, force: true });
});

test("a wrong key, a wrong destination and a plain no change nothing", async () => {
  const wrong = await tool(["withdraw", "--amount", "all"], { key: "stranger.json" });
  assert.equal(wrong.code, 1);
  assert.match(wrong.err, /must sign/);
  for (const answer of ["no\n", ""]) {
    const no = await tool(["withdraw", "--amount", "all"], { answer });
    assert.equal(no.code, 1);
    assert.match(no.out, /Withdraw 1,234\.56 USDC/);
    assert.match(no.err, /Nothing was sent/);
  }
  assert.match((await tool(["withdraw", "--amount", "1", "--to", mint])).err, /not for USDC/);
  assert.match((await tool(["withdraw", "--amount", "1", "--to", org])).err, /belongs to a program/);
  assert.match((await tool(["withdraw", "--amount", "1", "--to", vault])).err, /vault itself/);
  assert.match((await tool(["withdraw", "--amount", "1.2345678"])).err, /must be an amount/);
  assert.equal(await tokens(vault), 1_234_560_000n);
});

test("seat commands change only what they name", async () => {
  await succeeds(["seat0", "--limit", "750.50", "--holder", nextOwner.address]);
  let seat = (await fetchSeat(rpc, await findSeatPda(org, 0), { commitment: "confirmed" })).data;
  assert.deepEqual([seat.limit, seat.signMax, seat.holder, seat.holderSeq, seat.active], [750_500_000n, usd(500), nextOwner.address, 1, true]);

  await succeeds(["set-holder", "--seat", "1", "--holder", stranger.address]);
  await succeeds(["set-terms", "--seat", "1", "--sign-max", "20", "--can-manage", "yes", "--close"]);
  seat = (await fetchSeat(rpc, await findSeatPda(org, 1), { commitment: "confirmed" })).data;
  assert.deepEqual([seat.limit, seat.signMax, seat.holder, seat.canManage, seat.active], [usd(300), usd(20), stranger.address, true, false]);
  await succeeds(["set-holder", "--seat", "1", "--holder", "none"]);

  const out = await succeeds(["status"], { key: "" });
  assert.match(out, /In the vault   1,234\.56 USDC/);
  assert.match(out, /Seat 0\.1/);
  assert.match(out, /Seat 1\.1  empty  \(manages, CLOSED\)/);
  assert.match(out, /  none/);
});

test("an unsigned transaction can be signed elsewhere and lands", async () => {
  const out = await succeeds(["withdraw", "--amount", "34.56", "--unsigned"], { key: "" });
  const tx = getTransactionDecoder().decode(getBase58Encoder().encode(out.trim()));
  assert.deepEqual(Object.entries(tx.signatures), [[owner.address, null]]);
  await submit(await partiallySignTransaction([owner.keyPair], tx));
  assert.equal(await tokens(vault), usd(1200));
});

test("a new owner takes over, then empties the vault", async () => {
  await succeeds(["propose-owner", "--new", nextOwner.address]);
  assert.match((await tool(["accept-owner"], { key: "stranger.json" })).err, /must sign/);
  // The new owner pays their own fee.
  await rpc.requestAirdrop(nextOwner.address, 1_000_000_000n as Parameters<typeof rpc.requestAirdrop>[1], { commitment: "confirmed" }).send();
  for (let i = 0; i < 120 && !(await rpc.getBalance(nextOwner.address, { commitment: "confirmed" }).send()).value; i++) await sleep(250);
  await succeeds(["accept-owner"], { key: "next.json" });
  assert.equal((await fetchOrg(rpc, org, { commitment: "confirmed" })).data.owner, nextOwner.address);
  assert.match((await tool(["withdraw", "--amount", "all"])).err, /must sign/);

  await succeeds(["withdraw", "--amount", "all"], { key: "next.json" });
  assert.equal(await tokens(vault), 0n);
  assert.equal(await tokens(await findUsdcAccount(nextOwner.address, mint)), usd(1200));
});
