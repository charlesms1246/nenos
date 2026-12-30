import { randomBytes } from "node:crypto";
import { getPublicKeyFromAddress, signatureBytes, verifySignature, type Address } from "@solana/kit";
import type { Seat } from "@nenos/client";
import type { Chain } from "./chain.ts";
import { Refused } from "./loads.ts";
import type { Store } from "./store.ts";

export const EMPTY = "11111111111111111111111111111111" as Address;
const MINUTE = 60_000;
const SESSION = 12 * 60 * MINUTE;
const MAX_WAITING = 10_000;

/** A map whose entries disappear after a while. */
export class Expiring<T> {
  #map = new Map<string, { value: T; until: number }>();
  #now: () => number;
  #life: number;
  constructor(life: number, now: () => number) {
    this.#life = life;
    this.#now = now;
  }
  set(key: string, value: T): number {
    // Entries are in order of age, because all live equally long.
    for (const [k, e] of this.#map) {
      if (e.until > this.#now()) break;
      this.#map.delete(k);
    }
    if (this.#map.size >= MAX_WAITING) throw new Refused("Too many requests. Try again in a few minutes.", 429);
    const until = this.#now() + this.#life;
    this.#map.set(key, { value, until });
    return until;
  }
  get(key: string): T | undefined {
    const e = this.#map.get(key);
    return e && e.until > this.#now() ? e.value : undefined;
  }
  take(key: string): T | undefined {
    const value = this.get(key);
    this.#map.delete(key);
    return value;
  }
}

/**
 * Sign-in and fresh confirmations. The wallet signs a message that we wrote, and each message works once.
 * shortcut: kept in memory, so a restart signs everyone out. Move to the store when there is more than one process.
 */
export class Access {
  #site: string;
  #asked: Expiring<{ wallet: Address; purpose: string }>;
  #sessions: Expiring<Address>;

  constructor(site: string, now: () => number = Date.now) {
    this.#site = site;
    this.#asked = new Expiring(5 * MINUTE, now);
    this.#sessions = new Expiring(SESSION, now);
  }

  ask(wallet: Address, purpose: string, words: string): string {
    const message = [
      `${this.#site} asks you to ${words}.`, "", `Wallet: ${wallet}`,
      "This signature moves no money. It works once, for 5 minutes.", `Code: ${randomBytes(16).toString("hex")}`,
    ].join("\n");
    this.#asked.set(message, { wallet, purpose });
    return message;
  }

  /** The wallet that signed the message, if we wrote it for this purpose. */
  async confirm(message: string, signature: Uint8Array, purpose: string): Promise<Address> {
    const asked = this.#asked.take(message);
    const refuse = () => new Refused("This confirmation is wrong or too old. Try again.", 401);
    if (!asked || asked.purpose !== purpose || signature.length !== 64) throw refuse();
    const key = await getPublicKeyFromAddress(asked.wallet);
    if (!(await verifySignature(key, signatureBytes(signature), new TextEncoder().encode(message)))) throw refuse();
    return asked.wallet;
  }

  open(wallet: Address) {
    const token = randomBytes(32).toString("base64url");
    return { token, wallet, expiresAt: this.#sessions.set(token, wallet) };
  }

  wallet(token: string): Address {
    const wallet = this.#sessions.get(token);
    if (!wallet) throw new Refused("Please sign in again.", 401);
    return wallet;
  }

  close(token: string) {
    this.#sessions.take(token);
  }
}

export interface Standing {
  path: Seat[];
  owner: boolean;
  /** This wallet holds the seat itself. */
  self: boolean;
  /** Nearest place above the seat where this wallet may manage, or -1. */
  above: number;
}

/** The program's rule, which also needs the branch to be open. We add that a person being removed no longer counts. */
export const manages = (store: Store, org: Address, path: Seat[], i: number, wallet: Address) =>
  path[i]!.holder === wallet && path[i]!.canManage && path.slice(i).every((a) => a.active) &&
  !store.removing(org, path[i]!.seatId, path[i]!.holderSeq);

/** What a wallet is to a seat, read from the chain. */
export async function standing({ chain, store }: { chain: Chain; store: Store }, org: Address, seat: number, wallet: Address): Promise<Standing> {
  const o = await chain.org(org);
  if (!o || seat >= o.nextSeat) throw new Refused("There is no such seat.", 404);
  const path = await chain.seatPath(org, seat);
  return {
    path,
    owner: o.owner === wallet,
    self: path[0]!.holder === wallet,
    above: path.findIndex((s, i) => i > 0 && manages(store, org, path, i, wallet)),
  };
}

export const isAbove = (s: Standing) => s.owner || s.above > 0;
