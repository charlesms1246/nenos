import "server-only";
import { isAbove, getCompany } from "./company.ts";
import type { Purchase } from "./csv.ts";
import { wasPaid } from "./gift-cards.ts";
import { getCard, getPast, getSession, ServiceError } from "./service.ts";

/** One purchase as a browser names it. Nothing in it is trusted. */
export interface Which { org: string; seat: number; seq: number; card: string; purchase: string }

/** Finds a purchase on a card that the signed-in person may see. They may change what is kept with it when the card is
 * their own, or when they are above the seat and its holder has left. */
export async function findBought(which: Which): Promise<{ row: Purchase; wallet: string; mayChange: boolean }> {
  const { org, seat: id, seq, card, purchase } = which;
  const missing = () => new ServiceError(404, "There is no such purchase.");
  if (typeof org !== "string" || !Number.isSafeInteger(id) || !Number.isSafeInteger(seq) || typeof card !== "string" || typeof purchase !== "string") throw missing();
  const [session, company] = await Promise.all([getSession(), getCompany(org)]);
  if (!session) throw new ServiceError(401, "Your sign-in has ended. Reload the page to sign in again.");
  const seat = company?.seats[id];
  if (!company || !seat || seq < 1 || seq > seat.holderSeq) throw missing();
  const now = seat.holder !== null && seq === seat.holderSeq;
  const own = now && seat.holder === session.wallet;
  if (!own && company.owner !== session.wallet && !isAbove(company, session.wallet, id)) throw missing();
  // The card service checks the rights again.
  const view = (now ? [await getCard(org, id)] : await getPast(org, id, seq)).find((v) => v.card?.id === card);
  if (!view?.card) throw missing();
  const row = view.purchases.rows.find((r) => r.id === purchase && wasPaid(r));
  if (!row) throw view.purchases.stale ? new ServiceError(503, "This purchase could not be read. Try again in a moment.") : missing();
  return { row, wallet: session.wallet, mayChange: own || !now };
}
