import { DatabaseSync } from "node:sqlite";

// Names and requests only. Nothing here gives anyone authority: seats are read from the chain.
const open = () => {
  const db = new DatabaseSync(process.env.NENOS_WEB_DB ?? "web.db");
  db.exec(`
    pragma journal_mode = wal;
    create table if not exists company (org text primary key, name text not null, code text not null) strict;
    create table if not exists title (org text not null, seat integer not null, title text not null, primary key (org, seat)) strict;
    create table if not exists person (
      org text not null, seat integer not null, seq integer not null, name text not null, primary key (org, seat, seq)
    ) strict;
    create table if not exists request (
      id text primary key, org text not null, seat integer not null, seq integer not null, approver integer,
      on_card text not null, card_type text, phone text, created_at integer not null
    ) strict;
  `);
  return db;
};
const kept = globalThis as { nenosDb?: DatabaseSync };
const db = () => (kept.nenosDb ??= open());

export function getNames(org: string) {
  const company = db().prepare("select name, code from company where org = ?").get(org) as { name: string; code: string } | undefined;
  const titles = db().prepare("select seat, title from title where org = ?").all(org) as { seat: number; title: string }[];
  const people = db().prepare("select seat, seq, name from person where org = ?").all(org) as { seat: number; seq: number; name: string }[];
  return {
    company,
    titles: new Map(titles.map((t) => [t.seat, t.title])),
    people: new Map(people.map((p) => [`${p.seat}.${p.seq}`, p.name])),
  };
}
export const saveCompany = (org: string, name: string, code: string) =>
  db().prepare("insert into company values (?, ?, ?) on conflict (org) do nothing").run(org, name, code);
export const saveTitle = (org: string, seat: number, title: string) =>
  db().prepare("insert into title values (?, ?, ?) on conflict (org, seat) do update set title = excluded.title").run(org, seat, title);
export const savePerson = (org: string, seat: number, seq: number, name: string) =>
  db().prepare("insert into person values (?, ?, ?, ?) on conflict (org, seat, seq) do update set name = excluded.name").run(org, seat, seq, name);

export interface LoadRow { id: string; org: string; seat: number; seq: number; approver: number | null; on_card: string; card_type: "standard" | "online" | null; phone: string | null; created_at: number }
export function saveRequest(r: LoadRow) {
  // A phone number is kept only while an order can still be approved.
  db().prepare("update request set phone = null where created_at < ?").run(Date.now() - 2 * 86_400_000);
  db().prepare("insert into request values (?, ?, ?, ?, ?, ?, ?, ?, ?) on conflict (id) do update set approver = excluded.approver, phone = excluded.phone")
    .run(r.id, r.org, r.seat, r.seq, r.approver, r.on_card, r.card_type, r.phone, r.created_at);
}
export const getRequest = (id: string) => db().prepare("select * from request where id = ?").get(id) as LoadRow | undefined;
export const getRequests = (org: string, seat: number, seq: number, count = 5) =>
  db().prepare("select * from request where org = ? and seat = ? and seq = ? order by created_at desc limit ?").all(org, seat, seq, count) as unknown as LoadRow[];
