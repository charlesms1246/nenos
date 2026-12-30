import { createHash } from "node:crypto";
import { address, createSolanaRpc, fetchEncodedAccount, getAddressDecoder, getAddressEncoder, getProgramDerivedAddress } from "@solana/kit";
import { fetchConfig, findConfigPda, NENOS_PROGRAM_ADDRESS } from "@nenos/client";
import { rpcChain } from "@nenos/card-service/chain";
import { Alarm } from "./alarm.ts";

const LOADER = address("BPFLoaderUpgradeab1e11111111111111111111111");
const EVERY = Number(process.env.ROUND_SECONDS ?? 60) * 1000;
const REPEAT = 60 * 60_000;
/** A node that has stopped following the chain would show nothing wrong. */
const STALE = 5 * 60_000;

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}
const rpc = createSolanaRpc(env("SOLANA_RPC_URL"));
const chain = rpcChain(rpc, address(env("USDC_MINT")));
const [relay, token] = [env("RELAY_URL"), env("RELAY_TOKEN")];
const log = (text: string) => console.log(`${new Date().toISOString()} ${text}`);

const pager = process.env.PAGER_URL;
if (!pager && !/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(env("SOLANA_RPC_URL"))) throw new Error("PAGER_URL is not set, so nobody would hear an alarm");

const paged = new Map<string, number>();
function page(text: string) {
  if (Date.now() - (paged.get(text) ?? 0) < REPEAT) return;
  paged.set(text, Date.now());
  log(`ALARM ${text}`);
  if (!pager) return;
  fetch(pager, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }), signal: AbortSignal.timeout(10_000) })
    .then((r) => { if (!r.ok) throw new Error(`answered ${r.status}`); })
    .catch((e: Error) => {
      paged.delete(text); // the next round finds the same problem and tries again
      log(`PAGER FAILED ${e.message}`);
    });
}

const [config] = await findConfigPda();
const [programData] = await getProgramDerivedAddress({ programAddress: LOADER, seeds: [getAddressEncoder().encode(NENOS_PROGRAM_ADDRESS)] });
const alarm = new Alarm({
  async records() {
    const time = await rpc.getBlockTime(await rpc.getSlot({ commitment: "finalized" }).send()).send();
    if (time === null || Date.now() - Number(time) * 1000 > STALE) throw new Error("the Solana node is behind");
    return chain.records();
  },
  async match(payAddress) {
    const res = await fetch(`${relay}/match/${payAddress}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`the relay answered ${res.status}`);
    return (await res.json()).match;
  },
  async settings() {
    const { data } = await fetchConfig(rpc, config, { commitment: "finalized" });
    const code = await fetchEncodedAccount(rpc, programData, { commitment: "finalized" });
    if (!code.exists) throw new Error("the program is gone");
    // The slot counts as part of the program, so a change that is undone again still shows.
    // Layout: 4 bytes kind, 8 bytes slot, 1 byte "has an authority", 32 bytes authority, then the program.
    return {
      "the card service's signer": data.signer, "the admin": data.admin, "the proposed admin": data.pendingAdmin,
      "who may upgrade the program": code.data[12] ? getAddressDecoder().decode(code.data, 13) : "nobody",
      "the program": createHash("sha256").update(code.data.subarray(4, 12)).update(code.data.subarray(45)).digest("hex"),
    };
  },
  page, note: log,
}, env("STATE_FILE"));

// "node src/main.ts accept" after a planned change, such as a new program version.
if (process.argv[2] === "accept") alarm.accept();
// "node src/main.ts accept-card <card id>" after checking with the company whose card it is.
if (process.argv[2] === "accept-card") {
  alarm.acceptCard(process.argv[3] ?? "");
  log(`accepted card ${process.argv[3]}`);
  process.exit();
}
for (;;) {
  // Another service calls a person when this stops coming.
  const beat = process.env.HEARTBEAT_URL;
  if ((await alarm.round()) && beat) await fetch(beat, { signal: AbortSignal.timeout(10_000) }).catch((e: Error) => log(`heartbeat: ${e.message}`));
  await new Promise((done) => setTimeout(done, EVERY));
}
