import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import type { World } from "./world.ts";

/** Making a company takes most of what the public Solana node allows. A visitor who just got one needs that more. */
const QUIET = 180_000;
const DAY = 86_400_000;
const monthOf = (t: number) => new Date(t).toISOString().slice(0, 7);

/** Keeps a few companies ready, because making one takes about a minute. */
export class Pool {
  #db: DatabaseSync;
  #make: () => Promise<World>;
  #ready: number;
  #perDay: number;
  #quietUntil = 0;
  #now: () => number;
  #filling: Promise<void> | null = null;
  #failures = 0;
  #notBefore = 0;

  constructor(o: { file: string; empty?: boolean; make: () => Promise<World>; ready?: number; perDay?: number; now?: () => number }) {
    this.#make = o.make;
    this.#ready = o.ready ?? 3;
    this.#perDay = o.perDay ?? 60;
    this.#now = o.now ?? Date.now;
    this.#db = new DatabaseSync(o.file);
    this.#db.exec(`
      create table if not exists world (org text primary key, made_at integer not null, json text not null) strict;
      create table if not exists made (at integer not null) strict;
    `);
    if (o.empty) this.#db.exec("delete from world");
  }

  #count = () => this.#db.prepare("select count(*) as n from world").get()!.n as number;

  /** Makes companies until enough are waiting. One at a time, and never two of these at once. */
  fill(): Promise<void> {
    return (this.#filling ??= (async () => {
      if (this.#now() < this.#notBefore || (this.#now() < this.#quietUntil && this.#count() > 0)) return;
      // Limits start over each month, so one from last month would show nothing loaded.
      for (const w of this.#db.prepare("select org, made_at from world").all()) {
        if (monthOf(w.made_at as number) !== monthOf(this.#now())) this.#db.prepare("delete from world where org = ?").run(w.org!);
      }
      this.#db.prepare("delete from made where at < ?").run(this.#now() - DAY);
      while (this.#count() < this.#ready) {
        // Counted before it is made: a failed one has cost test SOL too.
        if ((this.#db.prepare("select count(*) as n from made").get()!.n as number) >= this.#perDay) return;
        this.#db.prepare("insert into made values (?)").run(this.#now());
        const world = await this.#make().catch((e) => {
          // A failed one may have cost test SOL, so wait longer each time: 2, 4, 8 minutes, up to an hour.
          this.#notBefore = this.#now() + Math.min(2 ** ++this.#failures, 60) * 60_000;
          throw e;
        });
        this.#failures = 0;
        this.#db.prepare("insert into world values (?, ?, ?)").run(world.org, this.#now(), JSON.stringify(world));
      }
    })().finally(() => { this.#filling = null; }));
  }

  /** Nothing is left and nothing more is made today. */
  get usedUp(): boolean {
    return !this.#filling && this.#count() === 0 && (this.#db.prepare("select count(*) as n from made where at >= ?").get(this.#now() - DAY)!.n as number) >= this.#perDay;
  }

  /** Hands one out. Nobody else ever gets the same one. */
  take(): World | null {
    const row = this.#db.prepare("delete from world where org = (select org from world where made_at >= ? order by made_at limit 1) returning json")
      .get(Date.parse(`${monthOf(this.#now())}-01T00:00:00Z`));
    if (!row) return null;
    this.#quietUntil = this.#now() + QUIET;
    return JSON.parse(row.json as string);
  }
}

export function createDemo(pool: Pool, token: string, log: (line: string) => void) {
  const hash = (s: string) => createHash("sha256").update(s).digest();
  const refill = () => void pool.fill().catch((e: Error) => log(`could not make a company: ${e.message}`));
  const server = createServer((req, res) => {
    const answer = (status: number, body: object) => res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body));
    if (!timingSafeEqual(hash(req.headers.authorization ?? ""), hash(`Bearer ${token}`))) return answer(401, { error: "Not allowed." });
    if (req.method !== "POST" || req.url !== "/worlds/take") return answer(404, { error: "There is nothing here." });
    const world = pool.take();
    if (!world && pool.usedUp) return answer(429, { error: "The test companies for today are used up." });
    refill();
    return world ? answer(200, world) : answer(503, { error: "The next test company is being made." });
  });
  return Object.assign(server, { refill });
}
