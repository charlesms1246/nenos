// For the day someone breaks in. Run it with the card service stopped, on a clean computer: the admin key must never
// touch the server that was broken into. Every command can be run again.
//   node --env-file=.env.local src/incident.ts <command>
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { setTimeout as sleep } from "node:timers/promises";
import {
  address, appendTransactionMessageInstructions, assertIsSendableTransaction, compileTransaction, createKeyPairSignerFromBytes,
  createTransactionMessage, getBase64EncodedWireTransaction, getSignatureFromTransaction, partiallySignTransaction,
  setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import { connect, fetchConfig, findConfigPda } from "@nenos/client";
import { getSetSignerInstructionAsync } from "@nenos/client/owner";
import { rpcChain } from "./chain.ts";
import { fromBase } from "./money.ts";
import { Store } from "./store.ts";
import { Vibed } from "./vibed.ts";

const HELP = `set-signer --new <address> --admin <key file>   1. replaces the card service's key for every company
freeze-all                                      2. freezes every card. Needs the NEW Vibed key
report --since <time, such as 2027-01-31T10:00Z>  3. loads since then and what is owed, for each owner`;

/** Freezes every card that Vibed has not closed. Returns those that still work, and orders that may still become a card. */
export async function freezeAll(store: Store, vibed: Vibed): Promise<string[]> {
  const usable: string[] = [];
  // Vibed may have made a card that the service never got to see.
  for (const r of store.requestsIn("sent", "landed")) {
    if (r.kind !== "card") continue;
    try {
      const p = await vibed.payment(r.paymentId!);
      if (["failed", "expired", "underpaid"].includes(p.status)) continue;
      if (!p.cardId) throw new Error("no card yet");
      // The service keeps this row, and so the freeze, when it sees the card later.
      store.addCard({ id: p.cardId, org: r.org, seat: r.seat, holderSeq: r.holderSeq, holder: r.holder, type: r.cardType, frozenBy: null, left: false });
    } catch {
      usable.push(`order ${r.id}`);
    }
  }
  for (const card of store.cards({})) {
    if (card.frozenBy === "closed") continue;
    try {
      // Some may be frozen already, and Vibed does not say how it answers then. Only the card's own state counts.
      await vibed.setFrozen(card.id, true).catch(() => {});
      if (!(await vibed.card(card.id)).frozen) throw new Error("not frozen");
      // Someone above has to look at each card before it works again.
      if (!card.left) store.setFrozenBy(card.id, "above");
    } catch {
      usable.push(card.id);
    }
  }
  return usable;
}

const option = (name: string) => {
  const value = process.argv[process.argv.indexOf(`--${name}`) + 1];
  if (!process.argv.includes(`--${name}`) || !value) throw new Error(`--${name} is missing`);
  return value;
};
const env = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};

async function setSigner() {
  const rpc = connect(env("SOLANA_RPC_URL"));
  const next = address(option("new"));
  const admin = await createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(readFileSync(option("admin"), "utf8"))));
  const [at] = await findConfigPda();
  const { data } = await fetchConfig(rpc, at);
  if (data.admin !== admin.address) throw new Error(`the admin is ${data.admin}, not ${admin.address}`);
  console.log(`Card service signer: ${data.signer} -> ${next}\nThe old key can sign nothing after this. Its USDC float and SOL stay with it: move them now if you still can.`);
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await prompt.question("Type yes to send: ");
  prompt.close();
  if (answer.trim() !== "yes") throw new Error("nothing was sent");

  const { value: lifetime } = await rpc.getLatestBlockhash().send();
  const tx = await partiallySignTransaction([admin.keyPair], compileTransaction(appendTransactionMessageInstructions(
    [await getSetSignerInstructionAsync({ admin, signer: next })],
    setTransactionMessageLifetimeUsingBlockhash(lifetime, setTransactionMessageFeePayer(admin.address, createTransactionMessage({ version: "legacy" }))),
  )));
  assertIsSendableTransaction(tx);
  await rpc.sendTransaction(getBase64EncodedWireTransaction(tx), { encoding: "base64" }).send();
  console.log(`Sent ${getSignatureFromTransaction(tx)}`);
  for (let i = 0; i < 120; i++) {
    if ((await fetchConfig(rpc, at, { commitment: "finalized" })).data.signer === next) return console.log("Done: the old key is out");
    await sleep(1000);
  }
  throw new Error("not confirmed. Run this again");
}

async function report() {
  const since = Date.parse(option("since"));
  if (Number.isNaN(since)) throw new Error("--since is not a time");
  const store = new Store(env("DATABASE_FILE"));
  const chain = rpcChain(connect(env("SOLANA_RPC_URL")), address(env("USDC_MINT")));
  // The chain is the truth: a thief's loads are not in our database.
  const loads = (await chain.records()).filter((r) => Number(r.createdAt) * 1000 >= since);
  const owed = store.owed();
  for (const org of new Set([...loads.map((r) => r.org), ...owed.map((o) => address(o.org))])) {
    console.log(`\nCompany ${org}, owner ${(await chain.org(org))?.owner}`);
    for (const r of loads.filter((l) => l.org === org)) {
      const ours = store.requestByAddress(r.payAddress);
      const time = new Date(Number(r.createdAt) * 1000).toISOString().slice(0, 16);
      console.log(`  ${time}  seat ${r.seatId}.${r.holderSeq}  $${fromBase(r.amountLeft)} not returned  ${ours ? ours.state : "NOT OURS"}  to ${r.payAddress}`);
    }
    for (const o of owed.filter((x) => x.org === org)) console.log(`  we owe $${fromBase(o.amount)} to seat ${o.seat} (${o.reason})`);
  }
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  try {
    const command = process.argv[2];
    if (command === "set-signer") await setSigner();
    else if (command === "report") await report();
    else if (command === "freeze-all") {
      const usable = await freezeAll(new Store(env("DATABASE_FILE")), new Vibed(env("VIBED_BASE_URL"), env("VIBED_API_KEY")));
      if (usable.length) throw new Error(`STILL USABLE: ${usable.join(", ")}. Run this again. An order stays in this list until Vibed makes its card or its payment runs out`);
      console.log("Every card is frozen");
    } else console.log(HELP);
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  }
}
