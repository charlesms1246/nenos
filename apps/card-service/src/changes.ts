import { randomBytes, randomUUID } from "node:crypto";
import { createNoopSigner, type Address, type Instruction, type TransactionPartialSigner } from "@solana/kit";
import { createSeat, findOrgPda, getCreateOrgInstructionAsync, moveSeat, setHolder, setTerms } from "@nenos/client";
import { EMPTY, Expiring, isAbove, manages, standing, type Standing } from "./access.ts";
import { buildTx, coSign, type Chain } from "./chain.ts";
import { Refused } from "./loads.ts";
import type { Store } from "./store.ts";

const DAY = 24 * 60 * 60_000;
const MAX_LEVELS = 8;
/** We pay the fees and rent, so nobody gets to do this without end. */
const CHANGES_PER_ORG = 300;
const NEW_ORGS = 50;

export type Change =
  | { kind: "createOrg"; limit: bigint; signMax: bigint; holder: Address | null }
  | { kind: "createSeat"; org: Address; parent: number; limit: bigint; signMax: bigint; canManage: boolean }
  | { kind: "setHolder"; org: Address; seat: number; holder: Address | null }
  | { kind: "setTerms"; org: Address; seat: number; limit: bigint | null; signMax: bigint | null; canManage: boolean | null; active: boolean | null }
  | { kind: "moveSeat"; org: Address; seat: number; newParent: number };

const ids = (s: Standing) => s.path.map((p) => p.seatId);

/** Changes to the tree. We build and pay for them, and a person signs them. The program decides if they are allowed. */
export class Changes {
  #d: { store: Store; chain: Chain; signer: TransactionPartialSigner; mint: Address };
  #waiting: Expiring<{ tx: Uint8Array; wallet: Address }>;
  #used = new Map<string, { day: number; count: number }>();
  #now: () => number;

  constructor(deps: { store: Store; chain: Chain; signer: TransactionPartialSigner; mint: Address; now?: () => number }) {
    this.#d = deps;
    this.#now = deps.now ?? Date.now;
    this.#waiting = new Expiring(5 * 60_000, this.#now);
  }

  async prepare(change: Change, wallet: Address): Promise<{ id: string; tx: Uint8Array; org: Address }> {
    const { chain, signer } = this.#d;
    if ("holder" in change && change.holder === signer.address) throw new Refused("This wallet cannot hold a seat.", 400);
    if ("seat" in change && change.seat === 0) throw new Refused("Only the owner's tool can change seat 0.", 403);
    const { org, instruction } = await this.#build(change, wallet);
    // Emptying a seat is never held back.
    if (!(change.kind === "setHolder" && change.holder === null)) {
      if (change.kind === "createOrg") this.#count("new organisations", NEW_ORGS);
      else this.#count(org, CHANGES_PER_ORG);
    }
    const tx = buildTx(signer.address, await chain.lifetime(), [instruction]);
    const id = randomUUID();
    this.#waiting.set(id, { tx, wallet });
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
    try {
      await this.#d.chain.send(signed.tx);
    } catch {
      throw new Refused("Solana refused this change. Reload the page and try again.");
    }
    this.#waiting.take(id);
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
      const place = this.#placeIn(org, to, wallet);
      if (to.path.some((p) => p.seatId === change.seat)) throw new Refused("A seat cannot move below itself.");
      if (!s.owner && !ids(s).slice(1).includes(to.path[place]!.seatId)) throw new Refused("You must be above both places.", 403);
      return { org, instruction: await moveSeat({ authority: human, org, seatId: change.seat, newParentPath: ids(to), above: s.owner ? [] : ids(s).slice(1), signerIndex: place }) };
    }

    const target = { authority: human, org, seatId: change.seat, above: s.owner ? [] : ids(s).slice(1), signerIndex: s.owner ? 0 : s.above - 1 };
    if (change.kind === "setHolder") return { org, instruction: await setHolder({ ...target, holder: change.holder ?? EMPTY }) };
    const { limit, signMax, canManage, active } = change;
    if ([limit, signMax, canManage, active].every((v) => v === null)) throw new Refused("Nothing was changed.", 400);
    return { org, instruction: await setTerms({ ...target, limit, signMax, canManage, active }) };
  }

  /** The place in a parent's path from which this wallet may put a seat under it. */
  #placeIn(org: Address, parent: Standing, wallet: Address): number {
    const { path, owner } = parent;
    if (path.some((s) => !s.active)) throw new Refused("This branch is closed.");
    if (!path[0]!.canManage) throw new Refused("The seat above must be allowed to manage.");
    if (path.length >= MAX_LEVELS) throw new Refused(`A company can be at most ${MAX_LEVELS} levels deep.`);
    if (owner) return 0;
    const place = path.findIndex((_, i) => manages(this.#d.store, org, path, i, wallet));
    if (place < 0) throw new Refused("You are not above this seat.", 403);
    return place;
  }

  #count(key: string, max: number) {
    const day = Math.floor(this.#now() / DAY);
    const used = this.#used.get(key);
    const count = used?.day === day ? used.count + 1 : 1;
    if (count > max) throw new Refused("Too many changes today. Try again tomorrow.", 429);
    this.#used.set(key, { day, count });
  }
}
