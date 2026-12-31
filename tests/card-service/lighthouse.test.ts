// Wallets such as Phantom add checks to a transaction with the public Lighthouse program. Does such a load still land?
// The real program runs here. It is read from devnet once, about 0.4 MB, and kept in target/. Devnet and mainnet had the same bytes on 2026-12-31.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { kit } from "./modules.ts";
import { buildLoad, coSign } from "../../apps/card-service/src/chain.ts";
import { ataOf, MINT, world } from "../program/world.mjs";

const LIGHTHOUSE = "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95" as any;
const SHA256 = "a89179ae024ac36aa5fc308251caa84cd0a3390ae66d8523514004a86d5148bb";
function lighthouse() {
  const file = new URL("../../target/lighthouse.so", import.meta.url).pathname;
  if (!existsSync(file)) execFileSync("solana", ["program", "dump", "-u", "devnet", LIGHTHOUSE, file], { stdio: "pipe" });
  const code = readFileSync(file);
  assert.equal(createHash("sha256").update(code).digest("hex"), SHA256, "this is another version of Lighthouse");
  return new Uint8Array(code);
}

const u64 = (n: bigint) => [...new Uint8Array(new BigUint64Array([n]).buffer)];
const EQUAL = 0, AT_LEAST = 4;
/** The account has this much USDC. Layout: instruction 9, log level, "Amount", value, operator. */
const holds = (account: string, amount: bigint) => ({ programAddress: LIGHTHOUSE, accounts: [{ address: account, role: 0 }], data: new Uint8Array([9, 0, 2, ...u64(amount), EQUAL]) });
/** The account has at least this much SOL. Layout: instruction 5, log level, "Lamports", value, operator. */
const hasSol = (account: string, lamports: bigint) => ({ programAddress: LIGHTHOUSE, accounts: [{ address: account, role: 0 }], data: new Uint8Array([5, 0, 0, ...u64(lamports), AT_LEAST]) });

for (const levels of [2, 8]) test(`28: a load at ${levels} levels with checks by the real Lighthouse is co-signed and lands, and a check that fails stops all of it`, async (t) => {
  const w: any = await world();
  w.svm.addProgram(LIGHTHOUSE, lighthouse());
  const org = await w.createOrg();
  let seat: any;
  const path = [0];
  while (path.length < levels) path.unshift((seat = await w.addSeat(org, path[0])).id);
  const human = seat.holder, payAddress = (await kit.generateKeyPairSigner()).address;
  const [vault, target] = [await ataOf(org.address), await ataOf(payAddress)];
  const before = w.tokens(vault);
  const tx = await buildLoad({
    service: w.service.address, human: human.address, org: org.address, mint: MINT as any, payAddress, path, amount: 5n,
    holderSeq: 1, signerIndex: 0, lifetime: { blockhash: w.svm.latestBlockhash(), lastValidBlockHeight: 100n } as any,
  });
  const { messageBytes } = kit.getTransactionDecoder().decode(tx);
  const message = kit.decompileTransactionMessage(kit.getCompiledTransactionMessageDecoder().decode(messageBytes) as any) as any;
  let bytes = 0;
  /** The wallet adds its checks, the person signs, the card service signs too, and it is sent. */
  const send = async (first: any[], last: any[]) => {
    const checked = kit.appendTransactionMessageInstructions(last, kit.prependTransactionMessageInstructions(first, message) as any);
    const signed = await kit.partiallySignTransaction([human.keyPair], kit.compileTransaction(checked as any));
    const back = await coSign(tx, new Uint8Array(kit.getTransactionEncoder().encode(signed)), human.address, w.service);
    bytes = back.tx.length;
    assert.ok(bytes <= 1232, `${bytes} bytes: Solana takes no more than 1232`);
    return w.svm.sendTransaction(kit.getTransactionDecoder().decode(back.tx));
  };
  const start = [hasSol(human.address, 0n), holds(vault, before)];

  const stopped = await send(start, [holds(target, 6n)]);
  assert.ok(stopped.meta().logs().some((l: string) => l.startsWith(`Program ${LIGHTHOUSE} failed`)), stopped.meta().logs().join("\n"));
  assert.equal(w.tokens(vault), before, "a load was paid although the wallet's check failed");

  const sent = await send(start, [holds(vault, before - 5n), holds(target, 5n)]);
  assert.ok(typeof sent.signature === "function", "the load was refused");
  t.diagnostic(`${levels} levels: ${tx.length} bytes, ${bytes} with four checks, of 1232; ${sent.computeUnitsConsumed()} compute units`);
  assert.equal(sent.logs().filter((l: string) => l === `Program ${LIGHTHOUSE} success`).length, 4, sent.logs().join("\n"));
  assert.deepEqual([w.tokens(vault), w.tokens(target)], [before - 5n, 5n]);
});
