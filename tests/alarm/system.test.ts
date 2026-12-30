// The alarm's own programs against a full local system, and then the owner's way out with all our servers gone.
// Uses ports 9299, 4410-4430 and 20310-20370, and 4440 and up for the alarm. Takes under a minute.
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { client, kit } from "../card-service/modules.ts";
import { startLocal } from "../../apps/card-service/dev/local.ts";
import { startFakeVibed } from "../fake-vibed/server.mjs";

const file = (path: string) => new URL(`../../${path}`, import.meta.url).pathname;
const dir = mkdtempSync(join(tmpdir(), "nenos-alarm-"));
const children: ChildProcess[] = [];
const closers: (() => unknown)[] = [];
let local: Awaited<ReturnType<typeof startLocal>>;
before(async () => { local = await startLocal({ quiet: true, shift: 400, fast: true }); }, { timeout: 180_000 });
after(async () => {
  for (const child of children) child.kill();
  for (const close of closers) await close();
  rmSync(dir, { recursive: true, force: true });
  await local?.stop();
});

const up = (url: string) => fetch(url).then(() => true, () => false);
async function until(what: string, check: () => Promise<boolean> | boolean, seconds = 100) {
  for (let i = 0; i < seconds * 4; i++) {
    if (await Promise.resolve().then(check).catch(() => false)) return;
    await sleep(250);
  }
  assert.fail(`never happened: ${what}`);
}
function start(script: string, env: Record<string, string>) {
  const child = spawn(process.execPath, [file(script)], { env: { PATH: process.env.PATH, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  children.push(child);
  const out = { child, text: "" };
  for (const s of [child.stdout, child.stderr]) s.on("data", (d) => (out.text += d));
  return out;
}
/** A relay and an alarm as they would run, and the pager they call. */
async function alarmOn(port: number, vibed: string, { failFirst = false, prepare = (_state: string) => {} } = {}) {
  const got: string[] = [];
  let refused = 0;
  const pager = createServer(async (req, res) => {
    const { text } = JSON.parse(Buffer.concat(await req.toArray()).toString());
    if (failFirst && refused++ === 0) return res.writeHead(500).end();
    got.push(text);
    res.end();
  });
  await new Promise<void>((done) => pager.listen(port + 1, "127.0.0.1", done));
  closers.push(() => { pager.closeAllConnections(); pager.close(); });
  const relay = start("apps/alarm/src/relay.ts", { VIBED_BASE_URL: vibed, VIBED_API_KEY: "vbd_test_relay", RELAY_TOKEN: "t", RELAY_FILE: ":memory:", PORT: `${port}` });
  await until("relay", () => up(`http://127.0.0.1:${port}/`), 20);
  const state = join(dir, `${port}.db`);
  prepare(state);
  const alarm = start("apps/alarm/src/main.ts", {
    SOLANA_RPC_URL: local.rpc, USDC_MINT: local.mint, RELAY_URL: `http://127.0.0.1:${port}`, RELAY_TOKEN: "t", STATE_FILE: state, PAGER_URL: `http://127.0.0.1:${port + 1}`, ROUND_SECONDS: "5",
  });
  await until(`first round\n${alarm.text}`, () => /Watching the program|changed from/.test(alarm.text), 30);
  return { got, alarm, relay };
}

test("the alarm watches a running system, and the owner empties the vault with every server stopped", { timeout: 500_000 }, async (t) => {
  const rpc = kit.createSolanaRpc(local.rpc);
  const pair = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
  const key = [...new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).slice(-32), ...new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))];
  writeFileSync(join(dir, "owner.json"), JSON.stringify(key), { mode: 0o600 });
  const owner = await kit.createKeyPairSignerFromBytes(new Uint8Array(key));
  const member = await kit.generateKeyPairSigner();
  type Who = typeof member;

  const call = async (token: string | null, method: string, path: string, body?: object) => {
    const res = await fetch(local.api + path, { method, headers: token ? { authorization: `Bearer ${token}` } : {}, body: body && JSON.stringify(body) });
    const answer = (await res.json()) as any;
    assert.ok(res.ok, `${method} ${path}: ${answer.error}`);
    return answer;
  };
  const sign = async (who: Who, tx: string) => {
    const signed = await kit.partiallySignTransaction([who.keyPair], kit.getTransactionDecoder().decode(Buffer.from(tx, "base64")));
    return { tx: Buffer.from(kit.getTransactionEncoder().encode(signed)).toString("base64") };
  };
  const login = async (who: Who) => {
    const { message } = await call(null, "POST", "/signin/challenge", { wallet: who.address });
    const [s] = await who.signMessages([kit.createSignableMessage(message)]);
    return (await call(null, "POST", "/signin", { message, signature: Buffer.from(s![who.address]!).toString("base64") })).token as string;
  };
  const [o, m] = [await login(owner), await login(member)];
  const change = async (body: object) => {
    const p = await call(o, "POST", "/changes", body);
    await call(o, "POST", `/changes/${p.id}/submit`, await sign(owner, p.tx));
    return p.org;
  };
  const seat = async (org: any, id: number) => (await client.fetchSeatPath(rpc, org, id))[0]!;
  const tokens = async (of: any) => BigInt((await rpc.getTokenAccountBalance(await client.findUsdcAccount(of, local.mint), { commitment: "confirmed" }).send()).value.amount);

  const org = await change({ kind: "createOrg", limit: "2000", signMax: "1000", holder: null });
  await until("company", async () => (await seat(org, 0)).active);
  await change({ kind: "createSeat", org, parent: 0, limit: "500", signMax: "200", canManage: false });
  await until("seat", async () => (await seat(org, 1)).active);
  await change({ kind: "setHolder", org, seat: 1, holder: member.address });
  await until("person", async () => (await seat(org, 1)).holder === member.address);
  await local.fund(org, { usdc: "1000" });

  const honest = await alarmOn(4440, local.fake.url);
  const load = async (body: object) => {
    const id = randomUUID();
    const p = await call(m, "POST", "/loads", { id, org, seat: 1, ...body });
    await call(m, "POST", `/loads/${id}/submit`, await sign(member, p.tx));
    await until(`load ${id}`, async () => (await call(m, "GET", `/loads/${id}`)).state === "completed");
  };
  await load({ onCard: "20", newCard: { type: "online" } });

  // This relay's key belongs to an account that knows none of our payments, as a theft would look.
  const other = await startFakeVibed({ port: 0 });
  closers.push(() => other.close());
  const blind = alarmOn(4450, other.url);
  // Someone changed the admin since the last round, and the pager fails once.
  const flaky = alarmOn(4460, local.fake.url, {
    failFirst: true,
    prepare(state) {
      const db = new DatabaseSync(state);
      db.exec("create table setting (name text primary key, value text not null) strict");
      db.prepare("insert into setting values ('the admin', ?)").run(member.address);
      db.close();
    },
  });

  await t.test("an unknown payment address reaches the pager", async () => {
    const { got } = await blind;
    await until("page", () => got.some((x) => /NOT A VIBED PAYMENT.*seat 1\.1/.test(x)), 20);
  });
  await t.test("normal use raises nothing, and the new card is noted", async () => {
    await until(`note\n${honest.alarm.text}`, () => /New card \S+ for seat 1\.1/.test(honest.alarm.text), 75);
    assert.deepEqual(honest.got, []);
  });
  await t.test("a change of admin is reported again after the pager failed once", async () => {
    const { got, alarm } = await flaky;
    await until("failure", () => /PAGER FAILED/.test(alarm.text), 20);
    await until("page", () => got.some((x) => /the admin changed/.test(x)), 75);
  });

  await t.test("every server is stopped, and the owner's tool empties the vault", async () => {
    await local.fund(owner.address, { sol: "1" });
    const left = await tokens(org);
    assert.ok(left > 0n);
    // Only the card service of this test listens here.
    const pid = Number(execFileSync("lsof", ["-t", "-nP", "-iTCP:4420", "-sTCP:LISTEN"]).toString().trim());
    process.kill(pid);
    for (const child of children) child.kill();
    await local.fake.close();
    const urls = [local.api, local.fake.origin, "http://127.0.0.1:4440", "http://127.0.0.1:4450", "http://127.0.0.1:4460"];
    await until("all stopped", async () => !(await Promise.all(urls.map(up))).includes(true), 20);

    const tool = spawn(process.execPath, [file("apps/owner-tool/src/main.ts"), "withdraw", "--amount", "all", "--rpc", local.rpc, "--org", org, "--mint", local.mint, "--keypair", join(dir, "owner.json")]);
    let text = "";
    for (const s of [tool.stdout, tool.stderr]) s.on("data", (d) => (text += d));
    tool.stdin.end("yes\n");
    assert.equal(await new Promise((done) => tool.on("close", done)), 0, text);
    assert.equal(await tokens(org), 0n);
    assert.equal(await tokens(owner.address), left);
    assert.ok(!(await Promise.all(urls.map(up))).includes(true), "a server was running");
  });
});
