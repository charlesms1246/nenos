import assert from "node:assert/strict";
import { test } from "node:test";
import { address, compileTransaction, createTransactionMessage, getBase64EncodedWireTransaction, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash, type Blockhash } from "@solana/kit";
import { settled } from "../lib/settled.ts";

const HASH = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi" as Blockhash;
const tx = getBase64EncodedWireTransaction(compileTransaction(setTransactionMessageLifetimeUsingBlockhash({ blockhash: HASH, lastValidBlockHeight: 1n },
  setTransactionMessageFeePayer(address("8HEKoqnADHiKnfbrJg2RnNRK7F322QuZXE286GF7cSfC"), createTransactionMessage({ version: "legacy" })))));

/** Runs the wait against a made-up node and answers with the seconds it took and the sentence, if any. */
async function run(status: (seconds: number) => object | null, valid: (seconds: number) => boolean) {
  let time = 0;
  const rpc = {
    getSignatureStatuses: () => ({ send: async () => ({ value: [status(time / 1000)] }) }),
    isBlockhashValid: (hash: string) => ({ send: async () => (assert.equal(hash, HASH), { value: valid(time / 1000) }) }),
  };
  const said = await settled(rpc as never, "s", tx, () => time, async (ms) => void (time += ms)).then(() => "", (e: Error) => e.message);
  return { said, seconds: time / 1000 };
}
const final = { err: null, confirmationStatus: "finalized" };

test("a change that lands late is not called a failure", async () => {
  assert.equal((await run((s) => (s > 70 ? final : null), () => true)).said, "");
  // The node says that the blockhash ran out, but the change landed just before.
  assert.equal((await run((s) => (s > 40 ? final : null), (s) => s < 40)).said, "");
  // The node does not know the new blockhash yet.
  assert.equal((await run((s) => (s > 20 ? final : null), (s) => s > 13)).said, "");
});

test("it says that nothing was changed only when the change can no longer land", async () => {
  const gone = await run(() => null, (s) => s < 60);
  assert.match(gone.said, /Nothing was changed\. Reload/);
  assert.ok(gone.seconds >= 60);
  assert.match((await run(() => null, () => true)).said, /may still go through/);
  assert.match((await run(() => ({ err: "x" }), () => true)).said, /refused/);
  assert.match((await run(() => { throw new Error("busy"); }, () => true)).said, /may still go through/);
});
