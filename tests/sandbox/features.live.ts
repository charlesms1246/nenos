// The features that need Vibed, on Vibed's own sandbox and devnet, through our card service as its own process.
//   set -a; . ./.env; set +a; node --test tests/sandbox/features.live.ts
// Costs about 0.03 test SOL. Needs `npm run devnet` in apps/card-service once. Only one run at a time: the sandbox loses requests that overlap.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { Address, KeyPairSigner } from "../../packages/client/node_modules/@solana/kit";
import { connect, createSeat, fetchMaybeConfig, fetchSeatPath, findConfigPda, findOrgPda, findUsdcAccount, getCreateOrgInstructionAsync, setHolder } from "../../packages/client/src/index.ts";
import { rpcChain } from "../../apps/card-service/src/chain.ts";
import { fromBase, toBase } from "../../apps/card-service/src/money.ts";
import { giveMoney } from "../../apps/card-service/dev/test-money.ts";
import { createQueue } from "../../apps/demo/src/queue.ts";
import { send } from "../../apps/demo/src/send.ts";
import { kit } from "../card-service/modules.ts";

const { createKeyPairSignerFromBytes, createSignableMessage, generateKeyPairSigner, getTransactionDecoder, getTransactionEncoder, partiallySignTransaction } = kit;
const { VIBED_API_KEY: KEY = "", VIBED_BASE_URL: BASE = "", PARTNER_FEE_BPS: FEE = "0" } = process.env;
const url = process.env.SOLANA_RPC_URL || "https://api.devnet.solana.com";
const file = (path: string) => new URL(`../../${path}`, import.meta.url).pathname;
const mint = "AE4KE6UtQam7D9Z82vqsa2b5cCY83DcBtGsqkLiuhVRe" as Address;
const PORT = 4660;
const api = `http://127.0.0.1:${PORT}`;
const SECRET = "whsec_of_this_test";
const dir = mkdtempSync(join(tmpdir(), "nenos-sandbox-"));
const rpc = connect(url);
const chain = rpcChain(rpc, mint);
const listen = (s: Server) => new Promise<string>((ok) => s.listen(0, "127.0.0.1", () => ok(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));

// ---- between the card service and the queue: notes what was asked, and lets a test act when Vibed has answered
type Seen = { method: string; path: string; status: number };
const seen: Seen[] = [];
/** Runs after Vibed has answered and before our service hears of it. Returning "lose" loses the answer. */
let hook: ((r: Seen, json: any) => Promise<object | "lose" | void>) | null = null;
let toQueue = "";
const middle = createServer(async (req, res) => {
  const body = Buffer.concat(await req.toArray());
  const headers: Record<string, string> = {};
  for (const name of ["authorization", "content-type", "idempotency-key"]) if (req.headers[name]) headers[name] = String(req.headers[name]);
  const answer = await fetch(toQueue + req.url, { method: req.method!, headers, ...(body.length && { body }) });
  let text = await answer.text();
  const r = { method: req.method!, path: req.url!, status: answer.status };
  seen.push(r);
  const changed = await hook?.(r, JSON.parse(text));
  if (changed === "lose") return req.socket.destroy();
  if (changed) text = JSON.stringify(changed);
  res.writeHead(answer.status, { "content-type": "application/json" }).end(text);
});
let queue: Server, vibedUrl: string;
const vibed = async (method: string, path: string, body?: object) => {
  const res = await fetch(vibedUrl + path, { method, headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" }, body: body && JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as any };
};

// ---- the card service
let service: ChildProcess | undefined, log = "", database = join(dir, "cards.db");
/** For error messages. A card number must not get into them, not even if our service logs one. */
const tail = () => log.slice(-1500).replace(/\d{12,19}/g, "[number]");
async function start() {
  service = spawn(process.execPath, [file("apps/card-service/src/main.ts")], {
    env: {
      PATH: process.env.PATH!, VIBED_BASE_URL: vibedUrl, VIBED_API_KEY: KEY, VIBED_WEBHOOK_SECRET: SECRET, PARTNER_FEE_BPS: FEE, SOLANA_RPC_URL: url,
      USDC_MINT: mint, SIGNER_KEY_FILE: file("keys/devnet-service.json"), DATABASE_FILE: database, SITE_NAME: "Nenos (test money)", SITE_ADDRESS: "http://localhost:3000", PORT: `${PORT}`,
    },
  });
  for (const s of [service.stdout, service.stderr]) s!.on("data", (d) => (log += d));
  for (let i = 0; !(await fetch(`${api}/session`).then(() => true, () => false)); i++) {
    if (i > 240 || service.exitCode !== null) throw new Error(`the card service did not start\n${tail()}`);
    await sleep(250);
  }
}
async function stop(signal: NodeJS.Signals = "SIGKILL") {
  if (!service || service.exitCode !== null || service.signalCode) return;
  const gone = new Promise((ok) => service!.once("exit", ok));
  service.kill(signal);
  await gone;
}
const row = (id: string) => {
  const db = new DatabaseSync(database, { readOnly: true });
  try { return db.prepare("select state, payment_id, pay_address, card_id, total from request where id = ?").get(id) as { state: string; payment_id: string; pay_address: string; card_id: string | null; total: number } | undefined; }
  finally { db.close(); }
};

const tokens = new Map<string, string>();
const signText = async (who: KeyPairSigner, message: string) => {
  const [signed] = await who.signMessages([createSignableMessage(message)]);
  return { message, signature: Buffer.from(signed![who.address]!).toString("base64") };
};
async function call(who: KeyPairSigner, method: string, path: string, body?: object): Promise<{ status: number; json: any }> {
  const ask = async (p: string, b?: object, token = "", m = "POST") => {
    const res = await fetch(api + p, { method: m, headers: { authorization: `Bearer ${token}` }, body: b && JSON.stringify(b) });
    return { status: res.status, json: (await res.json()) as any };
  };
  const signIn = async () => {
    const { json: { message } } = await ask("/signin/challenge", { wallet: who.address });
    tokens.set(who.address, (await ask("/signin", await signText(who, message))).json.token);
  };
  if (!tokens.has(who.address)) await signIn();
  const first = await ask(path, body, tokens.get(who.address), method);
  if (first.status !== 401) return first;
  await signIn(); // a restart forgets who was signed in
  return ask(path, body, tokens.get(who.address), method);
}
const ok = async (...args: Parameters<typeof call>) => {
  const { status, json } = await call(...args);
  assert.equal(status, 200, `${args[1]} ${args[2]}: ${json.error}\n${tail()}`);
  return json;
};
/** With a fresh signature, as a wallet does it. */
async function confirmed(who: KeyPairSigner, seat: number, action: string) {
  const { message } = await ok(who, "POST", `/orgs/${org}/seats/${seat}/confirm`, { action });
  return call(who, "POST", `/orgs/${org}/seats/${seat}/${action}`, await signText(who, message));
}
const signTx = async (who: KeyPairSigner, tx: string) => ({
  tx: Buffer.from(getTransactionEncoder().encode(await partiallySignTransaction([who.keyPair], getTransactionDecoder().decode(Buffer.from(tx, "base64"))))).toString("base64"),
});
async function until(who: KeyPairSigner, id: string, state: string, seconds = 150) {
  const states: string[] = [];
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(500)) {
    const r = await ok(who, "GET", `/loads/${id}`);
    if (states.at(-1) !== r.state) states.push(r.state);
    if (r.state === state) return states;
  }
  throw new Error(`the load went ${states.join(" > ")} and not to ${state}\n${tail()}`);
}
async function load(who: KeyPairSigner, seat: number, onCard: string, newCard?: object) {
  const id = randomUUID();
  const quote = await ok(who, "POST", "/loads", { id, org, seat, onCard, newCard });
  assert.equal(quote.status, "sign");
  await ok(who, "POST", `/loads/${id}/submit`, await signTx(who, quote.tx));
  return { id, quote, states: await until(who, id, "completed") };
}
const spent = async (seat: number) => (await fetchSeatPath(rpc, org, seat)).map((s) => s.spent);
const card = async (who: KeyPairSigner, seat: number) => ok(who, "GET", `/orgs/${org}/seats/${seat}/card`);
const buy = async (id: string, amount: number) => (await vibed("POST", `/sandbox/cards/${id}/transactions`, { merchant: "Test shop", amount_usd: amount })).json.transaction;
const paymentsFor = async (ref: string) => (await vibed("GET", "/payments?limit=200")).json.data.filter((p: any) => p.client_ref === ref);

let bank: KeyPairSigner, owner: KeyPairSigner, lead: KeyPairSigner, ana: KeyPairSigner, ben: KeyPairSigner, cleo: KeyPairSigner, org: Address;
before(async () => {
  assert.ok(KEY.startsWith("vbd_test_") && BASE, "a Vibed test key is needed");
  const read = async (path: string) => createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(readFileSync(file(path), "utf8"))));
  const signer = await read("keys/devnet-service.json");
  bank = await read("keys/demo-bank.json");
  const config = await fetchMaybeConfig(rpc, (await findConfigPda())[0]);
  assert.ok(config.exists && config.data.signer === signer.address, "devnet is not set up");
  queue = createQueue(BASE);
  toQueue = await listen(queue);
  vibedUrl = await listen(middle);

  [owner, lead, ana, ben, cleo] = await Promise.all([1, 2, 3, 4, 5].map(() => generateKeyPairSigner())) as [KeyPairSigner, KeyPairSigner, KeyPairSigner, KeyPairSigner, KeyPairSigner];
  const terms = { limit: toBase("300"), signMax: toBase("100") };
  const orgId = BigInt(Date.now());
  [org] = await findOrgPda({ orgId });
  await send(rpc, [await getCreateOrgInstructionAsync({ owner, payer: bank, mint, orgId, limit: toBase("900"), signMax: toBase("900"), holder: lead.address })], [bank, owner]);
  await send(rpc, await Promise.all([1, 2, 3].map((seatId) => createSeat({ authority: owner, payer: bank, org, seatId, parentPath: [0], canManage: false, ...terms }))), [bank, owner]);
  await send(rpc, await Promise.all([ana, ben, cleo].map((p, i) => setHolder({ authority: owner, org, seatId: i + 1, above: [], holder: p.address }))), [bank, owner]);
  await send(rpc, await giveMoney(bank, mint, org, { usdc: "900" }), [bank], "finalized");
  await start();
}, { timeout: 240_000 });
after(async () => {
  hook = null;
  await stop("SIGTERM");
  for (const s of [middle, queue]) { s?.close(); s?.closeAllConnections(); }
  rmSync(dir, { recursive: true, force: true });
});

