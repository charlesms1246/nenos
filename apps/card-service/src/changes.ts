import { randomBytes, randomUUID } from "node:crypto";
import { createNoopSigner, type Address, type Instruction, type TransactionPartialSigner } from "@solana/kit";
import { createSeat, findOrgPda, getCreateOrgInstructionAsync, MAX_LEVELS, moveSeat, setHolder, setTerms } from "@nenos/client";
import { EMPTY, isAbove, manages, standing, type Standing } from "./access.ts";
import { buildTx, coSign, isUnsure, type Chain } from "./chain.ts";
import { Expiring, Quota, Refused } from "./limits.ts";
import type { Store } from "./store.ts";

const DAY = 24 * 60 * 60_000;
/** We pay the fees and rent, so nobody gets to do this without end. */
const CHANGES = 100;
/** For a whole company, because an owner can seat any number of wallets. The last part is for the owner alone. */
const COMPANY_CHANGES = 300;
const FOR_OWNER = 50;
const NEW_COMPANIES = 3;
const ALL_NEW_COMPANIES = 50;
const LATER = "Too many changes today. Try again tomorrow.";

export type Change =
  | { kind: "createOrg"; limit: bigint; signMax: bigint; holder: Address | null }
  | { kind: "createSeat"; org: Address; parent: number; limit: bigint; signMax: bigint; canManage: boolean }
  | { kind: "setHolder"; org: Address; seat: number; holder: Address | null; until: bigint | null }
  | { kind: "setTerms"; org: Address; seat: number; limit: bigint | null; signMax: bigint | null; canManage: boolean | null; active: boolean | null; until: bigint | null }
  | { kind: "moveSeat"; org: Address; seat: number; newParent: number };

const ids = (s: Standing) => s.path.map((p) => p.seatId);

/** Changes to the tree. We build and pay for them, and a person signs them. The program decides if they are allowed. */
export class Changes {
  #d: { store: Store; chain: Chain; signer: TransactionPartialSigner; mint: Address };
  #waiting: Expiring<{ tx: Uint8Array; wallet: Address; change: Change }>;
  #used: Quota;

  constructor(deps: { store: Store; chain: Chain; signer: TransactionPartialSigner; mint: Address; now?: () => number }) {
    this.#d = deps;
    const now = deps.now ?? Date.now;
    this.#waiting = new Expiring(5 * 60_000, 20, now);
    this.#used = new Quota(DAY, now);
  }

  async prepare(change: Change, wallet: Address): Promise<{ id: string; tx: Uint8Array; org: Address }> {
    const { chain, signer } = this.#d;
    if ("holder" in change && change.holder === signer.address) throw new Refused("This wallet cannot hold a seat.", 400);
    if ("seat" in change && change.seat === 0) throw new Refused("Only the owner's tool can change seat 0.", 403);
    const { org, instruction } = await this.#build(change, wallet);
    const tx = buildTx(signer.address, await chain.lifetime(), [instruction]);
    const id = randomUUID();
    this.#waiting.set(id, { tx, wallet, change }, wallet);
    return { id, tx, org };
  }

