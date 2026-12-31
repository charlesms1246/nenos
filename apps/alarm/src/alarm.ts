import { DatabaseSync } from "node:sqlite";
import type { LoadRecord } from "@nenos/client";
import type { Match } from "./relay.ts";

const MINUTE = 60_000;
/** Longer than any normal load, and longer than Vibed may still cancel a new card. */
const SETTLED = 90 * MINUTE;
/** One failed request is nothing. This many rounds in a row is. */
const FAILURES = 3;
const FAILED = ["failed", "underpaid", "expired"];

export interface Watch {
  /** Every open load record on chain. */
  records(): Promise<LoadRecord[]>;
  match(payAddress: string): Promise<Match | null>;
  /** What we can pay failed loads back with: the card service's own USDC and our balance at Vibed. */
  cover(): Promise<bigint>;
  /** Things that should never change unnoticed: who may sign, who may upgrade, the program itself. */
  settings(): Promise<Record<string, string>>;
  /** Called in every round for as long as the problem is there, so a message that got lost is sent again. */
  page(text: string): void;
  /** Worth knowing, not alarming. */
  note(text: string): void;
  now?: () => number;
}

const usd = (base: bigint) => `$${(Number(base) / 1e6).toFixed(2)}`;
const placeOf = (r: LoadRecord) => `${r.org} ${r.seatId}.${r.holderSeq}`;

/** Compares the chain with Vibed. It only reports: by the time it does, the money has moved. */
export class Alarm {
  #w: Watch;
  #db: DatabaseSync;
  #now: () => number;
  #failures = new Map<string, number>();

