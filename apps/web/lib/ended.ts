import { surelyOver } from "@nenos/client";
import { dropEnded, getEnded, getRemoval, saveEnded, saveRemoval } from "./db.ts";

interface Seen { id: number; holder: string | null; holderSeq: number; ended: { wallet: string; name: string; until: bigint } | null }

/** Opens a review for everyone whose time in a seat is over, as after a removal: the people below, and what is on the card.
 * Safe to repeat. It stops nobody. `blockTime` is asked for only when there is someone to decide about. */
export async function noteEnded({ org, seats }: { org: string; seats: Seen[] }, blockTime: () => Promise<number>) {
  for (const { id, holderSeq, ended } of seats) {
    if (ended && !getRemoval(org, id, holderSeq)) saveEnded({ org, seat: id, seq: holderSeq, wallet: ended.wallet, name: ended.name });
  }
  for (const e of getEnded(org)) {
    const { ended, holder, holderSeq } = seats[e.seat];
    // Someone else was placed since, or the seat was emptied.
    const left = holderSeq > e.seq || (!ended && holder === null);
    // More time was given while our clock was ahead.
    if (!left && !ended) dropEnded(e);
    else if (left || surelyOver(ended!, await blockTime())) {
      saveRemoval(e, 1);
      dropEnded(e);
    }
  }
}
