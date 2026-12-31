// One whole company on devnet: made, five cards loaded, then emptied by its owner with no server of ours running.
// With VIBED_API_KEY and VIBED_BASE_URL set, Vibed's own sandbox is used.
// Before that, one load at the full depth of 8 levels. Vibed is a stand-in otherwise. Costs about 0.06 test SOL. Needs `npm run devnet` in apps/card-service first.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
  createKeyPairSignerFromBytes, createKeyPairSignerFromPrivateKeyBytes, createSignableMessage, generateKeyPairSigner, getAddressEncoder, getTransactionDecoder,
  getTransactionEncoder, partiallySignTransaction, type Address, type KeyPairSigner,
} from "@solana/kit";
import { connect, createSeat, fetchMaybeConfig, fetchSeatPath, findConfigPda, findOrgPda, findUsdcAccount, getCreateOrgInstructionAsync, setHolder } from "@nenos/client";
import { startFakeVibed } from "../../../tests/fake-vibed/server.mjs";
import { giveMoney } from "@nenos/card-service/test-money";
import { createQueue } from "../src/queue.ts";
import { send } from "../src/send.ts";
import { makeWorld } from "../src/world.ts";

const file = (path: string) => new URL(`../../../${path}`, import.meta.url).pathname;
const url = process.env.SOLANA_RPC_URL ?? "https://api.devnet.solana.com";
const mint = "AE4KE6UtQam7D9Z82vqsa2b5cCY83DcBtGsqkLiuhVRe" as Address;
const [API, dir] = [4650, mkdtempSync(join(tmpdir(), "nenos-devnet-"))];
let service: ChildProcess | undefined;
let queue: ReturnType<typeof createQueue> | undefined;
let vibed = { url: process.env.VIBED_BASE_URL!, key: process.env.VIBED_API_KEY! };
let fake: Awaited<ReturnType<typeof startFakeVibed>> | undefined;
after(async () => { service?.kill(); queue?.close(); queue?.closeAllConnections(); await fake?.close().catch(() => {}); rmSync(dir, { recursive: true, force: true }); });

const rpc = connect(url);
const api = `http://127.0.0.1:${API}`;
let bank: KeyPairSigner, log = "";
before(async () => {
  const read = async (path: string) => createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(readFileSync(file(path), "utf8"))));
  let signer: KeyPairSigner;
  [bank, signer] = [await read("keys/demo-bank.json"), await read("keys/devnet-service.json")];
  const config = await fetchMaybeConfig(rpc, (await findConfigPda())[0]);
  assert.ok(config.exists && config.data.signer === signer.address, "devnet is not set up");

  if (!process.env.VIBED_API_KEY) {
    fake = await startFakeVibed({ port: 0 });
    await fake.control("/settings", { activation_ms: 1000 });
    vibed = { url: fake.url, key: "vbd_test_local" };
  } else {
    queue = createQueue(vibed.url);
    await new Promise<void>((done) => queue!.listen(0, "127.0.0.1", done));
    vibed.url = `http://127.0.0.1:${(queue.address() as AddressInfo).port}`;
  }
  service = spawn(process.execPath, [file("apps/card-service/src/main.ts")], {
    env: {
      PATH: process.env.PATH!, VIBED_BASE_URL: vibed.url, VIBED_API_KEY: vibed.key, VIBED_WEBHOOK_SECRET: "whsec_fake", PARTNER_FEE_BPS: process.env.PARTNER_FEE_BPS ?? "100", SOLANA_RPC_URL: url,
      USDC_MINT: mint, SIGNER_KEY_FILE: file("keys/devnet-service.json"), DATABASE_FILE: join(dir, "cards.db"), SITE_NAME: "Nenos (test money)", SITE_ADDRESS: "http://localhost:3000", PORT: `${API}`,
    },
  });
  for (const s of [service.stdout, service.stderr]) s!.on("data", (d) => (log += d));
  for (let i = 0; !(await fetch(`${api}/session`).then(() => true, () => false)); i++) {
    if (i > 80) throw new Error(`the card service did not start\n${log}`);
    await sleep(250);
  }
}, { timeout: 60_000 });

