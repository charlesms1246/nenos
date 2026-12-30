import { createHash } from "node:crypto";
import { address, createSolanaRpc, fetchEncodedAccount, getAddressDecoder, getAddressEncoder, getProgramDerivedAddress } from "@solana/kit";
import { fetchConfig, findConfigPda, NENOS_PROGRAM_ADDRESS } from "@nenos/client";
import { rpcChain } from "@nenos/card-service/chain";
import { Alarm } from "./alarm.ts";

const LOADER = address("BPFLoaderUpgradeab1e11111111111111111111111");
const EVERY = 60_000;
const REPEAT = 60 * 60_000;

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}
const rpc = createSolanaRpc(env("SOLANA_RPC_URL"));
const chain = rpcChain(rpc, address(env("USDC_MINT")));
const [relay, token] = [env("RELAY_URL"), env("RELAY_TOKEN")];
const log = (text: string) => console.log(`${new Date().toISOString()} ${text}`);

const paged = new Map<string, number>();
function page(text: string) {
  if (Date.now() - (paged.get(text) ?? 0) < REPEAT) return;
  paged.set(text, Date.now());
  log(`ALARM ${text}`);
  const url = process.env.PAGER_URL;
  if (!url) return;
  fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }), signal: AbortSignal.timeout(10_000) })
    .then((r) => { if (!r.ok) throw new Error(`answered ${r.status}`); })
    .catch((e: Error) => {
      paged.delete(text); // try again in the next round
      log(`PAGER FAILED ${e.message}`);
    });
}

const [config] = await findConfigPda();
const [programData] = await getProgramDerivedAddress({ programAddress: LOADER, seeds: [getAddressEncoder().encode(NENOS_PROGRAM_ADDRESS)] });
const alarm = new Alarm({
  records: chain.records,
  async match(payAddress) {
    const res = await fetch(`${relay}/match/${payAddress}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`the relay answered ${res.status}`);
    return (await res.json()).match;
  },
  async settings() {
    const { data } = await fetchConfig(rpc, config, { commitment: "finalized" });
    const code = await fetchEncodedAccount(rpc, programData, { commitment: "finalized" });
    if (!code.exists) throw new Error("the program is gone");
    // Layout: 4 bytes kind, 8 bytes slot, 1 byte "has an authority", 32 bytes authority, then the program.
    return {
      "the card service's signer": data.signer, "the admin": data.admin, "the proposed admin": data.pendingAdmin,
      "who may upgrade the program": code.data[12] ? getAddressDecoder().decode(code.data, 13) : "nobody",
      "the program": createHash("sha256").update(code.data.subarray(45)).digest("hex"),
    };
  },
  page, note: log,
}, env("STATE_FILE"));

for (;;) {
  await alarm.round();
  await new Promise((done) => setTimeout(done, EVERY));
}
