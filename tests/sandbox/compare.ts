// Sends the same calls to Vibed's sandbox and to our stand-in, and prints both answers beside each other without what is in them.
//   set -a; . ./.env; set +a; node tests/sandbox/compare.ts
// Only one run at a time: the sandbox loses requests that overlap.
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { createQueue } from "../../apps/demo/src/queue.ts";
import { startFakeVibed } from "../fake-vibed/server.mjs";
import { shape } from "./shape.ts";

const { VIBED_API_KEY: KEY = "", VIBED_BASE_URL: BASE = "" } = process.env;
if (!KEY.startsWith("vbd_test_") || !BASE) throw new Error("a test key and its address are needed");

type Answer = { name: string; status: number; lines: string[] };
async function walk(base: string, key: string): Promise<Answer[]> {
  const all: Answer[] = [];
  async function call(name: string, method: string, path: string, body?: object, idem?: string, as = key): Promise<any> {
    const res = await fetch(base + path, {
      method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(20_000),
      headers: { authorization: `Bearer ${as}`, ...(body && { "content-type": "application/json" }), ...(idem && { "idempotency-key": idem }) },
    });
    const raw = await res.text();
    let json: any = null;
    try { json = JSON.parse(raw); } catch { /* shown as no JSON */ }
    all.push({ name, status: res.status, lines: json === null ? [`no JSON, ${raw.length} characters`] : shape(json) });
    return json;
  }
  const pay = (body: object, idem: string = randomUUID()) => ["POST", "/payments", body, idem] as const;
  /** Asks until it is over and notes each state with the seconds since the payment. */
  async function follow(name: string, id: string, start: number, limit = 90_000) {
    const seen: string[] = [];
    for (;;) {
      const res = await fetch(`${base}/payments/${id}`, { headers: { authorization: `Bearer ${key}` } });
      const p: any = await res.json();
      const now = `${p.status}${p.card_id ? "+card" : ""}`;
      if (seen.at(-1)?.split(" ")[0] !== now) seen.push(`${now} ${((Date.now() - start) / 1000).toFixed(1)}s`);
      const over = !["waiting", "paid", "processing"].includes(p.status);
      if (over || Date.now() - start > limit) {
        all.push({ name, status: res.status, lines: [`states: ${seen.map((s) => s.split(" ")[0]).join(" > ")}`, ...shape(p)] });
        console.log(`  ${name}: ${seen.join(" > ")}`);
        return p;
      }
      await sleep(700);
    }
  }

  await call("prices", "GET", "/pricing");
  await call("balance", "GET", "/balance");
  await call("wrong key", "GET", "/balance", undefined, undefined, "vbd_test_nosuchkey");
  await call("unknown payment", "GET", `/payments/${randomUUID()}`);
  await call("unknown card", "GET", "/cards/pp_nosuchcard");
  await call("unknown address", "GET", "/nosuchthing");

  // An online card.
  const [idem, ref] = [randomUUID(), randomUUID()];
  const order = { type: "card", card_type: "online", amount_usd: 5, client_ref: ref };
  const first = await call("order online", ...pay(order, idem));
  const again = await call("order online, same key", ...pay(order, idem));
  const other = await call("order online, same key, other amount", ...pay({ ...order, amount_usd: 6 }, idem));
  all.push({ name: "same key", status: 0, lines: [`same payment: ${first.id === again?.id}`, `same payment with another amount: ${first.id === other?.id}`] });
  await call("payment waiting", "GET", `/payments/${first.id}`);
  let start = Date.now();
  await call("pay", "POST", `/sandbox/payments/${first.id}/pay`, {});
  const done = await follow("online completed", first.id, start);
  await call("pay twice", "POST", `/sandbox/payments/${first.id}/pay`, {});
  await call("order online, same key, after it was paid", ...pay(order, idem));
  const list = await call("list of payments", "GET", "/payments?limit=2");
  all.push({ name: "newest first", status: 0, lines: [String(list.data?.[0]?.id === first.id)] });
  const id = done.card_id;
  await call("card online", "GET", `/cards/${id}`);
  await call("card online, details", "GET", `/cards/${id}?reveal=true`);
  await call("codes", "GET", `/cards/${id}/codes`);
  await call("wallet link, online", "POST", `/cards/${id}/wallet-code`, {});
  await call("transactions, only the load", "GET", `/cards/${id}/transactions`);
  await call("freeze", "POST", `/cards/${id}/freeze`, {});
  await call("freeze again", "POST", `/cards/${id}/freeze`, {});
  await call("card frozen", "GET", `/cards/${id}`);
  const buy = (name: string, amount: number, outcome?: string) => call(name, "POST", `/sandbox/cards/${id}/transactions`, { merchant: "Test shop", amount_usd: amount, outcome });
  await buy("buy when frozen", 1);
  await call("card frozen, details", "GET", `/cards/${id}?reveal=true`);
  await call("top-up of a frozen card", ...pay({ type: "topup", card_id: id, amount_usd: 5, client_ref: ref }));
  await call("unfreeze", "POST", `/cards/${id}/unfreeze`, {});
  await call("unfreeze again", "POST", `/cards/${id}/unfreeze`, {});
  await buy("buy 0.10", 0.1);
  await buy("buy 0.20", 0.2);
  await buy("buy, declined", 1, "declined");
  await buy("buy too much", 500);
  await call("card after buying", "GET", `/cards/${id}`);
  await call("transactions", "GET", `/cards/${id}/transactions`);

  // Loads.
  const load = await call("top-up 10.01", ...pay({ type: "topup", card_id: id, amount_usd: 10.01, client_ref: ref }));
  start = Date.now();
  await call("pay the top-up", "POST", `/sandbox/payments/${load.id}/pay`, {});
  await follow("top-up completed", load.id, start);
  await call("card after the top-up", "GET", `/cards/${id}`);
  await call("ledger", "GET", "/ledger?limit=500");
  const ledger = await (await fetch(`${base}/ledger?limit=500`, { headers: { authorization: `Bearer ${key}` } })).json() as any;
  all.push({ name: "ledger rows of this customer", status: 0, lines: ledger.data.filter((r: any) => r.client_ref === ref).map((r: any) => `${r.type} ${r.amount_usd} ${r.status} card ${r.card_id !== null}`) });

  await call("top-up too small", ...pay({ type: "topup", card_id: id, amount_usd: 4.99, client_ref: ref }));
  await call("top-up with 3 decimals", ...pay({ type: "topup", card_id: id, amount_usd: 7.123, client_ref: ref }));
  await call("top-up of an unknown card", ...pay({ type: "topup", card_id: "pp_nosuchcard", amount_usd: 20, client_ref: ref }));

  // A standard card.
  const standard = { type: "card", card_type: "standard", amount_usd: 10, client_ref: ref };
  await call("standard without a phone", ...pay(standard));
  await call("standard, bad phone", ...pay({ ...standard, phone: "+1234" }));
  await call("standard too small", ...pay({ ...standard, amount_usd: 9, phone: "+14155550123" }));
  const s = await call("order standard", ...pay({ ...standard, phone: "+14155550123" }));
  start = Date.now();
  await call("pay standard", "POST", `/sandbox/payments/${s.id}/pay`, {});
  const { card_id: sid } = await follow("standard completed", s.id, start);
  await call("card switching on", "GET", `/cards/${sid}`);
  await call("details when switching on", "GET", `/cards/${sid}?reveal=true`);
  await call("wallet link when switching on", "POST", `/cards/${sid}/wallet-code`, {});
  await call("codes when switching on", "GET", `/cards/${sid}/codes`);
  await call("transactions when switching on", "GET", `/cards/${sid}/transactions`);
  await call("freeze when switching on", "POST", `/cards/${sid}/freeze`, {});
  await call("card after that freeze", "GET", `/cards/${sid}`);
  await call("unfreeze when switching on", "POST", `/cards/${sid}/unfreeze`, {});
  let on = false;
  for (; !on && Date.now() - start < 120_000; ) {
    await sleep(3000);
    on = !((await (await fetch(`${base}/cards/${sid}`, { headers: { authorization: `Bearer ${key}` } })).json()) as any).activation_pending;
  }
  console.log(`  standard card on after ${((Date.now() - start) / 1000).toFixed(0)} s: ${on}`);
  await call("card standard", "GET", `/cards/${sid}`);
  await call("card standard, details", "GET", `/cards/${sid}?reveal=true`);
  await call("wallet link", "POST", `/cards/${sid}/wallet-code`, {});

  // Does the sandbox have a way to make a payment fail? None is described, so these are guesses.
  for (const [name, body] of [["pay with outcome failed", { outcome: "failed" }], ["pay too little", { amount_usd: 1, received_usdc: 1 }]] as const) {
    const p = await call(`order for: ${name}`, ...pay({ type: "topup", card_id: id, amount_usd: 5, client_ref: ref }));
    start = Date.now();
    await call(name, "POST", `/sandbox/payments/${p.id}/pay`, body);
    await follow(`end of: ${name}`, p.id, start);
  }
  const big = await call("top-up of 800", ...pay({ type: "topup", card_id: id, amount_usd: 800, client_ref: ref }));
  start = Date.now();
  await call("pay the 800", "POST", `/sandbox/payments/${big.id}/pay`, {});
  await follow("end of the 800", big.id, start, 30_000);
  return all;
}

const queue = createQueue(BASE);
await new Promise<void>((ok) => queue.listen(0, "127.0.0.1", ok));
const fake = await startFakeVibed({ port: 0, settings: { activation_ms: 30_000 } });
try {
  console.log("Sandbox");
  const real = await walk(`http://127.0.0.1:${(queue.address() as AddressInfo).port}`, KEY);
  console.log("Stand-in");
  const ours = new Map((await walk(fake.url, "vbd_test_compare")).map((a) => [a.name, a]));
  for (const a of real) {
    const b = ours.get(a.name)!;
    const [left, right] = [a.lines.filter((l) => !b.lines.includes(l)), b.lines.filter((l) => !a.lines.includes(l))];
    console.log(`\n## ${a.name}: ${a.status}${a.status === b.status ? "" : ` (stand-in ${b.status})`}${left.length + right.length ? "" : "  same"}`);
    for (const l of left) console.log(`  sandbox   ${l}`);
    for (const l of right) console.log(`  stand-in  ${l}`);
  }
} finally {
  queue.close();
  queue.closeAllConnections();
  await fake.close();
}
