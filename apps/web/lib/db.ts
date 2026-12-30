import { DatabaseSync } from "node:sqlite";

// Names and requests only. Nothing here gives anyone authority: seats are read from the chain.
/** A request can be approved, and its phone number is kept, for this long. */
export const WAIT = 2 * 86_400_000;

const open = () => {
  const db = new DatabaseSync(process.env.NENOS_WEB_DB ?? "web.db");
  db.exec(`
    pragma journal_mode = wal;
    create table if not exists company (org text primary key, name text not null, code text not null) strict;
    create table if not exists title (org text not null, seat integer not null, title text not null, primary key (org, seat)) strict;
    create table if not exists person (
      org text not null, seat integer not null, seq integer not null, name text not null, wallet text not null, primary key (org, seat, seq)
    ) strict;
    create table if not exists placement (
      org text not null, seat integer not null, seq integer not null, placed_by text not null, primary key (org, seat, seq)
    ) strict;
    create table if not exists request (
      id text primary key, org text not null, seat integer not null, seq integer not null, needs_approval integer not null,
      on_card text not null, total text not null, card_type text, phone text, created_at integer not null, declined_by text
    ) strict;
    create table if not exists removal (
      org text not null, seat integer not null, seq integer not null, wallet text not null, name text not null,
      started_at integer not null, cards text not null, done_at integer, primary key (org, seat, seq)
    ) strict;
    create table if not exists stranded (card text primary key, org text not null, seat integer not null, amount text not null) strict;
  `);
  const forget = () => db.prepare("update request set phone = null where phone is not null and created_at < ?").run(Date.now() - WAIT);
  forget();
  setInterval(forget, 3_600_000).unref();
  return db;
};
const kept = globalThis as { nenosDb?: DatabaseSync };
const db = () => (kept.nenosDb ??= open());

export function getNames(org: string) {
  const company = db().prepare("select name, code from company where org = ?").get(org) as { name: string; code: string } | undefined;
  const titles = db().prepare("select seat, title from title where org = ?").all(org) as { seat: number; title: string }[];
  const people = db().prepare("select seat, seq, name, wallet from person where org = ?").all(org) as { seat: number; seq: number; name: string; wallet: string }[];
  return {
    company,
    titles: new Map(titles.map((t) => [t.seat, t.title])),
    people: new Map(people.map((p) => [`${p.seat}.${p.seq}`, p.name])),
    /** Also people who have left. */
    wallets: new Map(people.map((p) => [p.wallet, p.name])),
  };
}
export const saveCompany = (org: string, name: string, code: string) =>
  db().prepare("insert into company values (?, ?, ?) on conflict (org) do nothing").run(org, name, code);
export const saveTitle = (org: string, seat: number, title: string) =>
  db().prepare("insert into title values (?, ?, ?) on conflict (org, seat) do update set title = excluded.title").run(org, seat, title);
export const savePerson = (org: string, seat: number, seq: number, name: string, wallet: string) =>
  db().prepare("insert into person values (?, ?, ?, ?, ?) on conflict (org, seat, seq) do update set name = excluded.name, wallet = excluded.wallet").run(org, seat, seq, name, wallet);

export const getPlacer = (org: string, seat: number, seq: number) =>
  (db().prepare("select placed_by from placement where org = ? and seat = ? and seq = ?").get(org, seat, seq) as { placed_by: string } | undefined)?.placed_by;
export const savePlacer = (org: string, seat: number, seq: number, by: string) =>
  db().prepare("insert or ignore into placement values (?, ?, ?, ?)").run(org, seat, seq, by);

export interface LoadRow {
  id: string; org: string; seat: number; seq: number; needs_approval: number; on_card: string; total: string;
  card_type: "standard" | "online" | null; phone: string | null; created_at: number; declined_by: string | null;
}
/** False when this id already belongs to a different request. */
export const saveRequest = (r: Omit<LoadRow, "declined_by">) =>
  db().prepare(`insert into request values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, null) on conflict (id) do update
    set needs_approval = excluded.needs_approval, total = excluded.total, phone = excluded.phone
    where org = excluded.org and seat = excluded.seat and seq = excluded.seq and on_card = excluded.on_card and card_type is excluded.card_type and declined_by is null`)
    .run(r.id, r.org, r.seat, r.seq, r.needs_approval, r.on_card, r.total, r.card_type, r.phone, r.created_at).changes === 1;
export const getRequest = (id: string) => db().prepare("select * from request where id = ?").get(id) as LoadRow | undefined;
export const getRequests = (org: string, seat: number, seq: number, count = 5) =>
  db().prepare("select * from request where org = ? and seat = ? and seq = ? order by created_at desc limit ?").all(org, seat, seq, count) as unknown as LoadRow[];
export const getWaiting = (org: string) =>
  db().prepare("select * from request where org = ? and needs_approval = 1 and declined_by is null and created_at > ? order by created_at").all(org, Date.now() - WAIT) as unknown as LoadRow[];
export const requestSigned = (id: string) => db().prepare("update request set needs_approval = 0, phone = null where id = ?").run(id);
export const requestDeclined = (id: string, by: string) => db().prepare("update request set declined_by = ?, phone = null where id = ? and needs_approval = 1").run(by, id);

export interface Removal { org: string; seat: number; seq: number; wallet: string; name: string; started_at: number; cards: string; done_at: number | null }
export const saveRemoval = (r: Omit<Removal, "started_at" | "done_at">) =>
  db().prepare("insert or ignore into removal values (?, ?, ?, ?, ?, ?, ?, null)").run(r.org, r.seat, r.seq, r.wallet, r.name, Date.now(), r.cards);
export const getRemoval = (org: string, seat: number, seq: number) =>
  db().prepare("select * from removal where org = ? and seat = ? and seq = ?").get(org, seat, seq) as Removal | undefined;
export const getOpenRemovals = (org: string) =>
  db().prepare("select * from removal where org = ? and done_at is null order by started_at").all(org) as unknown as Removal[];
export const finishRemoval = (org: string, seat: number, seq: number) =>
  db().prepare("update removal set done_at = ? where org = ? and seat = ? and seq = ?").run(Date.now(), org, seat, seq);
/** Money left on a leaver's frozen card. It cannot be moved back. */
export const saveStranded = (card: string, org: string, seat: number, amount: string) =>
  db().prepare("insert into stranded values (?, ?, ?, ?) on conflict (card) do update set amount = excluded.amount").run(card, org, seat, amount);
export const getStranded = (org: string) => (db().prepare("select amount from stranded where org = ?").all(org) as { amount: string }[]).map((r) => r.amount);
