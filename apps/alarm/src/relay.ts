// Answers one question: which of our Vibed payments has this address? It can do nothing else.
import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { Vibed, type Payment } from "@nenos/card-service/vibed";

export type Match = Pick<Payment, "id" | "kind" | "status" | "cardId"> & { payAmount: string | null };

const LIST = 200; // Vibed returns no more than this, and has no next page
/** A little longer than a load record stays on chain. */
const RECORD_LIFE = 50 * 3_600_000;

export function createRelay(vibed: Vibed, token: string, file = ":memory:") {
  const db = new DatabaseSync(file);
  // An address never changes, and the list may leave it out, so each payment is read once.
  db.exec(`
    create table if not exists payment (id text primary key, address text) strict;
    create index if not exists by_address on payment (address);
    create table if not exists gap (at integer not null) strict;
  `);
  let reading: Promise<void> | null = null;

  /** Learns the newest payments. Must run often enough that no more than 200 are made in between. */
  const learn = () => (reading ??= (async () => {
    const ids = await vibed.recentPayments();
    const known = (id: string) => db.prepare("select 1 from payment where id = ?").get(id) !== undefined;
    const missed = ids.length >= LIST && !ids.some(known);
    // Written first, because reading the payments may stop halfway.
    if (missed) db.prepare("insert into gap values (?)").run(Date.now());
    // Oldest first, so that stopping halfway leaves no hole behind a payment we know.
    for (const id of ids.reverse()) if (!known(id)) db.prepare("insert into payment values (?, ?)").run(id, (await vibed.payment(id)).payAddress);
  })().finally(() => { reading = null; }));

  async function find(address: string): Promise<Match | null> {
    const look = () => db.prepare("select id from payment where address = ?").get(address)?.id as string | undefined;
    if (!look()) await learn();
    const id = look();
    if (!id) {
      // "Not ours" is an accusation. Do not make it when we may simply have missed the payment.
      if (db.prepare("select 1 from gap where at > ?").get(Date.now() - RECORD_LIFE)) throw new Error("not found, but some payments were never seen");
      return null;
    }
    const { kind, status, cardId, payAmount } = await vibed.payment(id);
    return { id, kind, status, cardId, payAmount: payAmount === null ? null : payAmount.toString() };
  }

  const hash = (s: string) => createHash("sha256").update(s).digest();
  const server = createServer(async (req, res) => {
    const answer = (status: number, body: object) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    const address = /^\/match\/([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(req.url ?? "")?.[1];
    if (!timingSafeEqual(hash(req.headers.authorization ?? ""), hash(`Bearer ${token}`))) return answer(401, {});
    const balance = req.url === "/balance";
    if (req.method !== "GET" || (!address && !balance)) return answer(404, {});
    try {
      if (!address) return answer(200, { balance: (await vibed.balance()).toString() });
      answer(200, { match: await find(address) });
    } catch (e) {
      console.error(`relay: ${(e as Error).message}`);
      answer(503, {});
    }
  });
  return Object.assign(server, { learn });
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  const { VIBED_BASE_URL, VIBED_API_KEY, RELAY_TOKEN, RELAY_FILE = "relay.db", PORT = "4040", HOST = "127.0.0.1" } = process.env;
  if (!VIBED_BASE_URL || !VIBED_API_KEY || !RELAY_TOKEN) throw new Error("VIBED_BASE_URL, VIBED_API_KEY and RELAY_TOKEN must be set");
  const relay = createRelay(new Vibed(VIBED_BASE_URL, VIBED_API_KEY), RELAY_TOKEN, RELAY_FILE);
  setInterval(() => void relay.learn().catch((e: Error) => console.error(`relay: ${e.message}`)), 20_000);
  relay.listen(Number(PORT), HOST, () => console.log(`relay on port ${PORT}`));
}