let anas: string, bens: string;
test("Q-1, Q-2: an online card is ordered from the vault, with its full price shown before signing", { timeout: 240_000 }, async (t) => {
  const { id, quote, states } = await load(ana, 1, "20.01", { type: "online" });
  const { price, total } = quote;
  const r = row(id)!;
  const asked = (await vibed("GET", `/payments/${r.payment_id}`)).json;
  t.diagnostic(`${states.join(" > ")}; Vibed asked ${asked.pay_amount}, shown ${total} = ${price.onCard} + ${price.cardPrice} + ${price.vibedFee} + ${price.ourFee}`);
  assert.equal(total, String(asked.pay_amount));
  const parts = [price.onCard, price.cardPrice, price.vibedFee, price.ourFee].reduce((sum, p) => sum + toBase(p), 0n);
  assert.ok(toBase(total) - parts >= 0n && toBase(total) - parts < 10_000n, "the parts are not the total");
  assert.ok(toBase(price.cardPrice) > 0n);
  assert.deepEqual(await spent(1), [toBase(total), toBase(total)], "the card's price did not count towards both limits");
  const view = await card(ana, 1);
  anas = view.card.id;
  assert.deepEqual([view.card.type, view.card.balance, view.card.switchingOn, view.card.frozen], ["online", "20.01", false, false]);
  assert.match(view.card.last4, /^\d{4}$/);
});