  constructor(watch: Watch, file: string) {
    this.#w = watch;
    this.#now = watch.now ?? Date.now;
    this.#db = new DatabaseSync(file, { timeout: 5000 }); // someone may be accepting a card at this moment
    this.#db.exec(`
      create table if not exists load (pay_address text not null, created_at integer not null, done integer not null default 0, primary key (pay_address, created_at)) strict;
      create table if not exists card_order (place text primary key, pay_address text not null, card text) strict;
      create table if not exists odd_card (card text not null, place text not null, accepted integer not null default 0, primary key (card, place)) strict;
      create table if not exists reported (pay_address text not null, created_at integer not null, primary key (pay_address, created_at)) strict;
      create table if not exists setting (name text primary key, value text not null) strict;
    `);
  }

  /** True when everything could be checked. */
  async round(): Promise<boolean> {
    const failed = new Set<string>();
    const attempt = async <T>(what: string, fn: () => Promise<T>): Promise<T | undefined> => {
      try {
        return await fn();
      } catch (e) {
        failed.add(what);
        const times = (this.#failures.get(what) ?? 0) + 1;
        this.#failures.set(what, times);
        if (times >= FAILURES) this.#w.page(`Cannot check ${what}: ${(e as Error).message}`);
        return undefined;
      }
    };

    await attempt("the program's settings", () => this.#settings());
    const open = ((await attempt("the list of loads", () => this.#w.records())) ?? []).filter((r) => !this.#isDone(r));
    const loads: { r: LoadRecord; m: Match | null }[] = [];
    for (const r of open) {
      const m = await attempt(`the load to ${r.payAddress}`, () => this.#w.match(r.payAddress));
      if (m !== undefined) loads.push({ r, m });
    }
    // Orders first, oldest first: a card must be known before its top-ups are judged.
    const rank = (l: (typeof loads)[number]) => (l.m?.kind === "card" ? 0 : 1);
    loads.sort((a, b) => rank(a) - rank(b) || Number(a.r.createdAt - b.r.createdAt));
    for (const { r, m } of loads) await attempt(`the load to ${r.payAddress}`, async () => this.#load(r, m));

    const owed = loads.filter(({ m }) => m && FAILED.includes(m.status)).reduce((sum, { r }) => sum + r.amountLeft, 0n);
    if (owed) {
      const cover = await attempt("what we can pay back with", () => this.#w.cover());
      if (cover !== undefined && cover < owed) this.#w.page(`We owe ${usd(owed)} for failed loads and our float and Vibed balance cover only ${usd(cover)}. Refill the float`);
    }

    for (const what of this.#failures.keys()) if (!failed.has(what)) this.#failures.delete(what);
    return failed.size === 0;
  }

  /** Makes the present settings the right ones, after a person has checked a change. */
  accept() {
    this.#db.exec("delete from setting");
  }

  /** A person has checked that this card belongs to this seat, written as in the alarm: the company, then seat and person, such as "2.1". */
  acceptCard(card: string, org: string, seat: string) {
    const { changes } = this.#db.prepare("update odd_card set accepted = 1 where card = ? and place = ?").run(card, `${org} ${seat}`);
    if (!changes) throw new Error(`no problem was reported for card ${card} with seat ${seat} of ${org}`);
  }

  /** A person has dealt with every problem of the loads to this address. A later load to it is reported again. */
  acceptLoad(payAddress: string) {
    const { changes } = this.#db.prepare("update load set done = 1 where pay_address = ? and created_at in (select created_at from reported where pay_address = load.pay_address)").run(payAddress);
    if (!changes) throw new Error(`no problem was reported for a load to ${payAddress}`);
  }

  async #settings() {
    for (const [name, value] of Object.entries(await this.#w.settings())) {
      const right = this.#db.prepare("select value from setting where name = ?").get(name)?.value;
      if (right === undefined) {
        this.#w.note(`Watching ${name}: ${value}`);
        this.#db.prepare("insert into setting values (?, ?)").run(name, value);
      } else if (right !== value) this.#w.page(`${name} changed from ${right} to ${value}`);
    }
  }

  #isDone = (r: LoadRecord) =>
    this.#db.prepare("select done from load where pay_address = ? and created_at = ?").get(r.payAddress, r.createdAt)?.done === 1;

  #load(r: LoadRecord, m: Match | null) {
    const problems = m ? [...this.#where(r, m), ...this.#howMuch(r, m)] : ["NOT A VIBED PAYMENT"];
    this.#db.prepare("insert or ignore into load (pay_address, created_at) values (?, ?)").run(r.payAddress, r.createdAt);
    const { n } = this.#db.prepare("select count(*) as n from load where pay_address = ? and created_at < ?").get(r.payAddress, r.createdAt)!;
    if (n) problems.push("This address was paid before");

    const age = this.#now() - Number(r.createdAt) * 1000;
    let settled = false;
    if (m && FAILED.includes(m.status)) {
      settled = r.amountLeft === 0n;
      if (!settled && age > SETTLED) problems.push(`Owed and not returned, the payment is ${m.status}`);
    } else if (m) {
      // Vibed can still cancel a new card for a while after "completed".
      settled = m.status === "completed" && age > SETTLED;
      if (m.status !== "completed" && age > SETTLED) problems.push(`Still ${m.status} at Vibed`);
    }

    if (problems.length) {
      this.#db.prepare("insert or ignore into reported values (?, ?)").run(r.payAddress, r.createdAt);
      this.#w.page(`${problems.join(". ")}: ${usd(r.amountLeft)} from seat ${r.seatId}.${r.holderSeq} of ${r.org} to ${r.payAddress}${m ? `, payment ${m.id}` : ""}`);
    } else if (settled) {
      this.#db.prepare("update load set done = 1 where pay_address = ? and created_at = ?").run(r.payAddress, r.createdAt);
    }
  }

  /** Did the money go to the card of the person whose seat was charged? A thief could load their own card. */
  #where(r: LoadRecord, m: Match): string[] {
    const place = placeOf(r);
    if (m.kind === "card") {
      if (FAILED.includes(m.status)) {
        this.#db.prepare("delete from card_order where pay_address = ?").run(r.payAddress);
        return [];
      }
      this.#db.prepare("insert or ignore into card_order (place, pay_address) values (?, ?)").run(place, r.payAddress);
      const order = this.#db.prepare("select pay_address, card from card_order where place = ?").get(place)!;
      if (order.pay_address !== r.payAddress) return this.#isAccepted(m.cardId, place) ? [] : ["SECOND CARD for this person. Expected only if Vibed retired the first"];
      if (m.cardId && order.card === null) {
        this.#db.prepare("update card_order set card = ? where place = ?").run(m.cardId, place);
        this.#w.note(`New card ${m.cardId} for seat ${r.seatId}.${r.holderSeq} of ${r.org}. Someone above should know about it`);
      }
      return [];
    }
    // Only an order says whose card it is. A top-up never does.
    const owner = m.cardId && this.#db.prepare("select place from card_order where card = ?").get(m.cardId)?.place;
    if (!owner && this.#isAccepted(m.cardId, place)) return [];
    if (!owner) return [`UNKNOWN CARD ${m.cardId}`];
    return owner === place ? [] : [`WRONG CARD ${m.cardId}, which belongs to ${owner}`];
  }

  /** Remembers the card and the seat it was reported for, so that a person can accept exactly that. */
  #isAccepted(card: string | null, place: string): boolean {
    if (!card) return false;
    this.#db.prepare("insert or ignore into odd_card (card, place) values (?, ?)").run(card, place);
    return this.#db.prepare("select 1 from odd_card where card = ? and place = ? and accepted = 1").get(card, place) !== undefined;
  }

  #howMuch(r: LoadRecord, m: Match): string[] {
    return m.payAmount === null || r.amountLeft > BigInt(m.payAmount) ? ["Paid more than Vibed asked for"] : [];
  }
}
