// A rehearsal of the worst day on a real local node: the signer and the Vibed key are stolen.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
  createKeyPairSignerFromBytes, createSignableMessage, createSolanaRpc, generateKeyPairSigner, getTransactionDecoder, getTransactionEncoder,
  partiallySignTransaction, type Address, type KeyPairSigner,
} from "@solana/kit";
import { buildLoad, coSign, rpcChain } from "../src/chain.ts";
import { Store } from "../src/store.ts";
import { startLocal } from "./local.ts";

let local: Awaited<ReturnType<typeof startLocal>>;
before(async () => { local = await startLocal({ quiet: true, shift: 300, fast: true }); }, { timeout: 120_000 });
after(() => local?.stop());

test("after a break-in the thief's key is useless, every card is frozen, and work goes on", { timeout: 200_000 }, async () => {
  const chain = rpcChain(createSolanaRpc(local.rpc), local.mint);
  const [owner, member] = [await generateKeyPairSigner(), await generateKeyPairSigner()];
  const call = async (token: string | null, method: string, path: string, body?: object) => {
    const res = await fetch(local.api + path, { method, headers: token ? { authorization: `Bearer ${token}` } : {}, body: body && JSON.stringify(body) });
    return { ok: res.ok, ...((await res.json()) as any) };
  };
  const wire = async (who: KeyPairSigner, tx: Uint8Array) =>
    new Uint8Array(getTransactionEncoder().encode(await partiallySignTransaction([who.keyPair], getTransactionDecoder().decode(tx))));
  const sign = async (who: KeyPairSigner, tx: string) => ({ tx: Buffer.from(await wire(who, Buffer.from(tx, "base64"))).toString("base64") });
  const login = async (who: KeyPairSigner) => {
    const { message } = await call(null, "POST", "/signin/challenge", { wallet: who.address });
    const [s] = await who.signMessages([createSignableMessage(message)]);
    return (await call(null, "POST", "/signin", { message, signature: Buffer.from(s![who.address]!).toString("base64") })).token as string;
  };
  const until = async (what: string, check: () => Promise<boolean>) => {
    for (let i = 0; i < 160; i++) {
      if (await check().catch(() => false)) return;
      await sleep(250);
    }
    assert.fail(`never happened: ${what}\n${local.log()}`);
  };
  const tool = async (args: string[], answer = "") => {
    const child = spawn(process.execPath, [new URL("../src/incident.ts", import.meta.url).pathname, ...args], { env: local.settings });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.stdin.end(answer);
    return { code: await new Promise((done) => child.on("close", done)), out };
  };

  let o = await login(owner);
  const made = await call(o, "POST", "/changes", { kind: "createOrg", limit: "1000", signMax: "500", holder: member.address });
  await call(o, "POST", `/changes/${made.id}/submit`, await sign(owner, made.tx));
  const org = made.org as Address;
  await until("company", async () => (await chain.org(org)) !== null);
  await local.fund(org, { usdc: "900" });
  const load = async (token: string, body: object) => {
    const id = randomUUID();
    const p = await call(token, "POST", "/loads", { id, org, seat: 0, ...body });
    assert.equal(p.status, "sign", p.error);
    await call(token, "POST", `/loads/${id}/submit`, await sign(member, p.tx));
    await until("load", async () => (await call(token, "GET", `/loads/${id}`)).state === "completed");
  };
  await load(await login(member), { onCard: "20", newCard: { type: "online" } });

  // The thief has our signer and tricks a person into signing. The program cannot tell.
  const since = new Date(Date.now() - 60_000).toISOString();
  const stolen = await createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(readFileSync(local.settings.SIGNER_KEY_FILE!, "utf8"))));
  const steal = async () => {
    const payAddress = (await generateKeyPairSigner()).address;
    const [seat] = await chain.seatPath(org, 0);
    const tx = await buildLoad({
      service: stolen.address, human: member.address, org, mint: local.mint, payAddress, path: [0], amount: 100_000_000n,
      holderSeq: seat!.holderSeq, signerIndex: 0, lifetime: await chain.lifetime(),
    });
    await chain.send((await coSign(tx, await wire(member, tx), member.address, stolen)).tx);
    return payAddress;
  };
  const thief = await steal();
  await until("theft", async () => (await chain.record(thief)) !== null);

  // The runbook.
  await local.stopCards();
  local.settings.VIBED_API_KEY = "vbd_test_new";
  const fresh = await local.keyFile("service-2.json");
  assert.equal((await tool(["set-signer", "--new", fresh.signer.address, "--admin", local.adminKey], "no\n")).code, 1);
  const changed = await tool(["set-signer", "--new", fresh.signer.address, "--admin", local.adminKey], "yes\n");
  assert.equal(changed.code, 0, changed.out);
  await assert.rejects(steal(), "the stolen key still works");

  await local.fake.control("/fault", { method: "POST", path: "/freeze$", status: 500, code: "INTERNAL", times: 1 });
  const first = await tool(["freeze-all"]);
  assert.equal(first.code, 1);
  assert.match(first.out, /STILL USABLE/);
  assert.equal((await tool(["freeze-all"])).code, 0);
  const store = new Store(local.settings.DATABASE_FILE!);
  const [card] = store.cards({});
  assert.equal(card!.frozenBy, "above");

  const { out } = await tool(["report", "--since", since]);
  assert.match(out, new RegExp(`owner ${owner.address}`));
  assert.match(out, new RegExp(`\\$100 not returned {2}NOT OURS {2}to ${thief}`));

  // Back to work with the new keys.
  local.settings.SIGNER_KEY_FILE = fresh.file;
  await local.fund(fresh.signer.address, { usdc: "500", sol: "10" });
  await local.startCards();
  o = await login(owner);
  const m = await login(member);
  assert.equal((await call(m, "POST", "/loads", { id: randomUUID(), org, seat: 0, onCard: "20" })).ok, false, "a frozen card is not loaded");
  assert.equal((await call(m, "POST", `/orgs/${org}/seats/0/unfreeze`)).ok, false);
  assert.equal((await call(o, "POST", `/orgs/${org}/seats/0/unfreeze`)).frozen, false);
  await load(m, { onCard: "20" });
});
