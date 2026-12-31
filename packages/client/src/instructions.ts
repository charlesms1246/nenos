import { AccountRole, getBase58Encoder, type AccountMeta, type Address, type Commitment, type ReadonlyUint8Array, type Rpc, type Signature, type SolanaRpcApi } from "@solana/kit";
import { NENOS_PROGRAM_ADDRESS } from "./generated/programs/index.ts";

export interface NenosCall { programAddress: typeof NENOS_PROGRAM_ADDRESS; accounts: AccountMeta[]; data: ReadonlyUint8Array }

/**
 * What a past transaction asked of our program, in order. Null when the node does not have the transaction.
 * A multisig makes its change inside another program's call, so inner instructions count too.
 */
export async function readCalls(rpc: Rpc<SolanaRpcApi>, signature: Signature, commitment: Exclude<Commitment, "processed"> = "confirmed"): Promise<NenosCall[] | null> {
  const tx = await rpc.getTransaction(signature, { encoding: "json", commitment, maxSupportedTransactionVersion: 0 }).send();
  if (!tx) return null;
  const { message } = tx.transaction;
  const keys: readonly Address[] = [...message.accountKeys, ...(tx.meta?.loadedAddresses?.writable ?? []), ...(tx.meta?.loadedAddresses?.readonly ?? [])];
  return message.instructions
    .flatMap((ix, i) => [ix, ...(tx.meta?.innerInstructions ?? []).filter((g) => g.index === i).flatMap((g) => g.instructions)])
    .filter((ix) => keys[ix.programIdIndex] === NENOS_PROGRAM_ADDRESS)
    .map((ix) => ({
      programAddress: NENOS_PROGRAM_ADDRESS, data: getBase58Encoder().encode(ix.data),
      accounts: ix.accounts.map((at) => ({ address: keys[at]!, role: AccountRole.READONLY })),
    }));
}
