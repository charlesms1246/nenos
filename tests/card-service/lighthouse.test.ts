// A wallet may add checks to the transaction. Does such a load still land? Needs tests/cpi-caller built.
// The real checking program is not on this computer. A harmless one stands in at its address.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { kit } from "./modules.ts";
import { buildLoad, coSign } from "../../apps/card-service/src/chain.ts";
import { ataOf, MINT, TOKEN, world } from "../program/world.mjs";

const LIGHTHOUSE = "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95" as any;

test("28: a load with a wallet's added check is co-signed and lands", async () => {
  const w: any = await world();
  w.svm.addProgram(LIGHTHOUSE, new Uint8Array(readFileSync(new URL("../cpi-caller/target/deploy/cpi_caller.so", import.meta.url))));
  const org = await w.createOrg();
  const seat = await w.addSeat(org, 0);
  const human = seat.holder, payAddress = (await kit.generateKeyPairSigner()).address;
  const tx = await buildLoad({
    service: w.service.address, human: human.address, org: org.address, mint: MINT as any, payAddress, path: [seat.id, 0], amount: 5n,
    holderSeq: 1, signerIndex: 0, lifetime: { blockhash: w.svm.latestBlockhash(), lastValidBlockHeight: 100n } as any,
  });
  const { messageBytes } = kit.getTransactionDecoder().decode(tx);
  const message = kit.decompileTransactionMessage(kit.getCompiledTransactionMessageDecoder().decode(messageBytes) as any) as any;
  // It only reads, as a check does: it asks the token program how large an account of our mint is.
  const check = { programAddress: LIGHTHOUSE, accounts: [{ address: TOKEN, role: 0 }, { address: MINT, role: 0 }], data: new Uint8Array([21]) };
  for (const add of [kit.prependTransactionMessageInstruction, kit.appendTransactionMessageInstruction]) {
    const signed = await kit.partiallySignTransaction([human.keyPair], kit.compileTransaction(add(check as any, message) as any));
    const back = await coSign(tx, new Uint8Array(kit.getTransactionEncoder().encode(signed)), human.address, w.service);
    const run = w.svm.simulateTransaction(kit.getTransactionDecoder().decode(back.tx));
    const logs: string[] = run.meta().logs();
    assert.ok(logs.some((l) => l.includes(`Program ${LIGHTHOUSE} success`)), logs.join("\n"));
    if (add === kit.appendTransactionMessageInstruction) {
      const sent = w.svm.sendTransaction(kit.getTransactionDecoder().decode(back.tx));
      assert.ok(typeof sent.signature === "function", "the load was refused");
    }
  }
  assert.equal(w.tokens(await ataOf(payAddress)), 5n);
});
