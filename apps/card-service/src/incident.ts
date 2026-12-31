// For the day someone breaks in. Run it with the card service stopped, on a clean computer: the admin key must never
// touch the server that was broken into. Every command can be run again.
//   node --env-file=.env.local src/incident.ts <command>
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import {
  AccountRole, address, appendTransactionMessageInstructions, assertIsSendableTransaction, compileTransaction, createKeyPairSignerFromBytes,
  createTransactionMessage, getBase64EncodedWireTransaction, getSignatureFromTransaction, partiallySignTransaction,
  setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash, type Instruction, type KeyPairSigner, type Rpc, type SolanaRpcApi,
} from "@solana/kit";
import { connect, fetchConfig, findConfigPda, findUsdcAccount } from "@nenos/client";
import { getSetSignerInstructionAsync } from "@nenos/client/owner";
import { rpcChain } from "./chain.ts";
import { fromBase } from "./money.ts";
import { newKey } from "./new-key.ts";
import { Store } from "./store.ts";
import { Vibed } from "./vibed.ts";

const HELP = `new-key <file>                                  makes a Solana key and prints its address
set-signer --new <address> --admin <key file>   replaces the card service's key for every company
move-float --from <old key file> --new <address> [--payer <key file>]
                                                moves our own USDC and SOL away from the old key. The payer pays the fees
freeze-all                                      freezes every card. Needs the NEW Vibed key
report --since <time, such as 2027-01-31T10:00Z>  loads since then and what is owed, for each owner. Z means UTC`;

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

const keyFile = async (path: string) => createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(readFileSync(path, "utf8"))));
async function confirm() {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await prompt.question("Type yes to send: ");
  prompt.close();
  if (answer.trim() !== "yes") throw new Error("nothing was sent");
}
/** A wrong or half-copied database would make every answer here look good. */
function openStore() {
  const file = env("DATABASE_FILE");
  if (!existsSync(file)) throw new Error(`there is no database at ${file}`);
  // Looked at first, because opening another program's file would write our tables into it.
  const look = new DatabaseSync(file, { readOnly: true });
  const ours = look.prepare("select 1 from sqlite_master where name = 'request'").get();
  look.close();
  if (!ours) throw new Error(`${file} is not a complete database of the card service. Copy cards.db together with cards.db-wal`);
  const store = new Store(file);
  const [cards, orders] = [store.cards({}).length, store.newestRequest()];
  if (!cards && !orders) throw new Error(`the database ${file} is empty. Copy cards.db together with cards.db-wal`);
  console.log(`Database ${file}: ${cards} cards. The newest load is from ${orders ? new Date(orders).toISOString() : "never"}. If you know of a later one, this copy is not complete.`);
  return store;
}
async function send(rpc: Rpc<SolanaRpcApi>, payer: KeyPairSigner, instructions: Instruction[], other = payer) {
  const { value: lifetime } = await rpc.getLatestBlockhash().send();
  const tx = await partiallySignTransaction([...new Set([payer.keyPair, other.keyPair])], compileTransaction(appendTransactionMessageInstructions(instructions,
    setTransactionMessageLifetimeUsingBlockhash(lifetime, setTransactionMessageFeePayer(payer.address, createTransactionMessage({ version: "legacy" }))),
  )));
  assertIsSendableTransaction(tx);
  await rpc.sendTransaction(getBase64EncodedWireTransaction(tx), { encoding: "base64", preflightCommitment: "confirmed" }).send();
  const signature = getSignatureFromTransaction(tx);
  console.log(`Sent ${signature}`);
  return signature;
}

async function setSigner() {
  const rpc = connect(env("SOLANA_RPC_URL"));
  const next = address(option("new"));
  const admin = await keyFile(option("admin"));
  const [at] = await findConfigPda();
  const { data } = await fetchConfig(rpc, at);
  if (data.admin !== admin.address) throw new Error(`the admin is ${data.admin}, not ${admin.address}`);
  console.log(`Card service signer: ${data.signer} -> ${next}\nThe old key can sign nothing after this. Its USDC float and SOL stay with it: move them next, with move-float.`);
  await confirm();
  await send(rpc, admin, [await getSetSignerInstructionAsync({ admin, signer: next })]);
  for (let i = 0; i < 120; i++) {
    if ((await fetchConfig(rpc, at, { commitment: "finalized" })).data.signer === next) return console.log("Done: the old key is out");
    await sleep(1000);
  }
  throw new Error("not confirmed. Run this again");
}

const TOKEN = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ATA = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const SYSTEM = address("11111111111111111111111111111111");
const FEE = 5_000n; // for one signature
const LEAST = 890_880n; // Solana lets an address hold this much SOL or none
function data(tag: number[], amount: bigint) {
  const bytes = new Uint8Array(tag.length + 8);
  bytes.set(tag);
  new DataView(bytes.buffer).setBigUint64(tag.length, amount, true);
  return bytes;
}

