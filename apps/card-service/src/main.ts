import { readFileSync } from "node:fs";
import { address, createKeyPairSignerFromBytes } from "@solana/kit";
import { connect, fetchConfig, findConfigPda } from "@nenos/client";
import { Access } from "./access.ts";
import { Cards } from "./cards.ts";
import { rpcChain } from "./chain.ts";
import { Changes } from "./changes.ts";
import { Loads } from "./loads.ts";
import { createService } from "./server.ts";
import { Store } from "./store.ts";
import { Vibed } from "./vibed.ts";

const MAINNET = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const QUICK_SWEEP = 3_000;
const FULL_SWEEP = Number(process.env.FULL_SWEEP_SECONDS ?? 15) * 1000;

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}
const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`);

// The sweep repeats a problem until it is solved. Once an hour is enough to read it.
const paged = new Map<string, number>();
function page(what: string, id: string) {
  const text = `ATTENTION ${id}: ${what}`;
  if (Date.now() - (paged.get(text) ?? 0) < 3_600_000) return;
  paged.set(text, Date.now());
  log(text);
}

const key = env("VIBED_API_KEY");
const rpc = connect(env("SOLANA_RPC_URL"));
// This build is for test money. Both checks stay until the program has been audited.
if (!key.startsWith("vbd_test_")) throw new Error("Only a Vibed test key is allowed");
if ((await rpc.getGenesisHash().send()) === MAINNET) throw new Error("This build does not run on mainnet");

const signer = await createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(readFileSync(env("SIGNER_KEY_FILE"), "utf8"))));
const config = await fetchConfig(rpc, (await findConfigPda())[0]);
if (config.data.signer !== signer.address) throw new Error(`The program expects ${config.data.signer} as signer, not ${signer.address}`);

const mint = address(env("USDC_MINT"));
const store = new Store(env("DATABASE_FILE"));
const chain = rpcChain(rpc, mint);
const vibed = new Vibed(env("VIBED_BASE_URL"), key);
const loads = new Loads({
  store, vibed, chain, signer, mint, partnerFeeBps: Number(env("PARTNER_FEE_BPS")), sandbox: true,
  page,
});
const service = createService({
  access: new Access(env("SITE_NAME")), loads, cards: new Cards({ store, vibed, chain, loads }),
  changes: new Changes({ store, chain, signer, mint }), store, chain, webhookSecret: env("VIBED_WEBHOOK_SECRET"), log,
});

const sweep = (quick: boolean) => loads.sweep(quick).catch((e: Error) => log(`sweep: ${e.message}`));
await sweep(false);
let full = Date.now();
setInterval(() => {
  const quick = Date.now() - full < FULL_SWEEP;
  if (!quick) full = Date.now();
  void sweep(quick);
}, QUICK_SWEEP);
const port = Number(process.env.PORT ?? 4020);
service.listen(port, process.env.HOST ?? "127.0.0.1", () => log(`card service on port ${port}`));
