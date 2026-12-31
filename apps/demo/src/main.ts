import { readFileSync } from "node:fs";
import { address, createKeyPairSignerFromBytes } from "@solana/kit";
import { connect } from "@nenos/client";
import { createDemo, Pool } from "./pool.ts";
import { makeWorld } from "./world.ts";

const MAINNET = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
/** Below this, stop: the same key may be needed for repairs. In lamports. */
const KEEP = 200_000_000n;

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}
const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`);

const vibedKey = env("VIBED_API_KEY");
const rpc = connect(env("SOLANA_RPC_URL"));
if (!vibedKey.startsWith("vbd_test_")) throw new Error("Only a Vibed test key is allowed");
if ((await rpc.getGenesisHash().send()) === MAINNET) throw new Error("The demo does not run on mainnet");
const bank = await createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(readFileSync(env("BANK_KEY_FILE"), "utf8"))));
const place = { rpc, bank, mint: address(env("USDC_MINT")), api: env("CARD_SERVICE_URL"), vibed: env("VIBED_BASE_URL"), vibedKey };

const demo = createDemo(new Pool({
  file: env("DEMO_FILE"), empty: process.env.START_EMPTY === "1", perDay: Number(process.env.WORLDS_PER_DAY ?? 60), ready: Number(process.env.WORLDS_READY ?? 3),
  async make() {
    const { value } = await rpc.getBalance(bank.address).send();
    if (value < KEEP) throw new Error(`the bank ${bank.address} is almost out of test SOL`);
    await fetch(`${place.api}/session`); // before paying for anything, is the card service there?
    const started = Date.now();
    const world = await makeWorld(place);
    log(`made ${world.org} in ${Math.round((Date.now() - started) / 1000)} s`);
    return world;
  },
}), env("DEMO_TOKEN"), log);
demo.refill();
setInterval(demo.refill, 60_000);
const port = Number(process.env.PORT ?? 4050);
demo.listen(port, process.env.HOST ?? "127.0.0.1", () => log(`demo on port ${port}`));
