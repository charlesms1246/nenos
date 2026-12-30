import "server-only";
import { getBase58Encoder, type Address } from "@solana/kit";
import { findSeatPda, getSetHolderInstructionDataDecoder, NENOS_PROGRAM_ADDRESS, SET_HOLDER_DISCRIMINATOR } from "@nenos/client";
import { rpc, type Company, type Seat } from "./company.ts";
import { getPlacer, savePlacer } from "./db.ts";

const AT_ONCE = 10;
// shortcut: looks back 300 transactions, and every load below a seat is one. Index placements as they happen when seats get busier.
const LOOK_BACK = 300;

/** The wallet that placed the person now in this seat, read from the chain. Null when it could not be found. */
export async function whoPlaced(company: Company, seat: Seat): Promise<string | null> {
  if (!seat.holder) return null;
  const known = getPlacer(company.org, seat.id, seat.holderSeq);
  if (known) return known;
  const at = await findSeatPda(company.org as Address, seat.id);
  const signatures = await rpc.getSignaturesForAddress(at, { limit: LOOK_BACK, commitment: "confirmed" }).send();
  const landed = signatures.filter((s) => s.err === null);
  for (let i = 0; i < landed.length; i += AT_ONCE) {
    const batch = await Promise.all(landed.slice(i, i + AT_ONCE).map((s) => lastPlacement(s.signature, at)));
    const found = batch.find((p) => p !== null);
    if (!found) continue;
    // The newest placement must be the one now in force. If not, someone changed the seat while we were reading.
    if (found.holder !== seat.holder) return null;
    savePlacer(company.org, seat.id, seat.holderSeq, found.by);
    return found.by;
  }
  return null;
}

async function lastPlacement(signature: Parameters<typeof rpc.getTransaction>[0], seat: Address): Promise<{ holder: string; by: string } | null> {
  const tx = await rpc.getTransaction(signature, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 0 }).send();
  if (!tx) throw new Error("a transaction of this seat could not be read");
  const { message } = tx.transaction;
  const keys = [...message.accountKeys, ...(tx.meta?.loadedAddresses?.writable ?? []), ...(tx.meta?.loadedAddresses?.readonly ?? [])];
  // A multisig owner makes the change inside another program's call, so inner instructions count too.
  const all = message.instructions.flatMap((ix, i) => [ix, ...(tx.meta?.innerInstructions ?? []).filter((g) => g.index === i).flatMap((g) => g.instructions)]);
  for (const ix of all.reverse()) {
    if (keys[ix.programIdIndex] !== NENOS_PROGRAM_ADDRESS || keys[ix.accounts[2]] !== seat) continue;
    const data = getBase58Encoder().encode(ix.data);
    if (!SET_HOLDER_DISCRIMINATOR.every((byte, i) => data[i] === byte)) continue;
    return { holder: getSetHolderInstructionDataDecoder().decode(data).holder, by: keys[ix.accounts[0]] };
  }
  return null;
}
