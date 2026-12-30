// Makes one company on a real local Solana node and checks that it is what a visitor should find.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { createKeyPairSignerFromBytes, createSolanaRpc } from "@solana/kit";
import { fetchSeatPath } from "@nenos/client";
import { startLocal } from "../../card-service/dev/local.ts";
import { makeWorld } from "../src/world.ts";

let local: Awaited<ReturnType<typeof startLocal>>;
before(async () => { local = await startLocal({ quiet: true, shift: 500, fast: true }); }, { timeout: 120_000 });
after(() => local?.stop());

test("a made-up company is complete", { timeout: 180_000 }, async () => {
  await local.fake.control("/settings", { activation_ms: 1000 });
  const rpc = createSolanaRpc(local.rpc);
  const bank = await createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(readFileSync(local.adminKey, "utf8"))));
  const before = (await rpc.getBalance(bank.address, { commitment: "confirmed" }).send()).value;
  const started = Date.now();
  const world = await makeWorld({ rpc, bank, mint: local.mint, api: local.api, vibed: local.fake.url, vibedKey: "vbd_test_local" });
  const cost = before - (await rpc.getBalance(bank.address, { commitment: "confirmed" }).send()).value;
  console.log(`${Math.round((Date.now() - started) / 1000)} s, ${Number(cost) / 1e9} SOL from the bank`);

  const [sam, maya, top] = await fetchSeatPath(rpc, world.org, 2);
  assert.equal(sam!.holder, world.people.find((p) => p.seat === 2)!.address);
  assert.equal(maya!.holder, world.people.find((p) => p.name.startsWith("Maya"))!.address);
  assert.ok(sam!.spent > 0n && maya!.spent > sam!.spent && top!.spent > maya!.spent);
  // Sam can still load $50 ($52 with fees), and the finance lead can approve more.
  assert.ok(sam!.limit - sam!.spent >= 52_000_000n && maya!.limit - maya!.spent >= 52_000_000n);
  assert.equal(world.people.filter((p) => p.seat === null).length, 1);
});
