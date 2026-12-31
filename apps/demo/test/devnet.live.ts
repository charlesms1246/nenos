// One whole company on devnet: made, five cards loaded, then emptied by its owner with no server of ours running.
// Vibed is the stand-in here. Costs about 0.02 test SOL. Needs `npm run devnet` in apps/card-service first.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createKeyPairSignerFromBytes, createKeyPairSignerFromPrivateKeyBytes, getAddressEncoder, type Address } from "@solana/kit";
import { connect, fetchMaybeConfig, fetchSeatPath, findConfigPda, findUsdcAccount } from "@nenos/client";
import { startFakeVibed } from "../../../tests/fake-vibed/server.mjs";
import { giveMoney } from "@nenos/card-service/test-money";
import { send } from "../src/send.ts";
import { makeWorld } from "../src/world.ts";

const file = (path: string) => new URL(`../../../${path}`, import.meta.url).pathname;
const url = process.env.SOLANA_RPC_URL ?? "https://api.devnet.solana.com";
const mint = "AE4KE6UtQam7D9Z82vqsa2b5cCY83DcBtGsqkLiuhVRe" as Address;
const [API, dir] = [4650, mkdtempSync(join(tmpdir(), "nenos-devnet-"))];
let service: ChildProcess | undefined;
let fake: Awaited<ReturnType<typeof startFakeVibed>> | undefined;
after(async () => { service?.kill(); await fake?.close().catch(() => {}); rmSync(dir, { recursive: true, force: true }); });

test("a company works on devnet, and its owner can leave without us", { timeout: 400_000 }, async () => {
  const rpc = connect(url);
  const read = async (path: string) => createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(readFileSync(file(path), "utf8"))));
  const [bank, signer] = [await read("keys/local-wallet.json"), await read("keys/devnet-service.json")];
  const config = await fetchMaybeConfig(rpc, (await findConfigPda())[0]);
  assert.ok(config.exists && config.data.signer === signer.address, "devnet is not set up");

  fake = await startFakeVibed({ port: 0 });
  await fake.control("/settings", { activation_ms: 1000 });
  let log = "";
  service = spawn(process.execPath, [file("apps/card-service/src/main.ts")], {
    env: {
      PATH: process.env.PATH!, VIBED_BASE_URL: fake.url, VIBED_API_KEY: "vbd_test_local", VIBED_WEBHOOK_SECRET: "whsec_fake", PARTNER_FEE_BPS: "100", SOLANA_RPC_URL: url,
      USDC_MINT: mint, SIGNER_KEY_FILE: file("keys/devnet-service.json"), DATABASE_FILE: join(dir, "cards.db"), SITE_NAME: "Nenos (test money)", PORT: `${API}`,
    },
  });
  for (const s of [service.stdout, service.stderr]) s!.on("data", (d) => (log += d));
  const api = `http://127.0.0.1:${API}`;
  for (let i = 0; !(await fetch(`${api}/session`).then(() => true, () => false)); i++) {
    if (i > 80) throw new Error(`the card service did not start\n${log}`);
    await sleep(250);
  }
  const started = Date.now();
  const world = await makeWorld({ rpc, bank, mint, api, vibed: fake.url, vibedKey: "vbd_test_local" }).catch((e) => { throw new Error(`${e.message}\n${log}`); });
  console.log(`${world.org} made in ${Math.round((Date.now() - started) / 1000)} s`);
  const [sam, maya, top] = await fetchSeatPath(rpc, world.org, 2);
  assert.ok(sam!.spent > 0n && maya!.spent > sam!.spent && top!.spent > maya!.spent);

  service.kill();
  await fake.close();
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