test("Q-1: a standard card shows that it is switching on until it works", { timeout: 300_000 }, async (t) => {
  const id = randomUUID();
  const quote = await ok(ben, "POST", "/loads", { id, org, seat: 2, onCard: "10", newCard: { type: "standard", phone: "+14155550123" } });
  await ok(ben, "POST", `/loads/${id}/submit`, await signTx(ben, quote.tx));
  await until(ben, id, "switching");
  const during = await card(ben, 2);
  bens = during.card.id;
  assert.equal(during.card.switchingOn, true);
  assert.deepEqual([during.card.last4, during.card.balance], [null, null]);
  for (const action of ["reveal", "walletLink"]) t.diagnostic(`${action} while switching on: ${JSON.stringify(await confirmed(ben, 2, action).then(({ status, json }) => ({ status, error: json.error })))}`);
  const second = await call(ben, "POST", "/loads", { id: randomUUID(), org, seat: 2, onCard: "10" });
  assert.equal(second.json.error, "This card is still switching on.");
  await until(ben, id, "completed");
  assert.equal((await card(ben, 2)).card.switchingOn, false);
});

test("Q-2: a card that is there is loaded again", { timeout: 200_000 }, async () => {
  const before = await spent(1);
  const { quote } = await load(ana, 1, "7.13");
  assert.equal(quote.price.cardPrice, "0");
  assert.deepEqual(await spent(1), before.map((s) => s + toBase(quote.total)));
  assert.equal((await card(ana, 1)).card.balance, "27.14");
});

