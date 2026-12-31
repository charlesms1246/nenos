// The whole path on a real local Solana node, through HTTP only: company, seats, card, load, failed load, removal.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createSignableMessage, createSolanaRpc, generateKeyPairSigner, getTransactionDecoder, getTransactionEncoder, partiallySignTransaction, type KeyPairSigner } from "@solana/kit";
import { fetchSeatPath, findUsdcAccount } from "@nenos/client";
import { fromBase, toBase } from "../src/money.ts";
import { startLocal } from "./local.ts";

let local: Awaited<ReturnType<typeof startLocal>>;
before(async () => { local = await startLocal({ quiet: true, shift: 100, fast: true }); }, { timeout: 180_000 });
after(() => local?.stop());

test("a company from nothing to a working card, a failed load and a removal", { timeout: 400_000 }, async () => {
  const rpc = createSolanaRpc(local.rpc);
  const [owner, member] = [await generateKeyPairSigner(), await generateKeyPairSigner()];
  const call = async (token: string | null, method: string, path: string, body?: object) => {
    const res = await fetch(local.api + path, { method, headers: token ? { authorization: `Bearer ${token}` } : {}, body: body && JSON.stringify(body) });
    const answer = (await res.json()) as any;
    assert.ok(res.ok, `${method} ${path}: ${answer.error}`);
    return answer;
  };
  const say = async (who: KeyPairSigner, message: string) => {
    const [s] = await who.signMessages([createSignableMessage(message)]);
    return { message, signature: Buffer.from(s![who.address]!).toString("base64") };
  };
  const sign = async (who: KeyPairSigner, tx: string) => {
    const signed = await partiallySignTransaction([who.keyPair], getTransactionDecoder().decode(Buffer.from(tx, "base64")));
    return { tx: Buffer.from(getTransactionEncoder().encode(signed)).toString("base64") };
  };
  const login = async (who: KeyPairSigner) =>
    (await call(null, "POST", "/signin", await say(who, (await call(null, "POST", "/signin/challenge", { wallet: who.address })).message))).token as string;
  const until = async (what: string, check: () => Promise<boolean>) => {
    for (let i = 0; i < 240; i++) {
      if (await check().catch(() => false)) return;
      await sleep(500);
    }
    assert.fail(`never happened: ${what}\n${local.log()}`);
  };
  const [o, m] = [await login(owner), await login(member)];
  const change = async (body: object) => {
    const p = await call(o, "POST", "/changes", body);
    await call(o, "POST", `/changes/${p.id}/submit`, await sign(owner, p.tx));
    return p.org;
  };
  const seat = async (org: any, id: number) => (await fetchSeatPath(rpc, org, id))[0]!;
  const vault = async (org: any) => (await rpc.getTokenAccountBalance(await findUsdcAccount(org, local.mint), { commitment: "finalized" }).send()).value.amount;

  // The owner has no SOL at all: our service pays.
  const org = await change({ kind: "createOrg", limit: "2000", signMax: "1000", holder: null });
  await until("company", async () => (await seat(org, 0)).active);
  await change({ kind: "createSeat", org, parent: 0, limit: "500", signMax: "200", canManage: false });
  await until("seat", async () => (await seat(org, 1)).active);
  await change({ kind: "setHolder", org, seat: 1, holder: member.address });
  await until("person", async () => (await seat(org, 1)).holder === member.address);
  await local.fund(org, { usdc: "1000" });

  const load = async (body: object) => {
    const id = randomUUID();
    const p = await call(m, "POST", "/loads", { id, org, seat: 1, ...body });
    assert.equal(p.status, "sign");
    await call(m, "POST", `/loads/${id}/submit`, await sign(member, p.tx));
    return id;
  };
  const reaches = (id: string, state: string) => until(`${id} ${state}`, async () => (await call(m, "GET", `/loads/${id}`)).state === state);

  const order = await load({ onCard: "20", newCard: { type: "online" } });
  await reaches(order, "completed");
  const { card } = await call(m, "GET", `/orgs/${org}/seats/1/card`);
  assert.equal(card.balance, "20");
  const before = toBase("1000") - toBase((await call(m, "GET", `/loads/${order}`)).total);
  assert.equal(await vault(org), before.toString());

  await local.fake.control("/next", { outcome: "failed" });
  await reaches(await load({ onCard: "50" }), "returned");
  assert.equal(await vault(org), before.toString(), "the vault got everything back");
  assert.equal((await seat(org, 1)).spent, toBase("1000") - before);

  const at = `/orgs/${org}/seats/1`;
  const { message } = await call(o, "POST", `${at}/confirm`, { action: "removal" });
  assert.deepEqual((await call(o, "POST", `${at}/removal`, await say(owner, message))).cards.map((c: any) => c.frozen), [true]);
  await change({ kind: "setHolder", org, seat: 1, holder: null });
  await until("empty seat", async () => (await seat(org, 1)).holder !== member.address);
  console.log(`vault ${fromBase(BigInt(await vault(org)))} USDC\n${local.log()}`);

  // With empty records, both loads on chain are a problem for a person. The pager fails the first time.
  const got: string[] = [];
  const pager = createServer(async (req, res) => {
    got.push(JSON.parse(Buffer.concat(await req.toArray()).toString()).text);
    res.writeHead(got.length === 1 ? 500 : 200).end();
  });
  await new Promise<void>((done) => pager.listen(0, "127.0.0.1", done));
  try {
    await local.stopCards();
    Object.assign(local.settings, { DATABASE_FILE: `${local.settings.DATABASE_FILE}.empty`, PAGER_URL: `http://127.0.0.1:${(pager.address() as AddressInfo).port}`, FULL_SWEEP_SECONDS: "1" });
    await local.startCards();
    await until("a second try", async () => got.length === 3);
    await sleep(8000); // more sweeps find the same
    assert.ok(got.every((text) => text.includes("is on chain but not in our records")), got.join("\n"));
    assert.deepEqual([got.length, new Set(got).size, got.filter((text) => text === got[0]).length], [3, 2, 2], "each once, and the failed one again");
    assert.match(local.log(), /PAGER FAILED answered 500/);
  } finally { pager.close(); }
});
