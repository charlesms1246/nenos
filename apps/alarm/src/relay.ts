// Answers one question: which of our Vibed payments has this address? It can do nothing else.
import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { Vibed, type Payment } from "@nenos/card-service/vibed";

export type Match = Pick<Payment, "id" | "kind" | "status" | "cardId"> & { payAmount: string | null };

export function createRelay(vibed: Vibed, token: string) {
  // An address never changes, and the list may leave it out, so each payment is read once.
  const byAddress = new Map<string, string>();
  const known = new Set<string>();

  async function find(address: string): Promise<Match | null> {
    if (!byAddress.has(address)) {
      for (const id of await vibed.recentPayments()) {
        if (known.has(id)) continue;
        const p = await vibed.payment(id);
        if (p.payAddress) byAddress.set(p.payAddress, id);
        known.add(id);
      }
    }
    const id = byAddress.get(address);
    if (!id) return null;
    const { kind, status, cardId, payAmount } = await vibed.payment(id);
    return { id, kind, status, cardId, payAmount: payAmount === null ? null : payAmount.toString() };
  }

  const hash = (s: string) => createHash("sha256").update(s).digest();
  return createServer(async (req, res) => {
    const answer = (status: number, body: object) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    const address = /^\/match\/([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(req.url ?? "")?.[1];
    if (!timingSafeEqual(hash(req.headers.authorization ?? ""), hash(`Bearer ${token}`))) return answer(401, {});
    if (req.method !== "GET" || !address) return answer(404, {});
    try {
      answer(200, { match: await find(address) });
    } catch (e) {
      console.error(`relay: ${(e as Error).message}`);
      answer(503, {});
    }
  });
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  const { VIBED_BASE_URL, VIBED_API_KEY, RELAY_TOKEN, PORT = "4040", HOST = "127.0.0.1" } = process.env;
  if (!VIBED_BASE_URL || !VIBED_API_KEY || !RELAY_TOKEN) throw new Error("VIBED_BASE_URL, VIBED_API_KEY and RELAY_TOKEN must be set");
  createRelay(new Vibed(VIBED_BASE_URL, VIBED_API_KEY), RELAY_TOKEN).listen(Number(PORT), HOST, () => console.log(`relay on port ${PORT}`));
}
