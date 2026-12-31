// Can a multisig own a company? A 2-of-3 Squads multisig accepts one and empties its vault, with exactly what our owner tool prints.
// The real Squads program is read from devnet at each start. Needs target/deploy/nenos.so built with the test-mint feature.
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import * as web3 from "@solana/web3.js";
import * as squads from "@sqds/multisig";
import bs58 from "bs58";
import { giveMoney } from "../../apps/card-service/dev/test-money.ts";
import { client, kit, owner as own } from "../card-service/modules.ts";

const { Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionMessage } = web3;
const PORT = 21899;
const url = `http://127.0.0.1:${PORT}`;
const file = (path: string) => new URL(`../../${path}`, import.meta.url).pathname;
const dir = mkdtempSync(join(tmpdir(), "nenos-squads-"));
const payer = Keypair.generate(), members = [1, 2, 3].map(() => Keypair.generate());
const chain = new Connection(url, { commitment: "confirmed" });
let node: ChildProcess, mint: any, org: any, multisigPda: web3.PublicKey, vault: web3.PublicKey;

/** Instructions of our client, for the older library that Squads uses. */
const old = (i: any) => new web3.TransactionInstruction({
  programId: new PublicKey(i.programAddress), data: Buffer.from(i.data),
  keys: i.accounts.map((a: any) => ({ pubkey: new PublicKey(a.address), isSigner: a.role >= 2, isWritable: (a.role & 1) === 1 })),
});
async function send(instructions: web3.TransactionInstruction[], ...signers: web3.Keypair[]) {
  const { blockhash } = await chain.getLatestBlockhash();
  const tx = new web3.VersionedTransaction(new TransactionMessage({ payerKey: payer.publicKey, recentBlockhash: blockhash, instructions }).compileToV0Message());
  tx.sign([payer, ...signers]);
  const signature = await chain.sendTransaction(tx);
  // Asked for again and again, because waiting with this library's own function would keep a connection open for ever.
  for (let i = 0; i < 120; i++) {
    const { value: [status] } = await chain.getSignatureStatuses([signature]);
    if (status && status.confirmationStatus !== "processed") return assert.equal(status.err, null, JSON.stringify(status.err));
    await sleep(250);
  }
  assert.fail("not confirmed");
}
const usdc = async (of: string) => (await chain.getTokenAccountBalance(new PublicKey(await client.findUsdcAccount(of as any, mint)))).value.uiAmount;
const ownerOf = async () => (await client.fetchOrg(kit.createSolanaRpc(url), org, { commitment: "confirmed" })).data.owner;
const tool = (...args: string[]) => execFileSync(process.execPath, [file("apps/owner-tool/src/main.ts"), ...args, "--unsigned", "--rpc", url, "--org", org, "--mint", mint], { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();

let index = 0n;
/** What importing a transaction at Squads does: its instructions are taken out, stored, approved, and run by the multisig. */
async function throughSquads(base58: string, approvals: number) {
  const { instructions } = Transaction.from(bs58.decode(base58));
  index++;
  const at = { multisigPda, transactionIndex: index }, member = members[0]!;
  const transactionMessage = new TransactionMessage({ payerKey: vault, recentBlockhash: (await chain.getLatestBlockhash()).blockhash, instructions });
  await send([
    squads.instructions.vaultTransactionCreate({ ...at, creator: member.publicKey, vaultIndex: 0, ephemeralSigners: 0, transactionMessage }),
    squads.instructions.proposalCreate({ ...at, creator: member.publicKey }),
  ], member);
  for (const m of members.slice(0, approvals)) await send([squads.instructions.proposalApprove({ ...at, member: m.publicKey })], m);
  const { instruction } = await squads.instructions.vaultTransactionExecute({ connection: chain, ...at, member: member.publicKey });
  await send([instruction], member);
}

before(async () => {
  const bank = await kit.createKeyPairSignerFromBytes(payer.secretKey);
  mint = (await kit.createKeyPairSignerFromPrivateKeyBytes(createHash("sha256").update("nenos test mint").digest())).address;
  const data = Buffer.alloc(82);
  data[0] = 1;
  data.set(payer.publicKey.toBytes(), 4);
  data[44] = 6;
  data[45] = 1;
  writeFileSync(join(dir, "mint.json"), JSON.stringify({
    pubkey: mint, account: { lamports: 10_000_000, data: [data.toString("base64"), "base64"], owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", executable: false, rentEpoch: 0, space: 82 },
  }));
  const [settings] = squads.getProgramConfigPda({});
  const treasury = squads.accounts.ProgramConfig.fromAccountInfo((await new Connection("https://api.devnet.solana.com").getAccountInfo(settings))!)[0].treasury;
  node = spawn("solana-test-validator", [
    "--ledger", join(dir, "ledger"), "--quiet", "--bind-address", "127.0.0.1", "--rpc-port", `${PORT}`, "--faucet-port", "21910", "--gossip-port", "21911",
    "--dynamic-port-range", "21920-21980", "--mint", bank.address, "--account", mint, join(dir, "mint.json"), "--ticks-per-slot", "16",
    "--url", "devnet", "--clone-upgradeable-program", squads.PROGRAM_ID.toBase58(), "--clone", settings.toBase58(), "--maybe-clone", treasury.toBase58(),
    "--upgradeable-program", client.NENOS_PROGRAM_ADDRESS, file("target/deploy/nenos.so"), bank.address,
  ], { stdio: ["ignore", "ignore", "inherit"] });
  for (let i = 0; !(await chain.getSlot().then((s) => s > 2, () => false)); i++) {
    if (i > 240 || node.exitCode !== null) throw new Error("the Solana node did not start");
    await sleep(250);
  }

  // A company with $750, owned by one key at first.
  const [programData] = PublicKey.findProgramAddressSync([new PublicKey(client.NENOS_PROGRAM_ADDRESS).toBytes()], new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111"));
  await send([old(await own.getInitConfigInstructionAsync({ upgradeAuthority: bank, payer: bank, programData: programData.toBase58() as any, admin: bank.address, signer: members[0]!.publicKey.toBase58() as any }))]);
  [org] = await client.findOrgPda({ orgId: 5n });
  await send([old(await client.getCreateOrgInstructionAsync({ owner: bank, payer: bank, mint, orgId: 5n, limit: 1000n, signMax: 1000n, holder: bank.address }))]);
  await send((await giveMoney(bank, mint, org, { usdc: "750" })).map(old));

  const createKey = Keypair.generate();
  [multisigPda] = squads.getMultisigPda({ createKey: createKey.publicKey });
  [vault] = squads.getVaultPda({ multisigPda, index: 0 });
  await send([...members.map((m) => m.publicKey), vault].map((to) => SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: to, lamports: 1e9 })));
  await send([squads.instructions.multisigCreateV2({
    createKey: createKey.publicKey, creator: payer.publicKey, multisigPda, configAuthority: null, timeLock: 0, threshold: 2, treasury, rentCollector: null,
    members: members.map((m) => ({ key: m.publicKey, permissions: squads.types.Permissions.all() })),
  })], createKey);
  await send([old(own.getProposeOwnerInstruction({ owner: bank, org, newOwner: vault.toBase58() as any }))]);
}, { timeout: 120_000 });
after(async () => {
  if (node && node.exitCode === null) {
    const gone = new Promise((done) => node.once("exit", done));
    node.kill();
    await gone;
  }
  rmSync(dir, { recursive: true, force: true });
});

test("C-1: a multisig accepts a company and empties its vault, and one approval of two is not enough", { timeout: 60_000 }, async () => {
  const short = /InvalidProposalStatus|0x177a/i;
  await assert.rejects(throughSquads(tool("accept-owner"), 1), short);
  assert.equal(await ownerOf(), payer.publicKey.toBase58());
  await throughSquads(tool("accept-owner"), 2);
  assert.equal(await ownerOf(), vault.toBase58());

  await assert.rejects(throughSquads(tool("withdraw", "--amount", "all"), 1), short);
  assert.equal(await usdc(org), 750);
  await throughSquads(tool("withdraw", "--amount", "all"), 2);
  assert.deepEqual([await usdc(org), await usdc(vault.toBase58())], [0, 750]);

  // The withdrawal is inside a call of Squads. The owner's summary must still show it.
  const summary = execFileSync(process.execPath, [file("apps/owner-tool/src/main.ts"), "summary", "--rpc", url, "--org", org, "--mint", mint]).toString();
  assert.match(summary, /Withdrawals by the owner\n.*750\.00 USDC  to/);
  assert.match(summary, new RegExp(`${vault.toBase58()} became the owner`));
});
