import { DatabaseSync } from "node:sqlite";

export type RequestState =
  | "quoted"      // Vibed payment exists, nothing signed by us
  | "sent"        // we co-signed and saved the transaction; it may or may not have landed
  | "landed"      // finalized on Solana
  | "switching"   // Vibed says completed, but this new standard card can still be cancelled and refunded
  | "completed"   // the money is on a working card
  | "owed"        // money sits with us and must go back to the vault
  | "returned"
  | "dropped";    // never paid, and we will never sign for it

export interface LoadRequest {
  id: string;
  org: string;
  seat: number;
  holder: string;
  holderSeq: number;
  signerSeat: number;
  kind: "topup" | "card";
  cardType: "standard" | "online";
  onCard: bigint;
  total: bigint;
  paymentId: string | null;
  payAddress: string | null;
  cardId: string | null;
  state: RequestState;
  tx: Uint8Array | null;
  /** The transaction can no longer land once the chain is past this height. */
  lastValidHeight: bigint | null;
  signature: string | null;
  createdAt: number;
  /** The load record on chain has been closed. Nothing is left to do. */
  recordClosed: boolean;
}

const COLUMNS: Record<keyof LoadRequest, string> = {
  id: "id", org: "org", seat: "seat", holder: "holder", holderSeq: "holder_seq", signerSeat: "signer_seat",
  kind: "kind", cardType: "card_type", onCard: "on_card", total: "total", paymentId: "payment_id",
  payAddress: "pay_address", cardId: "card_id", state: "state", tx: "tx", lastValidHeight: "last_valid_height",
  signature: "signature", createdAt: "created_at", recordClosed: "record_closed",
};

export interface CardRow {
  id: string;
  org: string;
  seat: number;
  holderSeq: number;
  holder: string;
  type: "standard" | "online";
  frozenBy: string | null;
  /** The holder has left or Vibed retired the card. It is never unfrozen or loaded again. */
  left: boolean;
}

const toSql = (v: LoadRequest[keyof LoadRequest]) => (typeof v === "boolean" ? Number(v) : v);

export class Store {
  #db: DatabaseSync;