test("Q-4: details and the wallet link reach only the holder, after a fresh signature, and are kept nowhere", { timeout: 120_000 }, async (t) => {
  const forms: string[] = [];
  const secret: string[] = [];
  for (const [who, seat] of [[ana, 1], [ben, 2]] as const) {
    const { status, json } = await confirmed(who, seat, "reveal");
    assert.equal(status, 200);
    assert.match(json.number, /^\d{16}$/);
    assert.match(json.cvv, /^\d{3}$/);
    assert.match(json.expiry, /^\d\d\/\d\d$/);
    secret.push(json.number);
    forms.push(`seat ${seat}: ${Object.keys(json).join(", ")}`);
    const codes = await confirmed(who, seat, "codes");
    assert.deepEqual([codes.status, codes.json.codes], [200, []]);
  }
  const link = await confirmed(ben, 2, "walletLink");
  assert.equal(link.status, 200);
  assert.ok(link.json.link?.startsWith("https://"), "no wallet link");
  secret.push(link.json.link);
  const online = await confirmed(ana, 1, "walletLink");
  t.diagnostic(`${forms.join("; ")}; wallet link of an online card: ${online.status} ${online.json.error}`);

  assert.equal((await confirmed(lead, 1, "reveal")).status, 403, "someone above saw the details");
  assert.equal((await call(ana, "POST", `/orgs/${org}/seats/1/reveal`, {})).status >= 400, true, "no signature was needed");
  const { message } = await ok(ana, "POST", `/orgs/${org}/seats/1/confirm`, { action: "reveal" });
  const once = await signText(ana, message);
  assert.equal((await call(ana, "POST", `/orgs/${org}/seats/1/reveal`, once)).status, 200);
  assert.ok((await call(ana, "POST", `/orgs/${org}/seats/1/reveal`, once)).status >= 400, "one signature worked twice");

  const kept = log + ["", "-wal"].map((end) => (existsSync(database + end) ? readFileSync(database + end).toString("latin1") : "")).join("");
  assert.ok(kept.includes(anas), "looked in the wrong place"); // the card's id is there
  assert.equal(secret.some((s) => kept.includes(s)), false, "a secret is in the log or the database");
});

