import { DatabaseSync } from "node:sqlite";
import type { LoadRecord } from "@nenos/client";
import type { Match } from "./relay.ts";

const MINUTE = 60_000;
/** Longer than any normal load, and longer than Vibed may still cancel a new card. */
const SETTLED = 90 * MINUTE;

export interface Watch {
  /** Every open load record on chain. */
  records(): Promise<LoadRecord[]>;
  match(payAddress: string): Promise<Match | null>;
  /** Things that should never change unnoticed: who may sign, who may upgrade, the program itself. */
  settings(): Promise<Record<string, string>>;
  page(text: string): void;
  /** Worth knowing, not alarming. */
  note(text: string): void;
  now?: () => number;
}

const usd = (base: bigint) => `$${(Number(base) / 1e6).toFixed(2)}`;

/** Compares the chain with Vibed. It only reports: by the time it does, the money has moved. */
export class Alarm {
  #w: Watch;
  #db: DatabaseSync;
  #now: () => number;

  constructor(watch: Watch, file: string) {
    this.#w = watch;
    this.#now = watch.now ?? Date.now;
    this.#db = new DatabaseSync(file);
    this.#db.exec(`
      create table if not exists done (pay_address text primary key) strict;
      create table if not exists card (id text primary key, place text not null) strict;
      create table if not exists setting (name text primary key, value text not null) strict;
    `);
  }

  async round(): Promise<void> {
    await this.#try("the program's settings", () => this.#settings());
    await this.#try("the list of loads", async () => {
      for (const r of await this.#w.records()) {
        if (this.#db.prepare("select 1 from done where pay_address = ?").get(r.payAddress)) continue;
        await this.#try(`the load to ${r.payAddress}`, () => this.#load(r));
      }
    });
  }

  /** Not being able to look is itself a reason to call someone. */
  async #try(what: string, fn: () => Promise<void>) {
    try {
      await fn();
    } catch (e) {
      this.#w.page(`Cannot check ${what}: ${(e as Error).message}`);
    }
  }

  async #settings() {
    for (const [name, value] of Object.entries(await this.#w.settings())) {
      const old = this.#db.prepare("select value from setting where name = ?").get(name)?.value;
      if (old === value) continue;
      if (old === undefined) this.#w.note(`Watching ${name}: ${value}`);
      else this.#w.page(`${name} changed from ${old} to ${value}`);
      this.#db.prepare("insert or replace into setting values (?, ?)").run(name, value);
    }
  }

  async #load(r: LoadRecord) {
    const { page, note } = this.#w;
    const who = `seat ${r.seatId}.${r.holderSeq} of ${r.org}`;
    const what = `${usd(r.amountLeft)} from ${who} to ${r.payAddress}`;
    const age = this.#now() - Number(r.createdAt) * 1000;

    const m = await this.#w.match(r.payAddress);
    if (!m) return page(`NOT A VIBED PAYMENT: ${what}`);
    if (m.payAmount === null || r.amountLeft > BigInt(m.payAmount)) page(`Paid more than Vibed asked for: ${what}, payment ${m.id}`);

    if (m.cardId) {
      const place = `${r.org} ${r.seatId}.${r.holderSeq}`;
      const known = this.#db.prepare("select place from card where id = ?").get(m.cardId)?.place;
      if (known === undefined) {
        // A first order has nothing to be compared with. A top-up of a card we never saw does not happen normally.
        if (m.kind === "card") note(`New card ${m.cardId} for ${who}. Someone above should know about it`);
        else page(`Top-up of an unknown card ${m.cardId}: ${what}`);
        this.#db.prepare("insert into card values (?, ?)").run(m.cardId, place);
      } else if (known !== place) {
        page(`WRONG CARD: ${what} went to card ${m.cardId}, which belongs to ${known}`);
      }
    }

    if (m.status === "completed") {
      // Vibed can still cancel a new card for a while after this.
      if (age > SETTLED) this.#db.prepare("insert into done values (?)").run(r.payAddress);
    } else if (["failed", "underpaid", "expired"].includes(m.status)) {
      if (r.amountLeft === 0n) this.#db.prepare("insert into done values (?)").run(r.payAddress);
      else if (age > SETTLED) page(`Owed and not returned: ${what}, payment ${m.id} is ${m.status}`);
    } else if (age > SETTLED) {
      page(`Still ${m.status} at Vibed: ${what}, payment ${m.id}`);
    }
  }
}
