// Starts the whole system on this computer with test money: a Solana node with the program, a fake
// Vibed and the card service. Everything is new each time and is deleted at the end.
// Needs target/deploy/nenos.so built with the test-mint feature.
//   node dev/local.ts          POST http://127.0.0.1:4030/fund { wallet, usdc?, sol? } gives test money
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  AccountRole, address, appendTransactionMessageInstructions, compileTransaction, createKeyPairSignerFromBytes,
  createKeyPairSignerFromPrivateKeyBytes, createSolanaRpc, createTransactionMessage, getAddressEncoder,
  getBase64EncodedWireTransaction, getProgramDerivedAddress, getSignatureFromTransaction, partiallySignTransaction,
  setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash, type Address, type Instruction,
} from "@solana/kit";
import { findUsdcAccount, NENOS_PROGRAM_ADDRESS } from "@nenos/client";
import { getInitConfigInstructionAsync } from "@nenos/client/owner";
import { startFakeVibed } from "../../../tests/fake-vibed/server.mjs";
import { toBase } from "../src/money.ts";

const TOKEN = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ATA = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const SYSTEM = address("11111111111111111111111111111111");
const LOADER = address("BPFLoaderUpgradeab1e11111111111111111111111");

export async function startLocal({ quiet = false, shift = 0, fast = false } = {}) {
  // `fast` makes blocks four times shorter, for tests: a person would not have time to sign.
  // `shift` moves every port, so that two of these can run side by side.
  const [RPC_PORT, VIBED_PORT, SERVICE_PORT, FUND_PORT] = [8899 + shift, 4010 + shift, 4020 + shift, 4030 + shift];
  const own = 19910 + shift;
  for (const port of [RPC_PORT, VIBED_PORT, SERVICE_PORT, FUND_PORT]) {
    if (await fetch(`http://127.0.0.1:${port}`).then(() => true, () => false)) throw new Error(`port ${port} is in use`);
  }
  const dir = mkdtempSync(join(tmpdir(), "nenos-local-"));
  const running: ChildProcess[] = [];
  const closers: (() => unknown)[] = [];
  // Even when this process ends early, nothing may be left holding a port.
  process.once("exit", () => running.forEach((child) => child.kill()));
  const stop = async () => {
    for (const close of closers) await close();
    for (const child of running) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      const gone = new Promise((done) => child.once("exit", done));
      child.kill();
      await gone;
    }
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    const keyFile = async (name: string) => {
      const pair = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
      const seed = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).slice(-32);
      const bytes = new Uint8Array([...seed, ...new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))]);
      const file = join(dir, name);
      writeFileSync(file, JSON.stringify([...bytes]), { mode: 0o600 });
      return { file, signer: await createKeyPairSignerFromBytes(bytes) };
    };
    // The bank deploys the program and makes test money.
    const [bank, service] = [(await keyFile("bank.json")).signer, await keyFile("service.json")];
    const mint = (await createKeyPairSignerFromPrivateKeyBytes(createHash("sha256").update("nenos test mint").digest())).address;
    const mintData = Buffer.alloc(82);
    mintData[0] = 1;
    mintData.set(getAddressEncoder().encode(bank.address), 4);
    mintData[44] = 6;
    mintData[45] = 1;
    writeFileSync(join(dir, "mint.json"), JSON.stringify({
      pubkey: mint, account: { lamports: 10_000_000, data: [mintData.toString("base64"), "base64"], owner: TOKEN, executable: false, rentEpoch: 0, space: 82 },
    }));

    const url = `http://127.0.0.1:${RPC_PORT}`;
    const rpc = createSolanaRpc(url);
    const node = spawn("solana-test-validator", [
      "--ledger", join(dir, "ledger"), "--bind-address", "127.0.0.1", ...(fast ? ["--ticks-per-slot", "16"] : []), "--rpc-port", `${RPC_PORT}`, "--faucet-port", `${own}`,
      "--gossip-port", `${own + 10}`, "--dynamic-port-range", `${own + 20}-${own + 60}`, "--mint", bank.address, "--quiet",
      "--account", mint, join(dir, "mint.json"),
      "--upgradeable-program", NENOS_PROGRAM_ADDRESS, new URL("../../../target/deploy/nenos.so", import.meta.url).pathname, bank.address,
    ], { stdio: ["ignore", "ignore", "inherit"] });
    running.push(node);
    for (let i = 0; !(await rpc.getSlot({ commitment: "confirmed" }).send().then((s) => s > 1n, () => false)); i++) {
      if (node.exitCode !== null || i > 240) throw new Error("the Solana node did not start");
      await sleep(250);
    }

    const send = async (instructions: Instruction[]) => {
      const { value } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
      const tx = await partiallySignTransaction([bank.keyPair], compileTransaction(appendTransactionMessageInstructions(instructions,
        setTransactionMessageLifetimeUsingBlockhash(value, setTransactionMessageFeePayer(bank.address, createTransactionMessage({ version: "legacy" }))))));
      await rpc.sendTransaction(getBase64EncodedWireTransaction(tx), { encoding: "base64", preflightCommitment: "confirmed" }).send();
      // The card service reads finalized state only, so wait for that.
      for (let i = 0; i < 240; i++) {
        const { value: [status] } = await rpc.getSignatureStatuses([getSignatureFromTransaction(tx)]).send();
        if (status?.err) throw new Error(`refused: ${JSON.stringify(status.err)}`);
        if (status?.confirmationStatus === "finalized") return;
        await sleep(250);
      }
      throw new Error("not finalized");
    };
    const fund = async (wallet: Address, { usdc = "0", sol = "0" }) => {
      const account = await findUsdcAccount(wallet, mint);
      const number = (tag: number[], amount: bigint) => {
        const data = new Uint8Array(tag.length + 8);
        data.set(tag);
        new DataView(data.buffer).setBigUint64(tag.length, amount, true);
        return data;
      };
      const instructions: Instruction[] = [];
      // SOL has 9 decimals and toBase counts in 6.
      if (toBase(sol) > 0n) instructions.push({ programAddress: SYSTEM, data: number([2, 0, 0, 0], toBase(sol) * 1000n), accounts: [
        { address: bank.address, role: AccountRole.WRITABLE_SIGNER }, { address: wallet, role: AccountRole.WRITABLE } ] });
      if (toBase(usdc) > 0n) instructions.push(
        { programAddress: ATA, data: new Uint8Array([1]), accounts: [
          { address: bank.address, role: AccountRole.WRITABLE_SIGNER }, { address: account, role: AccountRole.WRITABLE }, { address: wallet, role: AccountRole.READONLY },
          { address: mint, role: AccountRole.READONLY }, { address: SYSTEM, role: AccountRole.READONLY }, { address: TOKEN, role: AccountRole.READONLY } ] },
        { programAddress: TOKEN, data: number([7], toBase(usdc)), accounts: [
          { address: mint, role: AccountRole.WRITABLE }, { address: account, role: AccountRole.WRITABLE }, { address: bank.address, role: AccountRole.READONLY_SIGNER } ] });
      assert.ok(instructions.length, "nothing to send");
      await send(instructions);
    };

    const [programData] = await getProgramDerivedAddress({ programAddress: LOADER, seeds: [getAddressEncoder().encode(NENOS_PROGRAM_ADDRESS)] });
    await send([await getInitConfigInstructionAsync({ upgradeAuthority: bank, payer: bank, programData, admin: bank.address, signer: service.signer.address })]);
    await fund(service.signer.address, { usdc: "1000", sol: "100" });

    const fake = await startFakeVibed({ port: VIBED_PORT });
    closers.push(() => fake.close());
    await fake.control("/settings", { webhook_url: `http://127.0.0.1:${SERVICE_PORT}/webhooks/vibed` });

    const settings: Record<string, string> = {
      PATH: process.env.PATH!, VIBED_BASE_URL: fake.url, VIBED_API_KEY: "vbd_test_local", VIBED_WEBHOOK_SECRET: "whsec_fake", PARTNER_FEE_BPS: "100",
      SOLANA_RPC_URL: url, USDC_MINT: mint, SIGNER_KEY_FILE: service.file, DATABASE_FILE: join(dir, "cards.db"), SITE_NAME: "Nenos (test money)", PORT: `${SERVICE_PORT}`,
    };
    const api = `http://127.0.0.1:${SERVICE_PORT}`;
    let log = "";
    let card: ChildProcess;
    const startCards = async () => {
      card = spawn(process.execPath, [new URL("../src/main.ts", import.meta.url).pathname], { stdio: ["ignore", quiet ? "pipe" : "inherit", "inherit"], env: settings });
      running.push(card);
      card.stdout?.on("data", (d) => (log += d));
      for (let i = 0; !(await fetch(`${api}/session`).then(() => true, () => false)); i++) {
        if (card.exitCode !== null || i > 80) throw new Error("the card service did not start");
        await sleep(250);
      }
    };
    const stopCards = async () => {
      const gone = new Promise((done) => card.once("exit", done));
      card.kill();
      await gone;
    };
    await startCards();

    const door = createServer(async (req, res) => {
      try {
        if (req.method !== "POST" || req.url !== "/fund") throw new Error("POST /fund { wallet, usdc?, sol? }");
        const body = JSON.parse(Buffer.concat(await req.toArray()).toString());
        await fund(address(body.wallet), body);
        res.end("{}");
      } catch (e) {
        res.writeHead(400).end(JSON.stringify({ error: (e as Error).message }));
      }
    });
    await new Promise<void>((done) => door.listen(FUND_PORT, "127.0.0.1", done));
    closers.push(() => door.close());
    return { api, rpc: url, mint, fund, fundUrl: `http://127.0.0.1:${FUND_PORT}/fund`, fake, stop, log: () => log, settings, keyFile, startCards, stopCards, adminKey: join(dir, "bank.json") };
  } catch (e) {
    await stop();
    throw e;
  }
}

if (import.meta.main ?? process.argv[1] === new URL(import.meta.url).pathname) {
  const local = await startLocal();
  console.log(`
Card service   ${local.api}
Solana         ${local.rpc}
Test USDC      ${local.mint}
Fake Vibed     ${local.fake.url}
Test money     POST ${local.fundUrl} { "wallet": "...", "usdc": "5000", "sol": "1" }
Stop with Ctrl-C.`);
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void local.stop().then(() => process.exit(0)));
}
