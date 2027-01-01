import { chmodSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

// Names and requests only. Nothing here gives anyone authority: seats are read from the chain.
/** A request can be approved, and its phone number is kept, for this long. */
export const WAIT = 2 * 86_400_000;

export const DB_FILE = process.env.NENOS_WEB_DB ?? "web.db";

const open = () => {
  const file = DB_FILE;
  const db = new DatabaseSync(file);
  // Names and phone numbers: for this user only. The files that SQLite adds beside it get the same rights.
  if (file !== ":memory:") chmodSync(file, 0o600);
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
      on_card text not null, total text not null, card_type text, phone text, created_at integer not null, declined_by text, signed_by text, signed_at integer
    ) strict;
    create table if not exists removal (
      org text not null, seat integer not null, seq integer not null, wallet text not null, name text not null,
      started_at integer not null, done_at integer, primary key (org, seat, seq)
    ) strict;
    create table if not exists ended (
      org text not null, seat integer not null, seq integer not null, wallet text not null, name text not null, primary key (org, seat, seq)
    ) strict;
    create table if not exists id_check (
      id text primary key, ends integer not null, org text not null, seat integer not null, seq integer not null, wallet text not null, holds integer not null
    ) strict;
    create table if not exists draft (org text primary key, wallet text not null, created_at integer not null, names text not null) strict;
    create table if not exists demo (org text primary key, taken_at integer not null, manager text not null, next text not null, loaded text not null) strict;
    create table if not exists made_up (wallet text primary key, org text not null, name text not null) strict;
    create table if not exists stranded (card text primary key, org text not null, seat integer not null, amount text not null) strict;
    create table if not exists bought (
      org text not null, card text not null, purchase text not null, note text not null, category text not null, primary key (org, card, purchase)
    ) strict;
    create table if not exists receipt (
      id text primary key, org text not null, card text not null, purchase text not null, added_by text not null, type text not null, size integer not null,
      unique (org, card, purchase)
    ) strict;
    create table if not exists account (name text primary key, proof text not null, keys text not null, made_at integer not null) strict;
    create table if not exists login (token text primary key, name text not null, ends integer not null) strict;
    create table if not exists moved (org text not null, month integer not null, seat integer not null, primary key (org, month, seat)) strict;
    create table if not exists push (id text primary key, wallet text not null, address text not null unique) strict;
    create table if not exists on_the_way (id text primary key, at integer not null) strict;
    create table if not exists told (id text not null, wallet text not null, at integer not null, primary key (id, wallet)) strict;

    create table if not exists invite (
      hash text primary key, org text not null, seat integer not null, seq integer not null, by text not null, by_seat integer not null, by_seq integer not null,
      ends integer not null, wallet text, name text, unique (org, seat)
    ) strict;
  `);
  // For databases made before these columns.
  for (const column of ["signed_by text", "signed_at integer"]) if (!db.prepare("select 1 from pragma_table_info('request') where name = ?").get(column.split(" ")[0])) db.exec(`alter table request add column ${column}`);
  for (const column of ["org", "name"]) if (!db.prepare("select 1 from pragma_table_info('made_up') where name = ?").get(column)) db.exec(`alter table made_up add column ${column} text`);
  if (!db.prepare("select 1 from pragma_table_info('removal') where name = 'ended'").get()) db.exec("alter table removal add column ended integer not null default 0");
  const forget = () => {
    db.prepare("update request set phone = null where phone is not null and created_at < ?").run(Date.now() - WAIT);
    db.prepare("delete from invite where ends < ?").run(Date.now());
    db.prepare("delete from login where ends < ?").run(Date.now());
  };
  forget();
  setInterval(forget, 3_600_000).unref();
  return db;
};
const kept = globalThis as { nenosDb?: DatabaseSync };
const db = () => (kept.nenosDb ??= open());

/** Text that a person typed as a name. Hidden and direction-changing characters could make one name look like another.
 * This also removes the joiners that some Persian and Indian names use, so those can look slightly different. */
export const cleanName = (text: unknown) => cleanText(text, 60);
const cleanText = (text: unknown, most: number) => String(text ?? "").normalize("NFC").replace(/\p{C}/gu, "").replace(/\s+/gu, " ").trim().slice(0, most).trim();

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

/** Seats that a seat was moved away from or under in this month. */
export const saveMoved = (org: string, month: number, seats: number[]) => {
  for (const seat of seats) db().prepare("insert or ignore into moved values (?, ?, ?)").run(org, month, seat);
};
export const getMoved = (org: string, month: number) =>
  new Set((db().prepare("select seat from moved where org = ? and month = ?").all(org, month) as { seat: number }[]).map((r) => r.seat));

export interface LoadRow {
  id: string; org: string; seat: number; seq: number; needs_approval: number; on_card: string; total: string;
  card_type: "standard" | "online" | null; phone: string | null; created_at: number; declined_by: string | null;
  /** Who signed it, and when. Null while it waits. */
  signed_by: string | null; signed_at: number | null;
}
/** False when this id already belongs to a different request. */
export const saveRequest = (r: Omit<LoadRow, "declined_by" | "signed_by" | "signed_at">) =>
  db().prepare(`insert into request (id, org, seat, seq, needs_approval, on_card, total, card_type, phone, created_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) on conflict (id) do update
    set needs_approval = excluded.needs_approval, total = excluded.total, phone = excluded.phone
    where org = excluded.org and seat = excluded.seat and seq = excluded.seq and on_card = excluded.on_card and card_type is excluded.card_type and declined_by is null`)
    .run(r.id, r.org, r.seat, r.seq, r.needs_approval, r.on_card, r.total, r.card_type, r.phone, r.created_at).changes === 1;
export const getRequest = (id: string) => db().prepare("select * from request where id = ?").get(id) as LoadRow | undefined;
export const getRequests = (org: string, seat: number, seq: number, count = 5) =>
  db().prepare("select * from request where org = ? and seat = ? and seq = ? order by created_at desc limit ?").all(org, seat, seq, count) as unknown as LoadRow[];
export const getWaiting = (org: string) =>
  db().prepare("select * from request where org = ? and needs_approval = 1 and declined_by is null and created_at > ? order by created_at").all(org, Date.now() - WAIT) as unknown as LoadRow[];
/** The first signer counts. */
export const requestSigned = (id: string, by: string | null) =>
  db().prepare("update request set needs_approval = 0, phone = null, signed_by = coalesce(signed_by, ?), signed_at = coalesce(signed_at, ?) where id = ?").run(by, Date.now(), id);
/** What this wallet signed in the last hour, newest first. */
export const getSigned = (org: string, by: string) =>
  db().prepare("select * from request where org = ? and signed_by = ? and signed_at > ? order by signed_at desc, rowid desc").all(org, by, Date.now() - 3_600_000) as unknown as LoadRow[];
export const requestDeclined = (id: string, by: string) => db().prepare("update request set declined_by = ?, phone = null where id = ? and needs_approval = 1").run(by, id);

export interface Removal { org: string; seat: number; seq: number; wallet: string; name: string; started_at: number; done_at: number | null; /** 1 when their time ran out, 0 when someone removed them. */ ended: number }
export const saveRemoval = (r: Omit<Removal, "started_at" | "done_at" | "ended">, ended = 0) =>
  db().prepare("insert or ignore into removal (org, seat, seq, wallet, name, started_at, ended) values (?, ?, ?, ?, ?, ?, ?)").run(r.org, r.seat, r.seq, r.wallet, r.name, Date.now(), ended);
/** People whose time seems over. Kept so that they are not forgotten if someone else is placed before this is certain. */
export type Ended = Pick<Removal, "org" | "seat" | "seq" | "wallet" | "name">;
export const saveEnded = (e: Ended) => db().prepare("insert or ignore into ended values (?, ?, ?, ?, ?)").run(e.org, e.seat, e.seq, e.wallet, e.name);
export const getEnded = (org: string) => db().prepare("select * from ended where org = ?").all(org) as unknown as Ended[];
export const dropEnded = (e: Ended) => db().prepare("delete from ended where org = ? and seat = ? and seq = ?").run(e.org, e.seat, e.seq);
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

/** Names for a company that is not signed yet. Kept apart, a few for each wallet, so unsigned ones cannot fill the database. */
interface Draft { name: string; code: string; title: string; person: string; holder: string }
export function saveDraft(org: string, wallet: string, names: Draft) {
  db().prepare("insert into draft values (?, ?, ?, ?)").run(org, wallet, Date.now(), JSON.stringify(names));
  db().prepare("delete from draft where created_at < ? or (wallet = ? and org not in (select org from draft where wallet = ? order by created_at desc, rowid desc limit 5))").run(Date.now() - 86_400_000, wallet, wallet);
}
export function useDraft(org: string, wallet: string) {
  const row = db().prepare("delete from draft where org = ? and wallet = ? returning names").get(org, wallet) as { names: string } | undefined;
  if (!row) return;
  const d = JSON.parse(row.names) as Draft;
  saveCompany(org, d.name, d.code);
  saveTitle(org, 0, d.title);
  savePerson(org, 0, 1, d.person, d.holder);
}

export const CHECK_LASTS = 5 * 60_000;
export interface IdAnswer { org: string; seat: number; seq: number; wallet: string; holds: number }
export const findAnswer = (key: string) => db().prepare("select org, seat, seq, wallet, holds from id_check where id = ?").get(key) as IdAnswer | undefined;
/** Only the first answer counts. One wallet can have 20 open, and each is deleted after its check ends. */
export function saveAnswer(key: string, ends: number, a: IdAnswer): boolean {
  db().prepare("delete from id_check where ends < ?").run(Date.now());
  return db().prepare("insert or ignore into id_check select ?, ?, ?, ?, ?, ?, ? where (select count(*) from id_check where wallet = ?) < 20")
    .run(key, ends, a.org, a.seat, a.seq, a.wallet, a.holds, a.wallet).changes === 1;
}

/** A made-up company of the public trial: who is removed in it, who comes next, and what the member had loaded at the start. */
export interface Demo { org: string; manager: string; next: string; loaded: string }
export function saveDemo(d: Demo, people: { address: string; name: string }[]) {
  db().prepare("insert into demo values (?, ?, ?, ?, ?)").run(d.org, Date.now(), d.manager, d.next, d.loaded);
  for (const p of people) db().prepare("insert or ignore into made_up (wallet, org, name) values (?, ?, ?)").run(p.address, d.org, p.name);
}
export const getDemo = (org: string) => db().prepare("select org, manager, next, loaded from demo where org = ?").get(org) as Demo | undefined;
/** One of the people we made up. A real person can sit in a made-up company too, with a wallet of their own. */
export const getMadeUp = (wallet: string) => db().prepare("select org, name from made_up where wallet = ?").get(wallet) as { org: string | null; name: string | null } | undefined;
export const isDemoWallet = (wallet: string) => !!getMadeUp(wallet);

// ---- accounts of the public trial. `proof` and `token` are hashes, and only the person's password opens `keys`.
export interface Account { name: string; proof: string; keys: string; made_at: number }
export const findAccount = (name: string) => db().prepare("select * from account where name = ?").get(name) as unknown as Account | undefined;
/** False when somebody else has this name. */
export const addAccount = (a: Omit<Account, "made_at">) => db().prepare("insert or ignore into account values (?, ?, ?, ?)").run(a.name, a.proof, a.keys, Date.now()).changes === 1;
export const saveLock = (name: string, proof: string, keys: string) => db().prepare("update account set proof = ?, keys = ? where name = ?").run(proof, keys, name);
export function dropAccount(name: string) {
  closeLogins(name);
  db().prepare("delete from account where name = ?").run(name);
}
export const openLogin = (token: string, name: string, ends: number) => db().prepare("insert into login values (?, ?, ?)").run(token, name, ends);
/** All of one person, or the one with this token. */
export const closeLogins = (name: string | null, token: string | null = null) => db().prepare("delete from login where name = ? or token = ?").run(name, token);
export const accountOf = (token: string) =>
  db().prepare("select a.name, a.made_at from login l join account a on a.name = l.name where l.token = ? and l.ends > ?").get(token, Date.now()) as Pick<Account, "name" | "made_at"> | undefined;

// ---- what people keep with a purchase
/** All receipts of one company together. */
const ROOM = 500 * 1024 * 1024;
export interface Kept { note: string; category: string; receipt: string | null }
export interface ReceiptRow { id: string; org: string; card: string; purchase: string; added_by: string; type: "jpg" | "png" | "webp" | "pdf"; size: number }
type OfCard = { org: string; card: string };
/** By purchase. `receipt` is the wallet that added it. */
export function getKept(org: string, card: string) {
  const kept = new Map<string, Kept>();
  for (const { purchase, note, category } of db().prepare("select purchase, note, category from bought where org = ? and card = ?").all(org, card) as { purchase: string; note: string; category: string }[]) kept.set(purchase, { note, category, receipt: null });
  for (const { purchase, added_by } of db().prepare("select purchase, added_by from receipt where org = ? and card = ?").all(org, card) as { purchase: string; added_by: string }[]) kept.set(purchase, { note: "", category: "", ...kept.get(purchase), receipt: added_by });
  return kept;
}
export const saveBought = (at: OfCard & { purchase: string }, note: unknown, category: string) =>
  db().prepare("insert into bought values (?, ?, ?, ?, ?) on conflict (org, card, purchase) do update set note = excluded.note, category = excluded.category").run(at.org, at.card, at.purchase, cleanText(note, 200), category);
export const getReceipt = (at: OfCard & { purchase: string }) =>
  db().prepare("select * from receipt where org = ? and card = ? and purchase = ?").get(at.org, at.card, at.purchase) as ReceiptRow | undefined;
/** Takes the place and the room before the file is written, so two files at once cannot pass a limit together. */
export function reserveReceipt(r: ReceiptRow): true | "taken" | "full" {
  if (getReceipt(r)) return "taken";
  const { used } = db().prepare("select coalesce(sum(size), 0) as used from receipt where org = ?").get(r.org) as { used: number };
  if (used + r.size > ROOM) return "full";
  db().prepare("insert into receipt values (?, ?, ?, ?, ?, ?, ?)").run(r.id, r.org, r.card, r.purchase, r.added_by, r.type, r.size);
  return true;
}
export const dropReceipt = (id: string) => db().prepare("delete from receipt where id = ?").run(id);

// ---- browser notices
const BROWSERS = 5;
export interface Push { id: string; wallet: string; address: string }
export const getPush = (id: string) => db().prepare("select * from push where id = ?").get(id) as Push | undefined;
export const getPushes = (wallet: string) => db().prepare("select * from push where wallet = ?").all(wallet) as unknown as Push[];
/** One browser wakes for one person, the last who switched it on. A person has a few browsers, and the oldest makes room. */
export function savePush(p: Push) {
  db().prepare("delete from push where address = ?").run(p.address);
  db().prepare("insert into push values (?, ?, ?)").run(p.id, p.wallet, p.address);
  db().prepare("delete from push where wallet = ?1 and id not in (select id from push where wallet = ?1 order by rowid desc limit ?2)").run(p.wallet, BROWSERS);
}
export const dropPush = (id: string) => db().prepare("delete from push where id = ?").run(id);
/** Requests of every company that wait for someone. */
export const getAllWaiting = () => db().prepare("select * from request where needs_approval = 1 and declined_by is null and created_at > ?").all(Date.now() - WAIT) as unknown as LoadRow[];
export const wasTold = (id: string, wallet: string) => !!db().prepare("select 1 from told where id = ? and wallet = ?").get(id, wallet);
export function saveTold(id: string, wallet: string) {
  db().prepare("delete from told where at < ?").run(Date.now() - 2 * WAIT);
  db().prepare("insert or ignore into told values (?, ?, ?)").run(id, wallet, Date.now());
}
export const saveOnTheWay = (id: string) => db().prepare("insert or ignore into on_the_way values (?, ?)").run(id, Date.now());
export function getOnTheWay(): string[] {
  db().prepare("delete from on_the_way where at < ?").run(Date.now() - WAIT);
  return (db().prepare("select id from on_the_way").all() as { id: string }[]).map((r) => r.id);
}
export const arrivedOrOver = (id: string) => db().prepare("delete from on_the_way where id = ?").run(id);

// ---- links that invite someone to an empty seat
/** `seq` is how many people the seat had. `wallet` and `name` come from the person who answered. */
export interface InviteRow { hash: string; org: string; seat: number; seq: number; by: string; by_seat: number; by_seq: number; ends: number; wallet: string | null; name: string | null }
/** A new one takes the place of the last one for this seat. False when that one was answered, unless it is `over`, the hash of one that ended. */
export const saveInvite = (i: Omit<InviteRow, "wallet" | "name">, over: string | null) =>
  db().prepare(`insert into invite (hash, org, seat, seq, by, by_seat, by_seq, ends) values (?, ?, ?, ?, ?, ?, ?, ?) on conflict (org, seat) do update
    set hash = excluded.hash, seq = excluded.seq, by = excluded.by, by_seat = excluded.by_seat, by_seq = excluded.by_seq, ends = excluded.ends, wallet = null, name = null
    where wallet is null or hash = ?`).run(i.hash, i.org, i.seat, i.seq, i.by, i.by_seat, i.by_seq, i.ends, over).changes === 1;
export const getInvite = (hash: string) => db().prepare("select * from invite where hash = ?").get(hash) as InviteRow | undefined;
export const getInviteTo = (org: string, seat: number) => db().prepare("select * from invite where org = ? and seat = ?").get(org, seat) as InviteRow | undefined;
/** False when somebody else was first. */
export const answerInvite = (hash: string, wallet: string, name: string, ends: number) =>
  db().prepare("update invite set wallet = ?, name = ?, ends = ? where hash = ? and wallet is null").run(wallet, name, ends, hash).changes === 1;
export const dropInvite = (org: string, seat: number) => db().prepare("delete from invite where org = ? and seat = ?").run(org, seat);