  async submit(id: string, wallet: Address, returned: Uint8Array): Promise<{ signature: string }> {
    const waiting = this.#waiting.get(id);
    if (!waiting || waiting.wallet !== wallet) throw new Refused("This change is too old. Start again.", 404);
    let signed;
    try {
      signed = await coSign(waiting.tx, returned, wallet, this.#d.signer);
    } catch (e) {
      throw new Refused(`Not sent: ${(e as Error).message}.`, 400);
    }
    const { change } = waiting;
    if (change.kind === "createOrg") {
      this.#used.take(wallet, NEW_COMPANIES, LATER);
      this.#used.take("all", ALL_NEW_COMPANIES, "No more new companies today. Try again tomorrow.");
    } else {
      // Their place in the tree may have changed since this was prepared.
      await this.#build(change, wallet);
      const stops = (change.kind === "setHolder" && change.holder === null) || (change.kind === "setTerms" && change.active === false);
      // Taking someone out or closing a branch is never held back.
      if (!stops) {
        const owner = (await this.#d.chain.org(change.org))!.owner === wallet;
        this.#used.take(`${change.org} ${wallet}`, CHANGES, LATER);
        this.#used.take(change.org, COMPANY_CHANGES - (owner ? 0 : FOR_OWNER), LATER);
      }
    }
    try {
      await this.#d.chain.send(signed.tx);
    } catch (e) {
      // Without an answer it may still land. The caller watches the signature either way.
      if (!isUnsure(e)) throw new Refused("Solana refused this change. Reload the page and try again.");
    }
    this.#waiting.delete(id);
    return { signature: signed.signature };
  }

  async #build(change: Change, wallet: Address): Promise<{ org: Address; instruction: Instruction }> {
    const { chain, signer, mint } = this.#d;
    const human = createNoopSigner(wallet);
    const payer = createNoopSigner(signer.address);
    if (change.kind === "createOrg") {
      const orgId = randomBytes(8).readBigUInt64LE();
      const [org] = await findOrgPda({ orgId });
      const { limit, signMax } = change;
      return { org, instruction: await getCreateOrgInstructionAsync({ owner: human, payer, mint, orgId, limit, signMax, holder: change.holder ?? EMPTY }) };
    }

    const { org } = change;
    if (change.kind === "createSeat") {
      const s = await standing(this.#d, org, change.parent, wallet);
      const place = this.#placeIn(org, s, wallet);
      const { limit, signMax, canManage } = change;
      const { nextSeat } = (await chain.org(org))!;
      return { org, instruction: await createSeat({ authority: human, payer, org, seatId: nextSeat, parentPath: ids(s), limit, signMax, canManage, signerIndex: place }) };
    }

    const s = await standing(this.#d, org, change.seat, wallet);
    if (!isAbove(s)) throw new Refused("Only someone above this seat can change it.", 403);
    if (change.kind === "moveSeat") {
      const to = await standing(this.#d, org, change.newParent, wallet);
      if (to.path.some((p) => p.seatId === change.seat)) throw new Refused("A seat cannot move below itself.");
      // The program looks at the new place only. Seats below the limit of levels could never load again.
      const seats = await this.#d.chain.seats(org);
      const levels = (id: number): number => 1 + Math.max(0, ...seats.filter((x) => x.seatId !== 0 && x.parent === id).map((x) => levels(x.seatId)));
      if (to.path.length + levels(change.seat) > MAX_LEVELS) throw new Refused(`The team below this seat would end up more than ${MAX_LEVELS} levels deep.`);
      const now = ids(s).slice(1);
      const place = this.#placeIn(org, to, wallet, (id) => now.includes(id));
      return { org, instruction: await moveSeat({ authority: human, org, seatId: change.seat, newParentPath: ids(to), above: s.owner ? [] : ids(s).slice(1), signerIndex: place }) };
    }

    const target = { authority: human, org, seatId: change.seat, above: s.owner ? [] : ids(s).slice(1), signerIndex: s.owner ? 0 : s.above - 1 };
    if (change.kind === "setHolder") return { org, instruction: await setHolder({ ...target, holder: change.holder ?? EMPTY, until: change.until ?? 0n }) };
    const { limit, signMax, canManage, active, until } = change;
    if (until !== null && s.path[0]!.holder === EMPTY) throw new Refused("Nobody is in this seat now.");
    if ([limit, signMax, canManage, active, until].every((v) => v === null)) throw new Refused("Nothing was changed.", 400);
    return { org, instruction: await setTerms({ ...target, limit, signMax, canManage, active, until }) };
  }

  /** The place in a parent's path from which this wallet may put a seat under it. */
  #placeIn(org: Address, parent: Standing, wallet: Address, allowed = (_seat: number) => true): number {
    const { path, owner } = parent;
    if (path.some((s) => !s.active)) throw new Refused("This branch is closed.");
    if (!path[0]!.canManage) throw new Refused("The seat above must be allowed to manage.");
    if (path.length >= MAX_LEVELS) throw new Refused(`A company can be at most ${MAX_LEVELS} levels deep.`);
    if (owner) return 0;
    const place = path.findIndex((p, i) => allowed(p.seatId) && manages(this.#d.store, org, path, i, wallet));
    if (place < 0) throw new Refused("You are not above this place.", 403);
    return place;
  }
}