  constructor(path: string) {
    this.#db = new DatabaseSync(path);
    this.#db.exec(`
      pragma journal_mode = wal;
      pragma synchronous = full;
      create table if not exists request (
        id text primary key, org text not null, seat integer not null, holder text not null,
        holder_seq integer not null, signer_seat integer not null, kind text not null, card_type text not null,
        on_card integer not null, total integer not null, payment_id text unique, pay_address text unique,
        card_id text, state text not null, tx blob, last_valid_height integer, signature text, created_at integer not null,
        record_closed integer not null default 0
      ) strict;
      drop index if exists request_state;
      create index if not exists request_open on request (state) where record_closed = 0;
      create table if not exists card (
        id text primary key, org text not null, seat integer not null, holder_seq integer not null,
        holder text not null, type text not null, frozen_by text, left integer not null default 0
      ) strict;
      create table if not exists removal (
        org text not null, seat integer not null, holder_seq integer not null, holder text not null, primary key (org, seat, holder_seq)
      ) strict;
      create table if not exists liability (
        request_id text primary key references request (id), amount integer not null, reason text not null, at integer not null,
        cleared_at integer, credited integer not null default 0
      ) strict;
    `);
  }

  close() { this.#db.close(); }

  addRequest(r: LoadRequest) {
    const keys = Object.keys(COLUMNS) as (keyof LoadRequest)[];
    this.#db.prepare(
      `insert into request (${keys.map((k) => COLUMNS[k])}) values (${keys.map(() => "?")})`,
    ).run(...keys.map((k) => toSql(r[k])));
  }

  request(id: string): LoadRequest | null {
    return this.#requests("id = ?", id)[0] ?? null;
  }

  requestByAddress(payAddress: string): LoadRequest | null {
    return this.#requests("pay_address = ?", payAddress)[0] ?? null;
  }

  requestsIn(...states: RequestState[]): LoadRequest[] {
    return this.#requests(`record_closed = 0 and state in (${states.map(() => "?")})`, ...states);
  }

  #requests(where: string, ...args: (string | number)[]): LoadRequest[] {
    const q = this.#db.prepare(`select * from request where ${where} order by created_at`);
    q.setReadBigInts(true);
    return (q.all(...args) as any[]).map((r) => ({
      id: r.id, org: r.org, seat: Number(r.seat), holder: r.holder, holderSeq: Number(r.holder_seq),
      signerSeat: Number(r.signer_seat), kind: r.kind, cardType: r.card_type, onCard: r.on_card, total: r.total,
      paymentId: r.payment_id, payAddress: r.pay_address, cardId: r.card_id, state: r.state, tx: r.tx,
      lastValidHeight: r.last_valid_height, signature: r.signature, createdAt: Number(r.created_at),
      recordClosed: r.record_closed === 1n,
    }));
  }

  /** Moves a request on only if it is still in the state the caller saw. False means someone else moved it. */
  move(id: string, from: RequestState, to: RequestState, set: Partial<LoadRequest> = {}): boolean {
    const keys = Object.keys(set) as (keyof LoadRequest)[];
    const res = this.#db.prepare(
      `update request set state = ?${keys.map((k) => `, ${COLUMNS[k]} = ?`).join("")} where id = ? and state = ?`,
    ).run(to, ...keys.map((k) => toSql(set[k]!)), id, from);
    return res.changes === 1;
  }

  /** Records what we owe and moves the request in one step, so neither can exist without the other. */
  owe(id: string, from: RequestState, amount: bigint, reason: string, now: number): boolean {
    return this.#atomically(() => {
      if (!this.move(id, from, "owed")) return false;
      this.#db.prepare("insert into liability (request_id, amount, reason, at) values (?, ?, ?, ?)").run(id, amount, reason, now);
      return true;
    });
  }

  /** When the newest load was asked for. */
  newestRequest(): number | null {
    return this.#db.prepare("select max(created_at) as at from request").get()!.at as number | null;
  }
  /** Debts for which we have not seen Vibed put the money into our balance. */
  uncredited(): { requestId: string; amount: bigint; onCard: bigint; at: number }[] {
    const q = this.#db.prepare("select request_id, amount, on_card, at from liability join request on request.id = request_id where credited = 0");
    q.setReadBigInts(true);
    return q.all().map((r) => ({ requestId: r.request_id as string, amount: r.amount as bigint, onCard: r.on_card as bigint, at: Number(r.at) }));
  }

  credited(id: string) {
    this.#db.prepare("update liability set credited = 1 where request_id = ?").run(id);
  }

  clearDebt(id: string, now: number): boolean {
    return this.#atomically(() => {
      if (!this.move(id, "owed", "returned")) return false;
      this.#db.prepare("update liability set cleared_at = ? where request_id = ?").run(now, id);
      return true;
    });
  }

  owed(org?: string): { requestId: string; org: string; seat: number; amount: bigint; reason: string }[] {
    const q = this.#db.prepare(
      `select l.request_id, r.org, r.seat, l.amount, l.reason from liability l join request r on r.id = l.request_id
       where l.cleared_at is null and (?1 is null or r.org = ?1)`,
    );
    q.setReadBigInts(true);
    return (q.all(org ?? null) as any[]).map((r) => ({ requestId: r.request_id, org: r.org, seat: Number(r.seat), amount: r.amount, reason: r.reason }));
  }

  /** Card orders Vibed refused since a moment. Too many make Vibed pause that card type for everyone. */
  refusedOrders(type: "standard" | "online", since: number): number {
    return Number(this.#db.prepare(
      `select count(*) as n from liability l join request r on r.id = l.request_id
       where r.kind = 'card' and r.card_type = ? and l.at > ?`,
    ).get(type, since)!.n);
  }

  /** Requests for one person in one seat. */
  requestsOf(org: string, seat: number, holderSeq: number): LoadRequest[] {
    return this.#requests("org = ? and seat = ? and holder_seq = ?", org, seat, holderSeq);
  }

  /** The card itself is finished: cancelled or retired by Vibed. There is nothing left to freeze. */
  closeCard(id: string) {
    this.#db.prepare("update card set left = 1, frozen_by = 'closed' where id = ?").run(id);
  }

  /** The person is gone but the card still works, so it has to be frozen. */
  markLeaver(id: string) {
    this.#db.prepare("update card set left = 1 where id = ?").run(id);
  }

  leaversToFreeze(): string[] {
    return this.#db.prepare("select id from card where left = 1 and frozen_by is null").all().map((r) => r.id as string);
  }

  addCard(c: CardRow) {
    this.#db.prepare(
      "insert or ignore into card (id, org, seat, holder_seq, holder, type, frozen_by, left) values (?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(c.id, c.org, c.seat, c.holderSeq, c.holder, c.type, c.frozenBy, c.left ? 1 : 0);
  }

  cards(where: { org?: string; seat?: number; holder?: string; id?: string }): CardRow[] {
    const keys = (Object.keys(where) as (keyof typeof where)[]).filter((k) => where[k] !== undefined);
    const rows = this.#db.prepare(
      `select * from card${keys.length ? ` where ${keys.map((k) => `${k} = ?`).join(" and ")}` : ""}`,
    ).all(...keys.map((k) => where[k]!)) as any[];
    return rows.map((r) => ({
      id: r.id, org: r.org, seat: r.seat, holderSeq: r.holder_seq, holder: r.holder,
      type: r.type, frozenBy: r.frozen_by, left: r.left === 1,
    }));
  }

  setFrozenBy(cardId: string, by: string | null) {
    this.#db.prepare("update card set frozen_by = ? where id = ?").run(by, cardId);
  }

  /** After this, no load is co-signed for the person in that seat, and the given cards can never be unfrozen. */
  startRemoval(org: string, seat: number, holderSeq: number, holder: string, cardIds: string[]) {
    this.#atomically(() => {
      this.#db.prepare("insert or ignore into removal values (?, ?, ?, ?)").run(org, seat, holderSeq, holder);
      for (const id of cardIds) {
        // Forgets an older freeze, so that this one is checked with Vibed again.
        this.#db.prepare("update card set left = 1, frozen_by = null where id = ? and left = 0").run(id);
      }
    });
  }

  /** Someone who was taken out of this seat, or is being taken out. The last one, unless asked for another. */
  leaver(org: string, seat: number, holderSeq: number | null): { holder: string; holderSeq: number } | null {
    const r = this.#db.prepare("select holder, holder_seq from removal where org = ? and seat = ? and holder_seq = coalesce(?, holder_seq) order by holder_seq desc limit 1").get(org, seat, holderSeq);
    return r ? { holder: r.holder as string, holderSeq: r.holder_seq as number } : null;
  }

  removing(org: string, seat: number, holderSeq: number): boolean {
    return this.#db.prepare("select 1 from removal where org = ? and seat = ? and holder_seq = ?").get(org, seat, holderSeq) !== undefined;
  }

  #atomically<T>(fn: () => T): T {
    this.#db.exec("begin immediate");
    try {
      const out = fn();
      this.#db.exec("commit");
      return out;
    } catch (e) {
      this.#db.exec("rollback");
      throw e;
    }
  }
}