test("a load through 8 levels fits and lands on devnet", { timeout: 200_000 }, async (t) => {
  const [owner, member] = [await generateKeyPairSigner(), await generateKeyPairSigner()];
  const terms = { limit: 100_000_000n, signMax: 100_000_000n };
  const orgId = BigInt(Date.now());
  const [org] = await findOrgPda({ orgId });
  await send(rpc, [await getCreateOrgInstructionAsync({ owner, payer: bank, mint, orgId, ...terms, holder: owner.address })], [bank, owner]);
  // Seat 7 is below 6, which is below 5, up to 0.
  const seats = await Promise.all([1, 2, 3, 4, 5, 6, 7].map((seatId) =>
    createSeat({ authority: owner, payer: bank, org, seatId, parentPath: Array.from({ length: seatId }, (_, i) => seatId - 1 - i), canManage: true, ...terms })));
  await send(rpc, seats.slice(0, 3), [bank, owner]);
  await send(rpc, seats.slice(3, 5), [bank, owner]);
  await send(rpc, seats.slice(5), [bank, owner]);
  await send(rpc, [await setHolder({ authority: owner, org, seatId: 7, above: [], holder: member.address })], [bank, owner]);
  await send(rpc, await giveMoney(bank, mint, org, { usdc: "100" }), [bank], "finalized");

  let token = "";
  const call = async (method: string, path: string, body?: object) => {
    const response = await fetch(api + path, { method, headers: { authorization: `Bearer ${token}` }, body: body && JSON.stringify(body) });
    const answer = (await response.json()) as any;
    assert.ok(response.ok, `${method} ${path}: ${answer.error}\n${log}`);
    return answer;
  };
  const { message } = await call("POST", "/signin/challenge", { wallet: member.address });
  const [signed] = await member.signMessages([createSignableMessage(message)]);
  ({ token } = await call("POST", "/signin", { message, signature: Buffer.from(signed![member.address]!).toString("base64") }));
  const id = crypto.randomUUID();
  const { tx } = await call("POST", "/loads", { id, org, seat: 7, onCard: "20", newCard: { type: "online" } });
  const mine = await partiallySignTransaction([member.keyPair], getTransactionDecoder().decode(Buffer.from(tx, "base64")));
  await call("POST", `/loads/${id}/submit`, { tx: Buffer.from(getTransactionEncoder().encode(mine)).toString("base64") });
  while ((await call("GET", `/loads/${id}`)).state !== "completed") await sleep(2000);

  const path = await fetchSeatPath(rpc, org, 7);
  assert.equal(path.length, 8);
  assert.ok(path[0]!.spent > 0n && path.every((s) => s.spent === path[0]!.spent), "not every level was charged the same");
  const [{ signature }] = await rpc.getSignaturesForAddress(await findUsdcAccount(org, mint), { limit: 1 }).send() as any;
  const landed = await rpc.getTransaction(signature, { encoding: "base64", maxSupportedTransactionVersion: 0 }).send() as any;
  const bytes = Buffer.from(landed.transaction[0], "base64").length;
  t.diagnostic(`${bytes} bytes of 1232, ${landed.meta.computeUnitsConsumed} compute units: ${signature}`);
  assert.ok(bytes <= 1232);
});

test("a company works on devnet, and its owner can leave without us", { timeout: 400_000 }, async () => {
  const started = Date.now();
  const world = await makeWorld({ rpc, bank, mint, api, vibed: vibed.url, vibedKey: vibed.key }).catch((e) => { throw new Error(`${e.message}\n${log}`); });
  console.log(`${world.org} made in ${Math.round((Date.now() - started) / 1000)} s`);
  const [sam, maya, top] = await fetchSeatPath(rpc, world.org, 2);
  assert.ok(sam!.spent > 0n && maya!.spent > sam!.spent && top!.spent > maya!.spent);

  service!.kill();
  await fake?.close();
  const seed = Buffer.from(world.owner.key, "base64");
  const owner = await createKeyPairSignerFromPrivateKeyBytes(seed);
  writeFileSync(join(dir, "owner.json"), JSON.stringify([...seed, ...getAddressEncoder().encode(owner.address)]), { mode: 0o600 });
  const tokens = async (of: Address) => BigInt((await rpc.getTokenAccountBalance(await findUsdcAccount(of, mint), { commitment: "confirmed" }).send()).value.amount);
  const left = await tokens(world.org);
  assert.ok(left > 0n);
  await send(rpc, await giveMoney(bank, mint, owner.address, { sol: "0.01" }), [bank], "finalized");
  assert.equal(await fetch(`${api}/session`).then(() => true, () => false), false, "our server still runs");
  const tool = spawn(process.execPath, [file("apps/owner-tool/src/main.ts"), "withdraw", "--amount", "all", "--rpc", url, "--org", world.org, "--mint", mint, "--keypair", join(dir, "owner.json")]);
  let text = "";
  for (const s of [tool.stdout, tool.stderr]) s.on("data", (d) => (text += d));
  tool.stdin.end("yes\n");
  assert.equal(await new Promise((done) => tool.on("close", done)), 0, text);
  assert.equal(await tokens(world.org), 0n);
  assert.equal(await tokens(owner.address), left);
  console.log(text.trim().split("\n").at(-1));
});
