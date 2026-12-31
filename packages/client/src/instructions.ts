import { AccountRole, getBase58Encoder, type AccountMeta, type Address, type Commitment, type ReadonlyUint8Array, type Rpc, type Signature, type SolanaRpcApi } from "@solana/kit";
import { NENOS_PROGRAM_ADDRESS } from "./generated/programs/index.ts";

export interface NenosCall { programAddress: typeof NENOS_PROGRAM_ADDRESS; accounts: AccountMeta[]; data: ReadonlyUint8Array }
export interface PastTransaction {
  /** What it asked of our program, in order. */
  calls: NenosCall[];
  /** False when the node did not record the calls between programs and one of them may have been to ours. */
  whole: boolean;
  /** What a token account held before and after. Null when it is not named, undefined when the node did not record it. */
  held: (account: Address) => { before: bigint; after: bigint } | null | undefined;
}

/** These never call our program. */
const HARMLESS = new Set<string>([
  NENOS_PROGRAM_ADDRESS, "11111111111111111111111111111111", "ComputeBudget111111111111111111111111111111",
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
]);

/** Null when the node does not have the transaction. A multisig makes its change inside another program's call, so those count too. */
export async function readTransaction(rpc: Rpc<SolanaRpcApi>, signature: Signature, commitment: Exclude<Commitment, "processed"> = "confirmed"): Promise<PastTransaction | null> {
  const tx = await rpc.getTransaction(signature, { encoding: "json", commitment, maxSupportedTransactionVersion: 0 }).send();
  if (!tx) return null;
  const { transaction: { message }, meta } = tx;
  const keys: readonly Address[] = [...message.accountKeys, ...(meta?.loadedAddresses?.writable ?? []), ...(meta?.loadedAddresses?.readonly ?? [])];
  // The types say that this is always there. Nodes may leave it out.
  const inner = meta?.innerInstructions as NonNullable<typeof meta>["innerInstructions"] | null | undefined;
  return {
    calls: message.instructions
      .flatMap((ix, i) => [ix, ...(inner ?? []).filter((g) => g.index === i).flatMap((g) => g.instructions)])
      .filter((ix) => keys[ix.programIdIndex] === NENOS_PROGRAM_ADDRESS)
      .map((ix) => ({
        programAddress: NENOS_PROGRAM_ADDRESS, data: getBase58Encoder().encode(ix.data),
        accounts: ix.accounts.map((at) => ({ address: keys[at]!, role: AccountRole.READONLY })),
      })),
    whole: !!inner || message.instructions.every((ix) => HARMLESS.has(keys[ix.programIdIndex]!)),
    held(account) {
      const at = keys.indexOf(account);
      if (at < 0) return null;
      if (!meta?.preTokenBalances || !meta.postTokenBalances) return undefined;
      // An account that did not exist yet is not in the list.
      const [before, after] = [meta.preTokenBalances, meta.postTokenBalances].map((list) => BigInt(list.find((b) => b.accountIndex === at)?.uiTokenAmount.amount ?? 0));
      return { before: before!, after: after! };
    },
  };
}
