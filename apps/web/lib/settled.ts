import { getCompiledTransactionMessageDecoder, getTransactionDecoder, type Blockhash, type Rpc, type Signature, type SolanaRpcApi } from "@solana/kit";

/** Before this, a node may not know a new blockhash yet and would call it expired. */
const YOUNG = 30_000;
const LONGEST = 110_000;
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Waits until a change is final. The card service reads only final state, so the next change needs this too.
 * It says that nothing was changed only when Solana refused it, or when it can no longer land.
 */
export async function settled(rpc: Rpc<SolanaRpcApi>, signature: string, tx: string, now = Date.now, wait = pause): Promise<void> {
  const { lifetimeToken } = getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(Buffer.from(tx, "base64")).messageBytes);
  const started = now();
  // Final comes about 12 seconds after confirmed, so there is no point in asking often in between.
  let every = 750;
  for (let expired = false; now() - started < LONGEST; await wait(every)) {
    try {
      // The order matters: once the blockhash has run out in final state, one more look at the status is the last word.
      const { value: [status] } = await rpc.getSignatureStatuses([signature as Signature], { searchTransactionHistory: expired }).send();
      if (status?.err) throw new Refusal("Solana refused this change. Nothing was changed.");
      if (status?.confirmationStatus === "finalized") return;
      every = status ? 2000 : 750;
      if (!status && expired) throw new Refusal("Solana did not take this change in time. Nothing was changed. Reload the page and try again.");
      if (!status && now() - started > YOUNG) expired = !(await rpc.isBlockhashValid(lifetimeToken as Blockhash, { commitment: "finalized" }).send()).value;
    } catch (error) {
      if (error instanceof Refusal) throw error;
      // A busy node: ask again.
    }
  }
  throw new Refusal("Solana has not confirmed this yet, and it may still go through. Reload the page in a minute before trying again.");
}
class Refusal extends Error {}
