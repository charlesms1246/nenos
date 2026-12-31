import { createHash } from "node:crypto";
import { address, fetchEncodedAccount, getAddressDecoder, getAddressEncoder, getProgramDerivedAddress } from "@solana/kit";
import { connect, fetchConfig, findConfigPda, NENOS_PROGRAM_ADDRESS } from "@nenos/client";
import { rpcChain, STALE } from "@nenos/card-service/chain";
import { Alarm } from "./alarm.ts";

const LOADER = address("BPFLoaderUpgradeab1e11111111111111111111111");
const EVERY = Number(process.env.ROUND_SECONDS ?? 60) * 1000;
const REPEAT = 60 * 60_000;

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}
const rpc = connect(env("SOLANA_RPC_URL"));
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
async function ask(path: string) {
  const res = await fetch(relay + path, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`the relay answered ${res.status}`);
  return res.json();
}
const alarm = new Alarm({
  async records() {
    if ((await chain.age()) > STALE) throw new Error("the Solana node is behind");
    return chain.records();
  },
  match: async (payAddress) => (await ask(`/match/${payAddress}`)).match,
  async cover() {
    const { data } = await fetchConfig(rpc, config, { commitment: "finalized" });
    return (await chain.usdc(data.signer)) + BigInt((await ask("/balance")).balance);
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
// "node src/main.ts accept-card <card id> <company> <seat, such as 2.1>" after checking with the company whose card it is.
if (process.argv[2] === "accept-card") {
  const [card = "", org = "", seat = ""] = process.argv.slice(3);
  alarm.acceptCard(card, org, seat);
  log(`accepted card ${card} for seat ${seat} of ${org}, and for no other`);
  process.exit();
}
// "node src/main.ts accept-load <address the money went to>" for a theft or another problem that has been dealt with.
if (process.argv[2] === "accept-load") {
  const at = process.argv[3] ?? "";
  alarm.acceptLoad(at);
  log(`accepted what was reported for the load to ${at}`);
  process.exit();
}
for (;;) {
  // Another service calls a person when this stops coming.
  const beat = process.env.HEARTBEAT_URL;
  if ((await alarm.round()) && beat) await fetch(beat, { signal: AbortSignal.timeout(10_000) }).catch((e: Error) => log(`heartbeat: ${e.message}`));
  await new Promise((done) => setTimeout(done, EVERY));
}
