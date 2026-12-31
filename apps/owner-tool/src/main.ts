#!/usr/bin/env node
// The owner's own tool. It talks to Solana only and needs none of our servers.
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createKeyPairSignerFromBytes,
  createNoopSigner,
  createTransactionMessage,
  fetchEncodedAccount,
  getAddressDecoder,
  getBase58Decoder,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  getTransactionEncoder,
  partiallySignTransaction,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Base58EncodedBytes,
  type Instruction,
  type KeyPairSigner,
  type TransactionSigner,
} from "@solana/kit";
import {
  connect,
  fetchAllSeat,
  fetchOrg,
  fetchSeat,
  findSeatPda,
  findUsdcAccount,
  getLoadRecordDecoder,
  LOAD_RECORD_DISCRIMINATOR,
  monthOf,
  NENOS_PROGRAM_ADDRESS,
  setHolder,
  setTerms,
  type Seat,
} from "@nenos/client";
import {
  getAcceptOwnerInstruction,
  getProposeOwnerInstruction,
  getWithdrawInstructionAsync,
  setSeatZeroHolder,
  setSeatZeroTerms,
} from "@nenos/client/owner";
import { parseMonth, readMonth } from "./summary.ts";

const HELP = `nenos-owner <command> --rpc <url> --org <address> [options]

  status                          balance, seats, limits and recent loads
  summary        [--month 2026-12]         loads, people, changes and withdrawals of one month (UTC)
  withdraw       --amount <usdc|all> [--to <wallet or USDC account>]   default: your own wallet
  propose-owner  --new <wallet|none>       none cancels
  accept-owner                             run by the new owner
  seat0          [--limit <usdc>] [--sign-max <usdc>] [--holder <wallet|none>] [--open | --close]
  set-holder     --seat <number> --holder <wallet|none>
  set-terms      --seat <number> [--limit <usdc>] [--sign-max <usdc>] [--can-manage <yes|no>] [--open | --close]

  --rpc <url>       a Solana server. There is no default.
  --org <address>   your organisation's address
  --keypair <file>  the owner's key file. It signs and pays the fee
  --unsigned        for a multisig owner: print a base58 transaction and send nothing
  --mint <address>  only for a test token in place of USDC`;

const NONE = address("11111111111111111111111111111111");
const TOKEN_PROGRAM = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ATA_PROGRAM = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const USDC_MINTS = [
  address("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"), // mainnet
  address("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU"), // devnet
];

class Refused extends Error {}

const { values: options, positionals } = (() => {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        help: { type: "boolean" }, rpc: { type: "string" }, org: { type: "string" }, keypair: { type: "string" },
        unsigned: { type: "boolean" }, mint: { type: "string" }, amount: { type: "string" }, to: { type: "string" },
        new: { type: "string" }, seat: { type: "string" }, holder: { type: "string" }, limit: { type: "string" },
        month: { type: "string" }, "sign-max": { type: "string" }, "can-manage": { type: "string" }, open: { type: "boolean" }, close: { type: "boolean" },
      },
    });
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
})();

function need(name: "rpc" | "org" | "keypair" | "amount" | "new" | "seat" | "holder"): string {
  const value = options[name];
  if (!value) throw new Refused(`--${name} is missing`);
  return value;
}

function toAddress(name: string, value: string): Address {
  try {
    return address(value);
  } catch {
    throw new Refused(`--${name} is not a Solana address: ${value}`);
  }
}
const walletOrNone = (name: "new" | "holder") => (need(name) === "none" ? NONE : toAddress(name, need(name)));

function toUnits(name: string, text: string): bigint {
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(text);
  if (!match) throw new Refused(`--${name} must be an amount such as 250 or 250.50, not ${text}`);
  const units = BigInt(match[1]) * 1_000_000n + BigInt((match[2] ?? "").padEnd(6, "0"));
  if (units >= 2n ** 64n) throw new Refused(`--${name} is too large`);
  return units;
}

function usdc(units: bigint): string {
  const cents = (units % 1_000_000n).toString().padStart(6, "0").replace(/0{1,4}$/, "");
  return `${(units / 1_000_000n).toLocaleString("en-US")}.${cents} USDC`;
}
const who = (holder: Address) => (holder === NONE ? "empty" : holder);