/** Only our own money. What companies hold is in their vaults, which this key cannot reach. */
async function moveFloat() {
  const rpc = connect(env("SOLANA_RPC_URL"));
  const [old, to, mint] = [await keyFile(option("from")), address(option("new")), address(env("USDC_MINT"))];
  if (old.address === to) throw new Error("the old and the new key are the same");
  const [from, into] = [await findUsdcAccount(old.address, mint), await findUsdcAccount(to, mint)];
  const usdc = async () => {
    const { value } = await rpc.getTokenAccountsByOwner(old.address, { mint }, { encoding: "jsonParsed", commitment: "confirmed" }).send();
    return BigInt(value.find((a) => a.pubkey === from)?.account.data.parsed.info.tokenAmount.amount ?? 0);
  };
  const sol = async () => (await rpc.getBalance(old.address, { commitment: "confirmed" }).send()).value;
  const named = process.argv.includes("--payer") ? await keyFile(option("payer")) : old;
  const payer = named.address === old.address ? old : named;
  const { signer } = (await fetchConfig(rpc, (await findConfigPda())[0])).data;
  console.log(`From ${old.address}\nTo   ${to}${to === signer ? ", the card service's signer now" : "\n     THIS IS NOT THE CARD SERVICE'S SIGNER"}`);
  console.log(`$${fromBase(await usdc())} in USDC and ${Number(await sol()) / 1e9} SOL, less the network's fees. This cannot be undone: compare the address.`);
  await confirm();

  /** Moves all there is. The thief may take some meanwhile, so it looks again each time. */
  async function empty(read: () => Promise<bigint>, move: (amount: bigint) => Instruction[]) {
    for (let tries = 0; tries < 5; tries++) {
      const amount = await read();
      if (amount <= 0n) return;
      try {
        await send(rpc, payer, move(amount), old);
      } catch (e) {
        if ((await read()) !== amount) continue;
        throw new Error(`${(e as Error).message}. The fees come from ${payer.address}, which has ${Number((await rpc.getBalance(payer.address, { commitment: "confirmed" }).send()).value) / 1e9} SOL. If that is too little, name another key with --payer: SOL sent to the old key can be stolen`);
      }
      for (let i = 0; (await read()) >= amount; i++) {
        if (i > 90) throw new Error("not confirmed. Run this again");
        await sleep(1000);
      }
    }
    if ((await read()) > 0n) throw new Error("some is still there. Run this again");
  }
  const pays = { address: payer.address, role: AccountRole.WRITABLE_SIGNER };
  await empty(usdc, (amount) => [
    { programAddress: ATA, data: new Uint8Array([1]), accounts: [
      pays, { address: into, role: AccountRole.WRITABLE }, { address: to, role: AccountRole.READONLY },
      { address: mint, role: AccountRole.READONLY }, { address: SYSTEM, role: AccountRole.READONLY }, { address: TOKEN, role: AccountRole.READONLY },
    ] },
    { programAddress: TOKEN, data: data([3], amount), accounts: [{ address: from, role: AccountRole.WRITABLE }, { address: into, role: AccountRole.WRITABLE }, { address: old.address, role: AccountRole.READONLY_SIGNER }] },
  ]);
  const movable = async () => {
    const all = await sol();
    if (payer !== old) return all;
    return all - FEE >= LEAST ? all - FEE : 0n;
  };
  await empty(movable, (amount) => [{ programAddress: SYSTEM, data: data([2, 0, 0, 0], amount), accounts: [{ address: old.address, role: AccountRole.WRITABLE_SIGNER }, { address: to, role: AccountRole.WRITABLE }] }]);
  console.log(`Done. Left with the old key: $${fromBase(await usdc())} and ${Number(await sol()) / 1e9} SOL`);
}

async function report() {
  const since = Date.parse(option("since"));
  if (Number.isNaN(since)) throw new Error("--since is not a time");
  const store = openStore();
  const rpc = connect(env("SOLANA_RPC_URL"));
  const chain = rpcChain(rpc, address(env("USDC_MINT")));
  const newest = store.newestRequest() ?? 0;
  let open = 0n;
  // The chain is the truth: a thief's loads are not in our database.
  const loads = (await chain.records()).filter((r) => Number(r.createdAt) * 1000 >= since);
  const owed = store.owed();
  for (const org of new Set([...loads.map((r) => r.org), ...owed.map((o) => address(o.org))])) {
    console.log(`\nCompany ${org}, owner ${(await chain.org(org))?.owner}`);
    for (const r of loads.filter((l) => l.org === org)) {
      const ours = store.requestByAddress(r.payAddress);
      if (ours?.state === "landed" || ours?.state === "owed") open += r.amountLeft;
      const doubt = !ours && Number(r.createdAt) * 1000 > newest ? "  (newer than all in this database: ours, if the copy is old)" : "";
      const time = new Date(Number(r.createdAt) * 1000).toISOString().slice(0, 16);
      console.log(`  ${time}  seat ${r.seatId}.${r.holderSeq}  $${fromBase(r.amountLeft)} ${ours?.state === "completed" ? "loaded on the card" : `not returned  ${ours ? ours.state : "NOT OURS"}`}  to ${r.payAddress}${doubt}`);
    }
    for (const o of owed.filter((x) => x.org === org)) console.log(`  we owe $${fromBase(o.amount)} to seat ${o.seat} (${o.reason})`);
  }
  const { signer } = (await fetchConfig(rpc, (await findConfigPda())[0])).data;
  console.log(`\nLoads shown as "landed" or "owed": $${fromBase(open)}. That is the most we may have to pay back. ${signer} holds $${fromBase(await chain.usdc(signer))}.`);
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  try {
    const command = process.argv[2];
    if (command === "new-key") {
      const file = process.argv[3];
      if (!file) throw new Error("name the file");
      const bytes = await newKey();
      writeFileSync(file, JSON.stringify(bytes), { mode: 0o600, flag: "wx" });
      console.log((await keyFile(file)).address);
    } else if (command === "set-signer") await setSigner();
    else if (command === "move-float") await moveFloat();
    else if (command === "report") await report();
    else if (command === "freeze-all") {
      const usable = await freezeAll(openStore(), new Vibed(env("VIBED_BASE_URL"), env("VIBED_API_KEY")));
      if (usable.length) throw new Error(`STILL USABLE: ${usable.join(", ")}. Run this again. An order stays in this list until Vibed makes its card or its payment runs out`);
      console.log("Every card is frozen");
    } else console.log(HELP);
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  }
}
