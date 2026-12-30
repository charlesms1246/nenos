import type { Address } from "@solana/kit";
import { EMPTY, isAbove, standing, type Standing } from "./access.ts";
import type { Chain } from "./chain.ts";
import { Refused } from "./limits.ts";
import type { Loads } from "./loads.ts";
import { fromBase } from "./money.ts";
import type { CardRow, Store } from "./store.ts";
import type { Vibed } from "./vibed.ts";

const NOT_YOURS = "You are not allowed to do this.";

/** Everything about a card except loading it. Who may do what is read from the chain each time. */
export class Cards {
  #d: { store: Store; vibed: Vibed; chain: Chain; loads: Loads };
  #store: Store;
  #vibed: Vibed;
  constructor(deps: { store: Store; vibed: Vibed; chain: Chain; loads: Loads }) {
    this.#d = deps;
    this.#store = deps.store;
    this.#vibed = deps.vibed;
  }

  /** The working card of the person who is in the seat now. */
  #current(org: Address, s: Standing): CardRow | undefined {
    const { seatId, holder, holderSeq } = s.path[0]!;
    if (this.#store.removing(org, seatId, holderSeq)) return undefined;
    return this.#store.cards({ org, seat: seatId, holder }).find((c) => c.holderSeq === holderSeq && !c.left);
  }

  async view(org: Address, seat: number, wallet: Address) {
    const s = await standing(this.#d, org, seat, wallet);
    if (!s.self && !isAbove(s)) throw new Refused(NOT_YOURS, 403);
    const row = this.#current(org, s);
    if (!row) return { card: null };
    const [card, purchases] = await Promise.all([this.#vibed.card(row.id), this.#vibed.purchases(row.id)]);
    return {
      card: {
        id: row.id, type: row.type, last4: card.last4, balance: card.balance === null ? null : fromBase(card.balance),
        frozen: card.frozen, frozenBy: row.frozenBy, left: row.left, switchingOn: card.activationPending,
      },
      purchases,
    };
  }

  async setFrozen(org: Address, seat: number, wallet: Address, frozen: boolean) {
    const s = await standing(this.#d, org, seat, wallet);
    if (!s.self && !isAbove(s)) throw new Refused(NOT_YOURS, 403);
    const { id } = this.#current(org, s) ?? {};
    if (!id) throw new Refused("There is no card in this seat.", 404);
    const now = () => this.#store.cards({ id })[0]!;
    const above = isAbove(s);

    const usable = await this.#d.loads.exclusive(id, async () => {
      if (now().left) throw new Refused("This person is being removed.");
      if (!frozen && now().frozenBy === "above" && !above) throw new Refused("Someone above you froze this card. Ask them to unfreeze it.", 403);
      await this.#vibed.setFrozen(id, frozen);
      if (now().left) return false;
      // A person's own freeze must not replace one made from above.
      if (!frozen) this.#store.setFrozenBy(id, null);
      else if (above || now().frozenBy !== "above") this.#store.setFrozenBy(id, above ? "above" : "holder");
      return true;
    });
    if (!usable) {
      // The person was removed while we were waiting.
      await this.#d.loads.freezeLeavers();
      throw new Refused("This person is being removed.");
    }
    return { frozen };
  }

  /** Card details, codes or a wallet link. Only for the person in the seat, after a fresh signature. */
  async secret(what: "reveal" | "codes" | "walletLink", org: Address, seat: number, wallet: Address) {
    const s = await standing(this.#d, org, seat, wallet);
    if (!s.self) throw new Refused("Only the person in this seat can see this.", 403);
    const row = this.#current(org, s);
    if (!row) throw new Refused("There is no card in this seat.", 404);
    if (what === "codes") return { codes: await this.#vibed.codes(row.id) };
    return this.#vibed[what](row.id);
  }

  /** Confirms that this wallet holds a working seat now. Says nothing about who the person is. */
  async identity(org: Address, seat: number, wallet: Address) {
    const s = await standing(this.#d, org, seat, wallet);
    const { holderSeq } = s.path[0]!;
    return { holds: s.self && s.path.every((p) => p.active) && !this.#store.removing(org, seat, holderSeq), holderSeq };
  }

  /**
   * Stops loads for the person in the seat and freezes their cards, before the seat is emptied on chain.
   * Only cards in seats that the remover is above. Placing a wallet needs no consent, so otherwise anyone
   * could seat a stranger's wallet, remove it, and freeze a card they have no say over.
   */
  async remove(org: Address, seat: number, wallet: Address) {
    const s = await standing(this.#d, org, seat, wallet);
    if (!isAbove(s)) throw new Refused(NOT_YOURS, 403);
    const { holder, holderSeq } = s.path[0]!;
    if (holder === EMPTY) throw new Refused("Nobody is in this seat.");
    const mine: string[] = [];
    for (const card of this.#store.cards({ org, holder })) {
      if (card.seat === seat || isAbove(await standing(this.#d, org, card.seat, wallet))) mine.push(card.id);
    }
    this.#store.startRemoval(org, seat, holderSeq, mine);
    await this.#d.loads.freezeLeavers();
    return this.removal(org, seat, wallet);
  }

  /** Every card of the person being removed. "frozen: false" on a card means that it still works. */
  async removal(org: Address, seat: number, wallet: Address) {
    const s = await standing(this.#d, org, seat, wallet);
    if (!isAbove(s)) throw new Refused(NOT_YOURS, 403);
    // Once the seat is empty, the person is the one who last had a card here.
    const holders = new Set(this.#store.cards({ org, seat }).filter((c) => c.left).map((c) => c.holder));
    if (this.#store.removing(org, seat, s.path[0]!.holderSeq)) holders.add(s.path[0]!.holder);
    const rows = [...holders].flatMap((holder) => this.#store.cards({ org, holder }));
    const cards = [];
    for (const row of rows) {
      const reach = row.seat === seat || isAbove(await standing(this.#d, org, row.seat, wallet));
      if (!reach) {
        cards.push({ id: row.id, seat: row.seat, outOfReach: true });
        continue;
      }
      const card = await this.#vibed.card(row.id).catch(() => null);
      cards.push({
        id: row.id, seat: row.seat, outOfReach: false, last4: card?.last4 ?? null, frozen: card?.frozen === true,
        balance: card?.balance == null ? null : fromBase(card.balance),
      });
    }
    return { cards };
  }
}
