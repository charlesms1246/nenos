// The worst day, in the order of the runbook: the signer, the Vibed key and the webhook secret are stolen, with the alarm watching.
// Ports are moved by 2900; the alarm uses 7340 and up. Takes about two minutes.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { client, kit } from "../card-service/modules.ts";
import { startLocal } from "../../apps/card-service/dev/local.ts";
import { buildLoad, coSign, rpcChain } from "../../apps/card-service/src/chain.ts";
import { sign as webhookSignature } from "../fake-vibed/server.mjs";

const file = (path: string) => new URL(`../../${path}`, import.meta.url).pathname;
const dir = mkdtempSync(join(tmpdir(), "nenos-breakin-"));
const children: ChildProcess[] = [];
const [RELAY, PAGER] = [7340, 7341];
const STATE = join(dir, "alarm.db");
const got: string[] = [];
const pager = createServer(async (req, res) => {
  got.push(JSON.parse(Buffer.concat(await req.toArray()).toString()).text);
  res.end();
});
let local: Awaited<ReturnType<typeof startLocal>>;
before(async () => {
  local = await startLocal({ quiet: true, shift: 2900, fast: true });
  await new Promise<void>((done) => pager.listen(PAGER, "127.0.0.1", done));
}, { timeout: 180_000 });
after(async () => {
  for (const child of children) child.kill();
  pager.closeAllConnections();
  pager.close();
  rmSync(dir, { recursive: true, force: true });
  await local?.stop();
});

async function until(what: string, check: () => Promise<boolean> | boolean, seconds = 60) {
  for (let i = 0; i < seconds * 4; i++) {
    if (await Promise.resolve().then(check).catch(() => false)) return;
    await sleep(250);
  }
  assert.fail(`never happened: ${what}\npages: ${got.join("\n")}\n${local.log()}`);
}
function start(args: string[], env: Record<string, string>) {
  const child = spawn(process.execPath, args, { env: { PATH: process.env.PATH, ...env }, stdio: ["pipe", "pipe", "pipe"] });
  children.push(child);
  const out = { text: "", ended: new Promise<number | null>((done) => child.once("close", done)), stop: async () => { child.kill(); await out.ended; }, child };
  for (const s of [child.stdout, child.stderr]) s.on("data", (d) => (out.text += d));
  return out;
}
const startRelay = async (key: string) => {
  const relay = start([file("apps/alarm/src/relay.ts")], { VIBED_BASE_URL: local.fake.url, VIBED_API_KEY: key, RELAY_TOKEN: "t", RELAY_FILE: join(dir, "relay.db"), PORT: `${RELAY}` });
  await until("relay", () => /relay on port/.test(relay.text), 20);
  return relay;
};
const startAlarm = (...command: string[]) => start([file("apps/alarm/src/main.ts"), ...command], {
  SOLANA_RPC_URL: local.rpc, USDC_MINT: local.mint, RELAY_URL: `http://127.0.0.1:${RELAY}`, RELAY_TOKEN: "t", STATE_FILE: STATE, PAGER_URL: `http://127.0.0.1:${PAGER}`, ROUND_SECONDS: "3",
});
const incident = async (args: string[], answer = "") => {
  const tool = start([file("apps/card-service/src/incident.ts"), ...args], local.settings);
  tool.child.stdin!.end(answer);
  return { code: await tool.ended, out: tool.text };
};