const spentNow = (seat: Seat): bigint => (seat.month === monthOf() ? seat.spent : 0n);

async function main() {
  const command = positionals[0];
  if (options.help || !command) return console.log(HELP);
  if (positionals.length > 1) throw new Refused(`Not understood: ${positionals.slice(1).join(" ")}`);
  if (options.open && options.close) throw new Refused("Choose --open or --close, not both");

  const rpcUrl = need("rpc");
  if (!URL.canParse(rpcUrl)) throw new Refused("--rpc must be a full address such as https://...");
  const rpc = connect(rpcUrl);
  const org = toAddress("org", need("org"));
  const { data: orgData } = await fetchOrg(rpc, org, { commitment: "confirmed" });

  // The vault exists for one mint only, the one the program was built for.
  async function findVault() {
    for (const mint of options.mint ? [toAddress("mint", options.mint)] : USDC_MINTS) {
      const vault = await findUsdcAccount(org, mint);
      const account = await fetchEncodedAccount(rpc, vault, { commitment: "confirmed" });
      if (account.exists) {
        const balance = new DataView(account.data.buffer, account.data.byteOffset).getBigUint64(64, true);
        return { mint, vault, balance };
      }
    }
    throw new Refused("This organisation has no USDC account on this network");
  }

  const seatAddresses = () => Promise.all(Array.from({ length: orgData.nextSeat }, (_, id) => findSeatPda(org, id)));
  async function readSeats() {
    const addresses = await seatAddresses();
    const seats: Seat[] = [];
    for (let i = 0; i < addresses.length; i += 100) {
      const page = await fetchAllSeat(rpc, addresses.slice(i, i + 100), { commitment: "confirmed" });
      seats.push(...page.map((s) => s.data));
    }
    return seats;
  }
  const minute = (time: Date) => `${time.toISOString().slice(0, 16).replace("T", " ")} UTC`;

  if (command === "summary") {
    const text = options.month ?? new Date().toISOString().slice(0, 7);
    const month = parseMonth(text);
    if (!month) throw new Refused("--month must be this month or an earlier one, such as 2026-12");
    const { vault, balance } = await findVault();
    const sum = await readMonth({ rpc, org, vault, month, seatAt: await seatAddresses(), readSeats, usdc, none: NONE, progress: console.error });
    const seats = await readSeats();

    console.log(`Summary of ${text}, months in UTC, read from Solana only`);
    console.log(`Organisation   ${org}`);
    console.log(`In the account ${usdc(balance)} now`);
    for (const gap of sum.gaps) console.log(`\nINCOMPLETE. ${gap}`);
    if (sum.gaps.length) {
      console.log("Try another --rpc: some providers keep the full history.");
      process.exitCode = 2;
    }

    const list = <T>(title: string, items: T[], line: (item: T) => string) => {
      console.log(`\n${title}`);
      for (const item of items) console.log(`  ${line(item)}`);
      if (!items.length) console.log("  none");
    };
    console.log("\nLoaded, fees included and returned money taken off");
    const show = (seat: Seat, depth: number) => {
      const { own, below, loads } = sum.seats[seat.seatId]!;
      const children = seats.filter((s) => s.seatId !== 0 && s.parent === seat.seatId);
      console.log(`  ${"  ".repeat(depth)}Seat ${seat.seatId}  ${usdc(below)}${children.length || own !== below ? ` with everything below, ${usdc(own)} in this seat` : ""}, ${loads} ${loads === 1 ? "load" : "loads"}`);
      for (const child of children) show(child, depth + 1);
    };
    show(seats[0], 0);
    list(`Largest loads (${Math.min(5, sum.loads.length)} of ${sum.loads.length})`, [...sum.loads].sort((a, b) => (a.amount < b.amount ? 1 : a.amount > b.amount ? -1 : 0)).slice(0, 5),
      (l) => `${minute(l.time)}  seat ${l.seat}  ${usdc(l.amount)}  signed by ${l.human}${l.ownLoad ? "" : ", from above"}  to ${l.to}\n    ${l.signature}`);
    list("People placed or removed", sum.people, (p) => `${minute(p.time)}  seat ${p.seat}  ${p.holder === NONE ? "emptied" : `${p.holder} placed`}  by ${p.by}`);
    list("Changes of seats, limits and owner", sum.changes, (c) => `${minute(c.time)}  ${c.text}  by ${c.by}`);
    list("Money returned to the company account", sum.returned, (r) => `${minute(r.time)}  seat ${r.seat ?? "unknown"}  ${usdc(r.amount)}${r.thisMonth ? "" : ", for a load of an earlier month"}\n    ${r.signature}`);
    list("Withdrawals by the owner", sum.withdrawals, (w) => `${minute(w.time)}  ${usdc(w.amount)}  to ${w.to}\n    ${w.signature}`);
    console.log("\nNames of people and seats are not on Solana, so this shows seat numbers and wallets.\nIf this server leaves out a movement of money, the company account's balance shows it, unless several cancel out. Nothing shows a missing change of a person, limit or owner.");
    return;
  }

  if (command === "status") {
    const { vault, balance } = await findVault();
    console.log(`Organisation   ${org}`);
    console.log(`Owner          ${orgData.owner}`);
    if (orgData.pendingOwner !== NONE) console.log(`Proposed owner ${orgData.pendingOwner} (has not accepted yet)`);
    console.log(`USDC account   ${vault}`);
    console.log(`In the account ${usdc(balance)}\n`);

    const seats = await readSeats();
    const show = (seat: Seat, depth: number) => {
      const marks = [seat.canManage && "manages", !seat.active && "CLOSED", seat.until !== 0n && `until ${new Date(Math.min(Number(seat.until), 253_402_300_799) * 1000).toISOString().slice(0, 16)} UTC`].filter(Boolean).join(", ");
      console.log(`${"  ".repeat(depth)}Seat ${seat.seatId}.${seat.holderSeq}  ${who(seat.holder)}${marks && `  (${marks})`}`);
      console.log(`${"  ".repeat(depth)}  this month ${usdc(spentNow(seat))} of ${usdc(seat.limit)}, up to ${usdc(seat.signMax)} per load`);
      for (const child of seats) if (child.seatId !== 0 && child.parent === seat.seatId) show(child, depth + 1);
    };
    show(seats[0], 0);

    console.log("\nLoad records still open (each stays for at least 48 hours)");
    const base58 = (bytes: Parameters<ReturnType<typeof getBase58Decoder>["decode"]>[0]) => getBase58Decoder().decode(bytes) as string as Base58EncodedBytes;
    try {
      const found = await rpc.getProgramAccounts(NENOS_PROGRAM_ADDRESS, {
        commitment: "confirmed",
        encoding: "base64",
        filters: [
          { memcmp: { offset: 0n, bytes: base58(LOAD_RECORD_DISCRIMINATOR), encoding: "base58" } },
          { memcmp: { offset: 8n, bytes: org as string as Base58EncodedBytes, encoding: "base58" } },
        ],
      }).send();
      const loads = found.map((f) => getLoadRecordDecoder().decode(Buffer.from(f.account.data[0], "base64")));
      loads.sort((a, b) => Number(b.createdAt - a.createdAt));
      for (const l of loads) {
        console.log(`  ${minute(new Date(Number(l.createdAt) * 1000))}  seat ${l.seatId}.${l.holderSeq}  ${usdc(l.amountLeft)} not returned  to ${l.payAddress}`);
      }
      if (!loads.length) console.log("  none");
    } catch (error) {
      console.log(`  This server did not list them: ${(error as Error).message}`);
    }
    return;
  }

  // Everything below changes something, so it is signed by the owner (or by the proposed one).
  const mustSign = command === "accept-owner" ? orgData.pendingOwner : orgData.owner;
  if (mustSign === NONE) throw new Refused("No new owner has been proposed");
  let key: KeyPairSigner | undefined;
  if (!options.unsigned) {
    try {
      key = await createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(readFileSync(need("keypair"), "utf8"))));
    } catch (error) {
      if (error instanceof Refused) throw error;
      throw new Refused("The key file could not be read. It must be a Solana key file (a list of 64 numbers)");
    }
    if (key.address !== mustSign) throw new Refused(`This key is ${key.address}, but ${mustSign} must sign`);
  }
  const signer: TransactionSigner = key ?? createNoopSigner(mustSign);

  const instructions: Instruction[] = [];
  const plan: string[] = [];

  async function readSeat(seatId: number) {
    if (seatId >= orgData.nextSeat) throw new Refused(`Seat ${seatId} does not exist`);
    return (await fetchSeat(rpc, await findSeatPda(org, seatId), { commitment: "confirmed" })).data;
  }
  function planHolder(seat: Seat, holder: Address) {
    plan.push(`Seat ${seat.seatId} holder: ${who(seat.holder)} -> ${who(holder)}`);
    if (holder === NONE) plan.push("  The seat keeps its limit and what it has spent. Seats below keep working.");
    else plan.push(`  Their ID will end in ${seat.seatId}.${seat.holderSeq + 1}. The amount already spent this month stays.`);
  }
  function readTerms(seat: Seat) {
    const manage = options["can-manage"];
    if (manage !== undefined && manage !== "yes" && manage !== "no") throw new Refused("--can-manage must be yes or no");
    const terms = {
      limit: options.limit === undefined ? null : toUnits("limit", options.limit),
      signMax: options["sign-max"] === undefined ? null : toUnits("sign-max", options["sign-max"]),
      canManage: manage === undefined ? null : manage === "yes",
      active: options.open ? true : options.close ? false : null,
    };
    const name = `Seat ${seat.seatId}`;
    const yes = (value: boolean) => (value ? "yes" : "no");
    if (terms.limit !== null) plan.push(`${name} monthly limit: ${usdc(seat.limit)} -> ${usdc(terms.limit)} (${usdc(spentNow(seat))} spent this month)`);
    if (terms.signMax !== null) plan.push(`${name} signing limit per load: ${usdc(seat.signMax)} -> ${usdc(terms.signMax)}`);
    if (terms.canManage !== null) plan.push(`${name} may manage: ${yes(seat.canManage)} -> ${yes(terms.canManage)}`);
    if (terms.active !== null) plan.push(`${name}: ${seat.active ? "open" : "closed"} -> ${terms.active ? "open" : "closed. Nobody in this seat or below it can load"}`);
    return Object.values(terms).some((t) => t !== null) ? terms : null;
  }

  switch (command) {
    case "withdraw": {
      const { mint, vault, balance } = await findVault();
      const amount = need("amount") === "all" ? balance : toUnits("amount", need("amount"));
      if (amount === 0n) throw new Refused("There is nothing to withdraw");
      if (amount > balance) throw new Refused(`The company account holds only ${usdc(balance)}`);

      const to = options.to ? toAddress("to", options.to) : orgData.owner;
      const target = await fetchEncodedAccount(rpc, to, { commitment: "confirmed" });
      let destination = to;
      if (target.exists && target.programAddress === TOKEN_PROGRAM) {
        const isUsdcAccount = target.data.length === 165 && getAddressDecoder().decode(target.data) === mint;
        if (!isUsdcAccount) throw new Refused("--to is a token account, but not for USDC");
      } else {
        // Money sent to a program's own address could be lost, so only plain wallets get a new account.
        if (target.exists && target.programAddress !== NONE) throw new Refused("--to belongs to a program. Give a wallet or a USDC account");
        destination = await findUsdcAccount(to, mint);
        instructions.push({
          programAddress: ATA_PROGRAM,
          data: new Uint8Array([1]), // create, unless it exists
          accounts: [
            { address: signer.address, role: AccountRole.WRITABLE_SIGNER },
            { address: destination, role: AccountRole.WRITABLE },
            { address: to, role: AccountRole.READONLY },
            { address: mint, role: AccountRole.READONLY },
            { address: NONE, role: AccountRole.READONLY },
            { address: TOKEN_PROGRAM, role: AccountRole.READONLY },
          ],
        });
        if (!target.exists) plan.push(`Note: ${to} has never been used on this network. Check that it is right.`);
      }
      if (destination === vault) throw new Refused("--to is the company account itself");
      instructions.push(await getWithdrawInstructionAsync({ owner: signer, org, mint, destination, amount }));
      plan.push(`Withdraw ${usdc(amount)} from the company account, leaving ${usdc(balance - amount)}`);
      plan.push(`To ${to}${to === orgData.owner ? " (the owner)" : ""}`);
      break;
    }
    case "propose-owner": {
      const newOwner = walletOrNone("new");
      instructions.push(getProposeOwnerInstruction({ owner: signer, org, newOwner }));
      plan.push(newOwner === NONE
        ? "Cancel the proposed change of owner"
        : `Propose ${newOwner} as the new owner. Nothing changes until that wallet accepts. After that, it controls the whole company account and you do not.`);
      break;
    }
    case "accept-owner":
      instructions.push(getAcceptOwnerInstruction({ pendingOwner: signer, org }));
      plan.push(`${mustSign} becomes the owner. ${orgData.owner} loses all owner powers.`);
      break;
    case "seat0": {
      const seat = await readSeat(0);
      if (options["can-manage"] !== undefined) throw new Refused("--can-manage does not apply to seat 0 here");
      const terms = readTerms(seat);
      if (terms) instructions.push(await setSeatZeroTerms({ authority: signer, org, ...terms }));
      if (options.holder) {
        const holder = walletOrNone("holder");
        planHolder(seat, holder);
        instructions.push(await setSeatZeroHolder({ authority: signer, org, holder }));
      }
      if (!instructions.length) throw new Refused("Nothing to change. Give --limit, --sign-max, --holder, --open or --close");
      break;
    }
    case "set-holder":
    case "set-terms": {
      if (!/^\d+$/.test(need("seat"))) throw new Refused("--seat must be a number");
      const seatId = Number(options.seat);
      if (seatId === 0) throw new Refused("Use the seat0 command for seat 0");
      const seat = await readSeat(seatId);
      const target = { authority: signer, org, seatId, above: [] };
      if (command === "set-holder") {
        const holder = walletOrNone("holder");
        planHolder(seat, holder);
        instructions.push(await setHolder({ ...target, holder }));
      } else {
        const terms = readTerms(seat);
        if (!terms) throw new Refused("Nothing to change. Give --limit, --sign-max, --can-manage, --open or --close");
        instructions.push(await setTerms({ ...target, ...terms }));
      }
      break;
    }
    default:
      throw new Refused(`Unknown command: ${command}. Use --help to see them all`);
  }

  const { value: lifetime } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  const transaction = compileTransaction(
    appendTransactionMessageInstructions(
      instructions,
      setTransactionMessageLifetimeUsingBlockhash(
        lifetime,
        setTransactionMessageFeePayer(signer.address, createTransactionMessage({ version: "legacy" })),
      ),
    ),
  );

  // The plan goes to stderr with --unsigned, so that stdout is the transaction alone.
  const say = options.unsigned ? console.error : console.log;
  say(`Network        ${new URL(rpcUrl).host}`);
  say(`Organisation   ${org}`);
  say(`Signs and pays ${signer.address}\n`);
  for (const line of plan) say(line);

  if (!key) {
    say("\nNothing was sent. Import this transaction where the owner signs:");
    console.log(getBase58Decoder().decode(getTransactionEncoder().encode(transaction)));
    return;
  }
  if (!(await confirmed())) throw new Refused("Nothing was sent");

  const signed = await partiallySignTransaction([key.keyPair], transaction);
  const signature = getSignatureFromTransaction(signed);
  await rpc.sendTransaction(getBase64EncodedWireTransaction(signed), { encoding: "base64", preflightCommitment: "confirmed" }).send();
  console.log(`Sent           ${signature}`);
  for (;;) {
    // Read the height first: a landed transaction then always shows in the status below.
    const height = await rpc.getBlockHeight({ commitment: "confirmed" }).send();
    const { value: [status] } = await rpc.getSignatureStatuses([signature]).send();
    if (status?.err) throw new Refused("The transaction failed. Nothing changed");
    if (status && status.confirmationStatus !== "processed") return console.log("Confirmed");
    if (height > lifetime.lastValidBlockHeight) throw new Refused("Not confirmed in time. Look up the signature above before trying again");
    await sleep(500);
  }
}

function confirmed(): Promise<boolean> {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    prompt.on("close", () => resolve(false));
    prompt.question("\nType yes to send: ", (answer) => {
      resolve(answer.trim() === "yes");
      prompt.close();
    });
  });
}

main().catch((error) => {
  if (error instanceof Refused) console.error(error.message);
  else {
    const logs: string[] = error?.cause?.context?.logs ?? error?.context?.logs ?? [];
    const reason = logs.map((l) => /Error Message: (.*)/.exec(l)?.[1]).find(Boolean);
    console.error(reason ?? [error?.message, error?.cause?.message].filter(Boolean).join(": "));
  }
  process.exitCode = 1;
});