test("Q-5: a frozen card is declined, and a freeze from above stays", { timeout: 120_000 }, async () => {
  assert.equal((await buy(anas, 1)).status, "success");
  await ok(ana, "POST", `/orgs/${org}/seats/1/freeze`);
  assert.equal((await buy(anas, 1)).status, "declined");
  await ok(ana, "POST", `/orgs/${org}/seats/1/unfreeze`);
  assert.equal((await buy(anas, 1)).status, "success");
  await ok(lead, "POST", `/orgs/${org}/seats/1/freeze`);
  assert.equal((await call(ana, "POST", `/orgs/${org}/seats/1/unfreeze`)).status, 403);
  const { card: c, purchases } = await card(ana, 1);
  assert.deepEqual([c.frozen, c.frozenBy, c.balance], [true, "above", "25.14"]);
  assert.deepEqual(purchases.rows.slice(0, 3).map((r: any) => [r.status, r.amountUsd]), [["success", "-1"], ["declined", "-1"], ["success", "-1"]]);
  assert.equal((await call(ana, "POST", "/loads", { id: randomUUID(), org, seat: 1, onCard: "7" })).json.error, "This card is frozen.");
  await ok(lead, "POST", `/orgs/${org}/seats/1/unfreeze`);
  assert.equal((await buy(anas, 1)).status, "success");
});

test("Q-3, C-12: a forged event changes nothing, a signed one is accepted, and only our own transaction is sent", { timeout: 120_000 }, async () => {
  const [one, two] = [randomUUID(), randomUUID()];
  const first = await ok(ana, "POST", "/loads", { id: one, org, seat: 1, onCard: "6" });
  const other = await ok(ana, "POST", "/loads", { id: two, org, seat: 1, onCard: "5" });
  const mixed = await call(ana, "POST", `/loads/${one}/submit`, await signTx(ana, other.tx));
  assert.match(mixed.json.error, /^Not sent/);
  assert.equal(row(one)!.state, "quoted");

  const event = JSON.stringify({ id: "evt_1", type: "payment.completed", created_at: new Date().toISOString(), data: { payment: { id: row(one)!.payment_id, status: "completed" } } });
  const post = (secret: string) => fetch(`${api}/webhooks/vibed`, { method: "POST", body: event, headers: { "x-vibed-signature": createHmac("sha256", secret).update(event).digest("hex") } });
  assert.equal((await post("wrong")).status, 401);
  assert.equal((await post(SECRET)).status, 200);
  await sleep(6000); // a sweep
  assert.equal(row(one)!.state, "quoted", "an event counted as a payment");
  assert.ok(first.tx);
});

test("C-11: stopped hard at three moments, and once put back from an old copy, a load is paid once", { timeout: 400_000 }, async (t) => {
  const id = randomUUID();
  const ask = { id, org, seat: 3, onCard: "12", newCard: { type: "online" } };
  const stops: string[] = [];
  const stopOnce = (name: string, when: (r: Seen) => boolean) => {
    hook = async (r) => {
      if (!when(r)) return;
      hook = null;
      stops.push(name);
      await stop();
      return "lose";
    };
  };

  stopOnce("payment made, answer lost", (r) => r.method === "POST" && r.path === "/payments");
  await assert.rejects(call(cleo, "POST", "/loads", ask));
  assert.deepEqual(stops, ["payment made, answer lost"]);
  await start();
  const quote = await ok(cleo, "POST", "/loads", ask);
  assert.equal((await paymentsFor(id)).length, 1, "a second payment was made");
  for (const end of ["", "-wal"]) if (existsSync(database + end)) copyFileSync(database + end, join(dir, `old.db${end}`));

  const signed = await signTx(cleo, quote.tx);
  stopOnce("paid at Vibed, answer lost", (r) => r.path.endsWith("/pay"));
  await ok(cleo, "POST", `/loads/${id}/submit`, signed);
  await stop();
  stops.push("sent to Solana");
  await start();
  for (let i = 0; stops.length < 3; i++) { assert.ok(i < 240, `never paid\n${tail()}`); await sleep(500); }
  await start();
  await until(cleo, id, "completed");
  const once = async (when: string) => {
    assert.deepEqual((await spent(3))[0], toBase(quote.total), when);
    const view = await card(cleo, 3);
    assert.equal(view.card.balance, "12", when);
    assert.equal((await paymentsFor(id)).length, 1, when);
  };
  await once("after the stops");

  // The database is lost, and the newest copy is from before the load was signed.
  await stop();
  database = join(dir, "old.db");
  assert.equal(row(id)!.state, "quoted");
  await start();
  await until(cleo, id, "completed");
  await once("after the old copy");
  assert.ok(await chain.record(row(id)!.pay_address as Address), "the load record is gone before 48 hours");
  t.diagnostic(`stopped at: ${stops.join("; ")}`);
  database = join(dir, "old.db");
});