test("the break-in runbook from start to finish", { timeout: 500_000 }, async (t) => {
  const rpc = kit.createSolanaRpc(local.rpc);
  const chain = rpcChain(rpc as any, local.mint);
  const [owner, ada, ben, cleo, thief] = await Promise.all([1, 2, 3, 4, 5].map(() => kit.generateKeyPairSigner()));
  type Who = typeof owner;
  const call = async (token: string | null, method: string, path: string, body?: object) => {
    const res = await fetch(local.api + path, { method, headers: token ? { authorization: `Bearer ${token}` } : {}, body: body && JSON.stringify(body) });
    return { ok: res.ok, ...((await res.json()) as any) };
  };
  const wire = async (who: Who, tx: Uint8Array) => new Uint8Array(kit.getTransactionEncoder().encode(await kit.partiallySignTransaction([who.keyPair], kit.getTransactionDecoder().decode(tx))));
  const sign = async (who: Who, tx: string) => ({ tx: Buffer.from(await wire(who, Buffer.from(tx, "base64"))).toString("base64") });
  const login = async (who: Who) => {
    const { message } = await call(null, "POST", "/signin/challenge", { wallet: who.address });
    const [s] = await who.signMessages([kit.createSignableMessage(message)]);
    return (await call(null, "POST", "/signin", { message, signature: Buffer.from(s![who.address]!).toString("base64") })).token as string;
  };
  const usdc = async (of: any) => chain.usdc(of);
  const vibed = (key: string, method: string, path: string) => fetch(local.fake.url + path, { method, headers: { authorization: `Bearer ${key}` }, ...(method === "POST" && { body: "{}" }) }).then(async (r) => ({ http: r.status, ...((await r.json()) as any) }));
  const paged = (what: RegExp) => got.filter((x) => what.test(x)).length;

  // ---- A normal day. Three people in three seats.
  let o = await login(owner);
  const change = async (body: object, done: () => Promise<boolean>) => {
    const p = await call(o, "POST", "/changes", { org, ...body });
    assert.ok(p.ok, p.error);
    await call(o, "POST", `/changes/${p.id}/submit`, await sign(owner, p.tx));
    org ??= p.org;
    await until(JSON.stringify(body), done);
  };
  let org: any;
  await change({ kind: "createOrg", limit: "1000", signMax: "500", holder: null }, async () => (await chain.org(org)) !== null);
  for (const [i, who] of [ada, ben, cleo].entries()) {
    await change({ kind: "createSeat", parent: 0, limit: "300", signMax: "200", canManage: false }, async () => (await chain.org(org))!.nextSeat === i + 2);
    await change({ kind: "setHolder", seat: i + 1, holder: who.address }, async () => (await chain.seat(org, i + 1)).holder === who.address);
  }
  await local.fund(org, { usdc: "900" });
  let relay = await startRelay("vbd_test_relay");
  let alarm = startAlarm();
  await until("first round", () => /Watching the program:/.test(alarm.text), 30);

  const newCard = { type: "online" };
  const [a, b, c] = [await login(ada), await login(ben), await login(cleo)];
  const order = async (who: Who, token: string, seat: number, body: object) => {
    const id = randomUUID();
    const p = await call(token, "POST", "/loads", { id, org, seat, ...body });
    assert.equal(p.status, "sign", p.error);
    await call(token, "POST", `/loads/${id}/submit`, await sign(who, p.tx));
    return { id, reaches: (state: string) => until(`${id} ${state}`, async () => (await call(token, "GET", `/loads/${id}`)).state === state) };
  };
  await (await order(ada, a, 1, { onCard: "20", newCard })).reaches("completed");
  const card = (await local.fake.control("/state") as any).cards[0].id;
  assert.equal((await vibed("vbd_test_local", "GET", `/cards/${card}?reveal=true`)).http, 200, "the thief can read card numbers with the stolen key");

  // ---- The theft. The program cannot tell the thief's address from Vibed's.
  const since = new Date(Date.now() - 60_000).toISOString();
  const old = await kit.createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(readFileSync(local.settings.SIGNER_KEY_FILE!, "utf8"))));
  const oldSecret = local.settings.VIBED_WEBHOOK_SECRET!;
  const steal = async () => {
    const payAddress = (await kit.generateKeyPairSigner()).address;
    const path = await chain.seatPath(org, 1);
    const tx = await buildLoad({
      service: old.address, human: ada.address, org, mint: local.mint, payAddress, path: [1, 0], amount: 50_000_000n, holderSeq: path[0]!.holderSeq, signerIndex: 0, lifetime: await chain.lifetime(),
    });
    await chain.send((await coSign(tx, await wire(ada, tx), ada.address, old)).tx);
    await until("theft", async () => (await chain.record(payAddress)) !== null, 20);
    return payAddress;
  };
  /** Our own USDC, taken by the thief with the old key. */
  const move = async (to: any, amount: bigint) => {
    const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" as any, u64 = (n: bigint) => new Uint8Array(new BigUint64Array([n]).buffer);
    const instructions = [
      { programAddress: TOKEN, data: new Uint8Array([3, ...u64(amount)]), accounts: [{ address: await client.findUsdcAccount(old.address, local.mint), role: 1 }, { address: await client.findUsdcAccount(to, local.mint), role: 1 }, { address: old.address, role: 2 }] },
    ];
    const message = kit.appendTransactionMessageInstructions(instructions as any, kit.setTransactionMessageLifetimeUsingBlockhash(await chain.lifetime() as any, kit.setTransactionMessageFeePayer(old.address, kit.createTransactionMessage({ version: "legacy" }))));
    await chain.send(new Uint8Array(kit.getTransactionEncoder().encode(await kit.partiallySignTransaction([old.keyPair], kit.compileTransaction(message as any)))));
  };
  await local.fund(thief.address, { usdc: "1" });
  const stolen = [await steal()];
  await move(thief.address, (await usdc(old.address)) - 5_000_000n);
  await until("float gone", async () => (await usdc(old.address)) === 5_000_000n);
  await until("page about the theft", () => paged(new RegExp(`NOT A VIBED PAYMENT.*${stolen[0]}`)) === 1);

  // What is under way at that moment: a debt that the empty float cannot pay, an order that Vibed has not decided, and a price that nobody has signed.
  await local.fake.control("/next", { outcome: "failed" });
  const debt = await order(ada, a, 1, { onCard: "30" });
  await debt.reaches("owed");
  await local.fake.control("/next", { outcome: "stuck" });
  await (await order(ben, b, 2, { onCard: "10", newCard })).reaches("landed");
  const bensOrder = async () => (await local.fake.control("/state") as any).payments.find((p: any) => p.plan?.outcome === "stuck");
  await until("Vibed works on Ben's order", async () => (await bensOrder()).status === "processing");
  const waiting = { id: randomUUID(), org, seat: 3, onCard: "10", newCard };
  const price = await call(c, "POST", "/loads", waiting);
  assert.equal(price.status, "sign", price.error);

  // ---- Stop the card service first.
  await local.stopCards();

  // ---- 1. The Vibed key, the relay's key and the webhook secret.
  await local.fake.control("/settings", { revoked_keys: ["vbd_test_local", "vbd_test_relay"], webhook_secret: "whsec_new" });
  assert.equal((await vibed("vbd_test_local", "GET", `/cards/${card}?reveal=true`)).http, 401, "the old Vibed key still works");
  await until("the alarm says that it is blind", () => paged(/Cannot check the load to .*the relay answered 503/) > 0);
  stolen.push(await steal()); // the signer is still the thief's
  await relay.stop();
  relay = await startRelay("vbd_test_relay_2");
  await until("the theft from the blind time", () => paged(new RegExp(`NOT A VIBED PAYMENT.*${stolen[1]}`)) === 1);

  // ---- 2. The signer, the float, the alarm.
  const fresh = await local.keyFile("service-2.json");
  const changed = await incident(["set-signer", "--new", fresh.signer.address, "--admin", local.adminKey], "yes\n");
  assert.equal(changed.code, 0, changed.out);
  await assert.rejects(steal(), "the stolen signer still works");
  await local.fund(fresh.signer.address, { usdc: "100" });
  const moved = await incident(["move-float", "--from", local.settings.SIGNER_KEY_FILE!, "--new", fresh.signer.address], "yes\n");
  assert.equal(moved.code, 0, moved.out);
  assert.equal((await rpc.getBalance(old.address, { commitment: "confirmed" }).send()).value, 0n, moved.out);
  await until("float moved", async () => (await usdc(fresh.signer.address)) === 105_000_000n && (await usdc(old.address)) === 0n);

  const SIGNER = /the card service's signer changed/;
  await until("page about the signer", () => paged(SIGNER) === 1);
  await alarm.stop();
  alarm = startAlarm();
  await until("a restarted alarm that was told nothing", () => paged(SIGNER) === 2);
  await alarm.stop();
  alarm = startAlarm("accept");
  await until("accepted", () => alarm.text.includes(`Watching the card service's signer: ${fresh.signer.address}`));
  await alarm.stop();
  alarm = startAlarm();
  const db = new DatabaseSync(STATE, { readOnly: true });
  t.after(() => db.close());
  assert.equal(db.prepare("select value from setting where name = ?").get("the card service's signer")!.value, fresh.signer.address);

  // ---- 3. Freeze everything.
  const withOldKey = await incident(["freeze-all"]);
  assert.equal(withOldKey.code, 1);
  assert.match(withOldKey.out, new RegExp(`STILL USABLE.*${card}`), "freeze-all with the revoked key must not look like a success");
  local.settings.VIBED_API_KEY = "vbd_test_new";
  const first = await incident(["freeze-all"]);
  assert.equal(first.code, 1);
  assert.match(first.out, /STILL USABLE: order /, "Ben's order may still become a card");
  assert.ok(!first.out.includes(card));
  const undecided = await bensOrder();
  await local.fake.control(`/payments/${undecided.id}`, { outcome: "failed" });
  const second = await incident(["freeze-all"]);
  assert.equal(second.code, 0, second.out);
  assert.equal((await vibed("vbd_test_new", "GET", `/cards/${card}`)).frozen, true);

  // ---- 4. What to tell the owner.
  const { out: report } = await incident(["report", "--since", since]);
  assert.match(report, new RegExp(`owner ${owner.address}`));
  for (const address of stolen) assert.match(report, new RegExp(`\\$50 not returned {2}NOT OURS {2}to ${address}`));
  assert.equal(report.match(/NOT OURS/g)!.length, 2, report);
  const adas = await chain.record((await local.fake.control("/state") as any).payments.find((p: any) => p.amount_usd === 30).pay_address);
  const bens = await chain.record(undecided.pay_address);
  assert.match(report, new RegExp(`we owe \\$${Number(adas!.amountLeft) / 1e6} to seat 1 `));
  assert.match(report, new RegExp(`"owed": \\$${Number(adas!.amountLeft + bens!.amountLeft) / 1e6}\\. .*${fresh.signer.address} holds \\$105\\.`));
  t.diagnostic(`the report before the service runs again:\n${report}`);

  // ---- 5. Settle. Only the running card service pays debts, so it starts here, with everything new.
  const vault = await usdc(org);
  local.settings.SIGNER_KEY_FILE = fresh.file;
  local.settings.VIBED_WEBHOOK_SECRET = "whsec_new";
  await local.startCards();
  await until("both debts are paid", async () => (await usdc(org)) === vault + adas!.amountLeft + bens!.amountLeft);
  await until("no debt left", async () => !/we owe/.test((await incident(["report", "--since", since])).out));
  for (const r of [adas, bens]) assert.equal((await chain.record(r!.payAddress))!.amountLeft, 0n);
  for (const address of stolen) assert.equal((await chain.record(address))!.amountLeft, 50_000_000n, "stolen money is not a debt that settles itself");

  // ---- Back to work.
  const hook = JSON.stringify({ id: "evt_x", type: "payment.completed", created_at: new Date().toISOString(), data: {} });
  const send = async (secret: string) => (await fetch(`${local.api}/webhooks/vibed`, { method: "POST", headers: { "x-vibed-signature": webhookSignature(hook, secret) }, body: hook })).status;
  assert.deepEqual([await send(oldSecret), await send("whsec_new")], [401, 200], "the old webhook secret still counts");

  o = await login(owner);
  const [a2, c2] = [await login(ada), await login(cleo)];
  assert.equal((await call(a2, "POST", "/loads", { id: randomUUID(), org, seat: 1, onCard: "20" })).ok, false, "a frozen card was loaded");
  assert.equal((await call(a2, "POST", `/orgs/${org}/seats/1/unfreeze`)).ok, false, "Ada undid the freeze of everything");
  assert.equal((await call(o, "POST", `/orgs/${org}/seats/1/unfreeze`)).frozen, false);
  await (await order(ada, a2, 1, { onCard: "20" })).reaches("completed");

  // The price from before was made with the old signer. It is refused, and asking again makes a good one of it.
  const stale = await call(c2, "POST", `/loads/${waiting.id}/submit`, await sign(cleo, price.tx));
  assert.match(stale.error, /before our key changed/);
  const again = await call(c2, "POST", "/loads", waiting);
  assert.equal(again.status, "sign", again.error);
  await call(c2, "POST", `/loads/${waiting.id}/submit`, await sign(cleo, again.tx));
  await until("Cleo's card", async () => (await call(c2, "GET", `/loads/${waiting.id}`)).state === "completed");

  // The thefts are dealt with. The running alarm stops repeating them.
  for (const address of stolen) {
    const accepted = startAlarm("accept-load", address);
    assert.equal(await accepted.ended, 0, accepted.text);
  }

  // The alarm has seen all of it, and has nothing to say about the honest part.
  await sleep(8000);
  assert.equal(paged(SIGNER), 2, "the accepted signer was reported again");
  const honest = got.filter((x) => !SIGNER.test(x) && !/^Cannot check/.test(x) && !stolen.some((s) => x.includes(s)));
  assert.deepEqual(honest, []);
});
