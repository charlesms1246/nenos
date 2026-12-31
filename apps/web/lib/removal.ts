import "server-only";
import { isAbove, type Company } from "./company.ts";
import { getOpenRemovals, saveStranded, type Removal } from "./db.ts";
import { toUnits } from "./money.ts";
import { getLeaver } from "./service.ts";

export const stillSits = (company: Company, r: Removal) => {
  const seat = company.seats[r.seat];
  return seat.holder !== null && seat.holderSeq === r.seq;
};
/** Unfinished removals that end together with this one: people removed from below during it, and earlier people of the same seat. */
export const removedInside = (company: Company, removal: Removal) => getOpenRemovals(company.org).filter((r) => (r.seat === removal.seat
  ? r.seq < removal.seq
  : r.started_at >= removal.started_at && company.seats[r.seat].path.includes(removal.seat)));

/** Unfinished removals this person can go on with, or that the owner should know of. One that only waits for a larger removal to end is left out. */
export function openRemovals(company: Company, wallet: string): Removal[] {
  const open = getOpenRemovals(company.org).filter((r) => isAbove(company, wallet, r.seat) || company.owner === wallet);
  return open.filter((r) => stillSits(company, r) || !open.some((o) => o !== r && removedInside(company, o).includes(r)));
}

export type LeftCard = { id: string; seat: number; name: string } & (
  | { state: "frozen" | "usable"; last4: string | null; balance: string | null }
  | { state: "elsewhere" | "unknown" });

/** Every card of these people. A card counts as frozen only when the supplier says so now. */
export async function cardsOf(removals: Removal[]): Promise<LeftCard[]> {
  const found = new Map<string, LeftCard>();
  await Promise.all(removals.map(async ({ org, seat, seq, name }) => {
    const leaver = await getLeaver(org, seat, seq).catch(() => null);
    const none = { id: `${seat}.${seq}`, seat, name };
    if (!leaver?.holder) return found.set(none.id, { ...none, state: "unknown" });
    for (const c of leaver.cards) {
      const base = { id: c.id, seat: c.seat, name };
      found.set(c.id, c.outOfReach ? { ...base, state: "elsewhere" } : { ...base, state: c.frozen ? "frozen" : "usable", last4: c.last4, balance: c.balance });
    }
  }));
  return [...found.values()];
}

/** Writes down what is left on the cards. Answers with the reason when a card is not known to be frozen. */
export async function closeCards(removals: Removal[]): Promise<string | null> {
  const cards = await cardsOf(removals);
  if (cards.some((c) => c.state === "usable")) return "A card is still usable. We keep trying to freeze it, so finish this when it is frozen.";
  if (cards.some((c) => c.state === "unknown" || (c.state === "frozen" && c.balance === null))) return "The card supplier did not answer for every card. Try again in a moment.";
  for (const c of cards) if (c.state === "frozen" && (toUnits(c.balance!) ?? 0n) > 0n) saveStranded(c.id, removals[0].org, c.seat, c.balance!);
  return null;
}
