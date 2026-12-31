// The real maker of trial companies, with its companies made side by side to save time.
import { readFileSync } from "node:fs";
import { createKeyPairSignerFromBytes, createSolanaRpc } from "@solana/kit";
import { createDemo, Pool } from "../../demo/src/pool.ts";
import { makeWorld } from "../../demo/src/world.ts";
import type { startLocal } from "../../card-service/dev/local.ts";

export async function startDemo(local: Awaited<ReturnType<typeof startLocal>>, companies: number, port: number) {
  await local.fake.control("/settings", { activation_ms: 1000 });
  const bank = await createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(readFileSync(local.adminKey, "utf8"))));
  const place = { rpc: createSolanaRpc(local.rpc), bank, mint: local.mint, api: local.api, vibed: local.fake.url, vibedKey: "vbd_test_local" };
  const made = await Promise.all(Array.from({ length: companies }, () => makeWorld(place)));
  const keys = made.flatMap((w) => [w.owner, ...w.people].map((p) => p.key));
  const pool = new Pool({ file: ":memory:", ready: companies, perDay: companies + 2, make: async () => made.shift() ?? Promise.reject(new Error("none left")) });
  await pool.fill();
  const server = createDemo(pool, "test-token", () => {});
  await new Promise<void>((done) => server.listen(port, "127.0.0.1", done));
  return { keys, env: { DEMO_URL: `http://127.0.0.1:${port}`, DEMO_TOKEN: "test-token", SOLANA_CLUSTER: "devnet" }, stop: () => server.close() };
}