test("C-10, C-17: a load that ends as failed goes back to the vault once, and its limit with it (the word 'failed' is ours)", { timeout: 300_000 }, async (t) => {
  const [limits, vault] = [await spent(3), await chain.usdc(org)];
  const id = randomUUID();
  const quote = await ok(cleo, "POST", "/loads", { id, org, seat: 3, onCard: "9" });
  hook = async (r, json) => (r.method === "GET" && json.client_ref === id && json.status === "completed" ? { ...json, status: "failed", error: "Refused" } : undefined);
  await ok(cleo, "POST", `/loads/${id}/submit`, await signTx(cleo, quote.tx));
  let line: any = null, charged: bigint[] = [];
  for (const end = Date.now() + 150_000; Date.now() < end && (await ok(cleo, "GET", `/loads/${id}`)).state !== "returned"; await sleep(300)) {
    const { owed } = await ok(cleo, "GET", `/orgs/${org}/owed`);
    if (owed.length && !line) [line, charged] = [owed[0], await spent(3)];
  }
  assert.equal(line?.amount, quote.total, `the debt was not shown\n${tail()}`);
  assert.deepEqual(charged, limits.map((s) => s + toBase(quote.total)), "the limit came back before the money");
  assert.deepEqual((await ok(cleo, "GET", `/orgs/${org}/owed`)).owed, []);
  assert.deepEqual(await spent(3), limits);
  assert.equal(await chain.usdc(org), vault);
  assert.equal((await paymentsFor(id)).length, 1, "it was tried again by itself");
  hook = null;
  t.diagnostic(`$${fromBase(toBase(quote.total))} owed and returned; rows in Vibed's ledger: ${(await vibed("GET", "/ledger?limit=500")).json.data.length}`);
});

test("Q-5: a leaver's card is frozen at Vibed and stays frozen", { timeout: 120_000 }, async () => {
  // The copy of the database knows only Ana and Ben from before, which is all this needs.
  const { status, json } = await confirmed(lead, 2, "removal");
  assert.equal(status, 200, json.error);
  assert.equal(json.cards[0].frozen, true);
  for (const who of [lead, ben]) assert.ok((await call(who, "POST", `/orgs/${org}/seats/2/unfreeze`)).status >= 400);
  assert.equal((await vibed("GET", `/cards/${bens}`)).json.frozen, true);
  assert.equal((await buy(bens, 1)).status, "declined");
});

test("Q-6: a number that Vibed refuses is said so, and what follows several refusals", { timeout: 120_000 }, async (t) => {
  await send(rpc, [await setHolder({ authority: owner, org, seatId: 2, above: [], holder: owner.address })], [bank, owner], "finalized");
  const order = (phone: string) => call(owner, "POST", "/loads", { id: randomUUID(), org, seat: 2, onCard: "10", newCard: { type: "standard", phone } });
  const answers: string[] = [];
  for (let i = 0; i < 4; i++) { const { status, json } = await order("+1234567"); answers.push(`${status} ${json.error ?? json.status}`); }
  const good = await order("+14155550124");
  t.diagnostic(`four bad numbers: ${[...new Set(answers)].join(" | ")}; then a good one: ${good.status} ${good.json.error ?? good.json.status}`);
  assert.deepEqual([...new Set(answers)], ["409 A working mobile number is needed for this card."]);
});
