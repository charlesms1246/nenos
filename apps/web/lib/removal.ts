import "server-only";
import { isAbove, type Company } from "./company.ts";
import { getOpenRemovals, type Removal } from "./db.ts";
import { getCard, getLeaverCards } from "./service.ts";

export const stillSits = (company: Company, r: Removal) => {
  const seat = company.seats[r.seat];
  return seat.holder !== null && seat.holderSeq === r.seq;
};
/** People removed while the team below this leaver was being checked. */
export const removedInside = (company: Company, removal: Removal) => getOpenRemovals(company.org).filter((r) =>
  r.started_at >= removal.started_at && r.seat !== removal.seat && company.seats[r.seat].path.includes(removal.seat));

/** Unfinished removals this person can go on with. One that only waits for a larger removal to end is left out. */
export function openRemovals(company: Company, wallet: string): Removal[] {
  const open = getOpenRemovals(company.org).filter((r) => isAbove(company, wallet, r.seat));
  return open.filter((r) => stillSits(company, r) || !open.some((o) => o !== r && removedInside(company, o).includes(r)));
}

export type LeftCard = { id: string; seat: number; name: string } & (
  | { state: "frozen" | "usable"; last4: string | null; balance: string | null }
  | { state: "elsewhere" | "unknown" });

/** Every card of these people. A card counts as frozen only when the supplier says so now. */
export async function cardsOf(removals: Removal[]): Promise<LeftCard[]> {
  const found = new Map<string, LeftCard>();
  await Promise.all(removals.map(async ({ org, seat, name, cards }) => {
    const live = await getLeaverCards(org, seat).catch(() => []);
    for (const c of live) {
      if (c.outOfReach) found.set(c.id, { id: c.id, seat: c.seat, name, state: "elsewhere" });
      else found.set(c.id, { id: c.id, seat: c.seat, name, state: c.frozen ? "frozen" : "usable", last4: c.last4, balance: c.balance });
    }
    for (const saved of JSON.parse(cards) as { id: string; seat: number; outOfReach: boolean }[]) {
      if (found.has(saved.id)) continue;
      const base = { id: saved.id, seat: saved.seat, name };
      if (saved.outOfReach) { found.set(saved.id, { ...base, state: "elsewhere" }); continue; }
      const card = (await getCard(org, saved.seat).catch(() => null))?.card;
      found.set(saved.id, card?.id === saved.id ? { ...base, state: card.frozen ? "frozen" : "usable", last4: card.last4, balance: card.balance } : { ...base, state: "unknown" });
    }
  }));
  return [...found.values()];
}
