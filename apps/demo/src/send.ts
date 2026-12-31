import { setTimeout as sleep } from "node:timers/promises";
import {
  appendTransactionMessageInstructions, assertIsSendableTransaction, compileTransaction, createTransactionMessage, getBase64EncodedWireTransaction,
  getSignatureFromTransaction, partiallySignTransaction, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash,
  type Instruction, type KeyPairSigner, type Rpc, type SolanaRpcApi,
} from "@solana/kit";

/** Sends and waits. The first signer pays. */
export async function send(rpc: Rpc<SolanaRpcApi>, instructions: Instruction[], signers: [KeyPairSigner, ...KeyPairSigner[]], until: "confirmed" | "finalized" = "confirmed") {
  const { value } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  const tx = await partiallySignTransaction(signers.map((s) => s.keyPair), compileTransaction(appendTransactionMessageInstructions(instructions,
    setTransactionMessageLifetimeUsingBlockhash(value, setTransactionMessageFeePayer(signers[0].address, createTransactionMessage({ version: "legacy" }))))));
  assertIsSendableTransaction(tx);
  await rpc.sendTransaction(getBase64EncodedWireTransaction(tx), { encoding: "base64", preflightCommitment: "confirmed" }).send();
  for (let i = 0; i < 45; i++) {
    const { value: [status] } = await rpc.getSignatureStatuses([getSignatureFromTransaction(tx)]).send();
    if (status?.err) throw new Error("Solana refused the set-up");
    if (status?.confirmationStatus === "finalized" || status?.confirmationStatus === until) return;
    await sleep(2000);
  }
  throw new Error("the set-up was not confirmed");
}
