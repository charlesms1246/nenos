import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { getPublicKeyFromAddress, signatureBytes, verifySignature, type Address } from "@solana/kit";
import type { Seat } from "@nenos/client";
import type { Chain } from "./chain.ts";
import { Expiring, Refused } from "./limits.ts";
import type { Store } from "./store.ts";

export const EMPTY = "11111111111111111111111111111111" as Address;
const MINUTE = 60_000;
const SESSION = 12 * 60 * MINUTE;
const VALID = 5 * MINUTE;

/**
 * Sign-in and fresh confirmations. The wallet signs a message that we wrote, and each message works once.
 * Unsigned messages are not remembered: a seal shows that we wrote them, so nobody can fill a list by asking.
 * shortcut: kept in memory, so a restart signs everyone out. Move to the store when there is more than one process.
 */
export class Access {
  #site: string;
  #address: string;
  #now: () => number;
  #key = randomBytes(32);
  #used = new Map<string, number>();
  #sessions: Expiring<Address>;

  constructor(site: string, address: string, now: () => number = Date.now) {
    this.#site = site;
    this.#address = new URL(address).origin; // never more than one line, so it cannot add a line that confirm() reads
    if (!/^https?:/.test(this.#address)) throw new Error("SITE_ADDRESS must be an address such as https://demo.example.org");
    this.#now = now;
    this.#sessions = new Expiring(SESSION, 5, now);
  }

  #seal = (text: string, purpose: string) => createHmac("sha256", this.#key).update(JSON.stringify([purpose, text])).digest("hex");

  ask(wallet: Address, purpose: string, words: string): string {
    const text = [
      `${this.#site} asks you to ${words}.`, `Sign this only on ${this.#address}.`, "", `Wallet: ${wallet}`, "This signature moves no money. It works once.",
      `Valid until: ${new Date(this.#now() + VALID).toISOString()}`, `Code: ${randomBytes(16).toString("hex")}`,
    ].join("\n");
    return `${text}-${this.#seal(text, purpose)}`;
  }

  /** The wallet that signed the message, if we wrote it for this purpose. */
  async confirm(message: string, signature: Uint8Array, purpose: string): Promise<Address> {
    const refuse = () => new Refused("This confirmation is wrong or too old. Try again.", 401);
    const text = message.slice(0, -65);
    const [seal, given] = [Buffer.from(this.#seal(text, purpose)), Buffer.from(message.slice(-64))];
    if (message.at(-65) !== "-" || seal.length !== given.length || !timingSafeEqual(seal, given) || signature.length !== 64) throw refuse();
    // We wrote every line, so they can be read back.
    const wallet = /^Wallet: (.+)$/m.exec(text)![1] as Address;
    const until = Date.parse(/^Valid until: (.+)$/m.exec(text)![1]!);
    if (until <= this.#now()) throw refuse();
    const key = await getPublicKeyFromAddress(wallet);
    if (!(await verifySignature(key, signatureBytes(signature), new TextEncoder().encode(message)))) throw refuse();
    for (const [old, end] of this.#used) if (end <= this.#now()) this.#used.delete(old);
    if (this.#used.has(message)) throw refuse();
    this.#used.set(message, until);
    return wallet;
  }

  open(wallet: Address) {
    const token = randomBytes(32).toString("base64url");
    return { token, wallet, expiresAt: this.#sessions.set(token, wallet, wallet) };
  }

  wallet(token: string): Address {
    const wallet = this.#sessions.get(token);
    if (!wallet) throw new Refused("Please sign in again.", 401);
    return wallet;
  }

  close(token: string) {
    this.#sessions.delete(token);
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
