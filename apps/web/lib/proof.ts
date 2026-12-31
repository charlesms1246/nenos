import "server-only";
import { createHash } from "node:crypto";
import { address, fetchEncodedAccount, getAddressDecoder, getAddressEncoder, getProgramDerivedAddress, type Address, type Base64EncodedBytes } from "@solana/kit";
import { findSeatPda, getLoadInstructionDataDecoder, getLoadRecordDecoder, LOAD_DISCRIMINATOR, LOAD_RECORD_DISCRIMINATOR, NENOS_PROGRAM_ADDRESS, readTransaction } from "@nenos/client";
import { getCompany, rpc } from "./company.ts";
import { share } from "./share.ts";

// Everything here is read from Solana, where anyone can read it too. No name, title or card is given out.
export const CLUSTER = process.env.SOLANA_CLUSTER === "devnet" ? "devnet" : null;
export const explorer = (kind: "tx" | "address", id: string) => `https://explorer.solana.com/${kind}/${id}?cluster=devnet`;

const LOADER = address("BPFLoaderUpgradeab1e11111111111111111111111");
const HEADER = 45; // 4 bytes kind, 8 bytes slot, 1 byte "has an authority", 32 bytes authority, then the program
const { get: readCode } = share(async () => {
  const [at] = await getProgramDerivedAddress({ programAddress: LOADER, seeds: [getAddressEncoder().encode(NENOS_PROGRAM_ADDRESS)] });
  const account = await fetchEncodedAccount(rpc, at);
  if (!account.exists) throw new Error("the program is gone");
  return {
    /** The same as `shasum -a 256` of the file that `solana program dump` writes. */
    hash: createHash("sha256").update(account.data.subarray(HEADER)).digest("hex"),
    upgrader: account.data[12] ? getAddressDecoder().decode(account.data, 13) : null,
  };
}, 5 * 60_000);
export const getCode = () => readCode("");

const LOADS_SHOWN = 10;
/** Every load record on the chain, newest first. A record is closed some time after 48 hours. */
const { get: readRecords } = share(async () => {
  const found = await rpc.getProgramAccounts(NENOS_PROGRAM_ADDRESS, {
    commitment: "confirmed", encoding: "base64",
    filters: [{ memcmp: { offset: 0n, encoding: "base64", bytes: Buffer.from(LOAD_RECORD_DISCRIMINATOR).toString("base64") as Base64EncodedBytes } }],
  }).send();
  return found.map((f) => ({ at: f.pubkey, ...getLoadRecordDecoder().decode(Buffer.from(f.account.data[0], "base64")) }))
    .sort((a, b) => Number(b.createdAt - a.createdAt));
}, 60_000);

export interface ShownLoad { signature: string | null; seat: number; path: number[]; amount: bigint; returned: bigint; to: string; when: number }
/** The figures of one company, by numbers and addresses only. Null when there is no such company. */
const { get: readProof } = share(async (asked: string) => {
  const records = await readRecords("");
  const org = asked || records[0]?.org;
  const company = org ? await getCompany(org) : null;
  if (!company) return null;
  const loads = await Promise.all(records.filter((r) => r.org === org).slice(0, LOADS_SHOWN).map(async (r): Promise<ShownLoad> => {
    // The first transaction that names the record made it. Opened too, because a stranger could have sent something there before.
    const first = (await rpc.getSignaturesForAddress(r.at as Address, { commitment: "confirmed" }).send()).at(-1)?.signature;
    const call = first && (await readTransaction(rpc, first))?.calls.find((c) => LOAD_DISCRIMINATOR.every((byte, i) => c.data[i] === byte) && c.accounts.some((a) => a.address === r.at));
    const amount = call ? getLoadInstructionDataDecoder().decode(call.data).amount : r.amountLeft;
    return { signature: call ? first : null, seat: r.seatId, path: r.path.slice(0, r.pathLen), amount, returned: amount - r.amountLeft, to: r.payAddress, when: Number(r.createdAt) * 1000 };
  }));
  return {
    org: company.org, vault: company.vault, balance: company.balance, resets: company.resets, loads,
    seats: await Promise.all(company.seats.map(async ({ id, parent, limit, spent, left }) => ({ id, parent, limit, spent, left, at: await findSeatPda(company.org as Address, id) }))),
  };
}, 30_000);

const PER_MINUTE = 60;
let times: number[] = [];
/** Anyone may ask for any company, and each one costs requests to our Solana node. So there is one limit for everybody together. */
export async function getProof(asked: string) {
  if (asked) {
    const now = Date.now();
    times = times.filter((t) => t > now - 60_000);
    if (times.length >= PER_MINUTE) throw new Error("too many");
    times.push(now);
  }
  return readProof(asked);
}

const file = (path: string, name = path.split("/").at(-1)!): Link => [name, `https://github.com/charlesms1246/nenos/blob/main/${path}`];
const tx = (signature: string, name = "Transaction"): Link => [name, explorer("tx", signature)];
type Link = [name: string, href: string];
export interface Claim { says: string; shown: string; links: Link[] }

export const EVIDENCE: { title: string; about: string; claims: Claim[] }[] = [
  {
    title: "On Solana devnet",
    about: "Real transactions on a public test network, with test money. They ran on 31 December 2026. All but the last two were made before the program's latest update.",
    claims: [
      { says: "Every limit above a person counts, up to eight levels.", shown: "One load names eight seats, from the person up to the whole company. $30.91 left the company account.",
        links: [tx("2wceNNVxPPMmxuszaXKZuVTqPKUP6PUuXV1sSwMZSQ9Q8eYEBN75HqJRHuXjkFQQdD3rP8b4i6qpRpiBwPpYLP1Z"), file("apps/demo/test/devnet.live.ts")] },
      { says: "The owner can take everything out without us.", shown: "The company account went from $1,018.18 to $0 with our command-line tool, while our own servers were off.",
        links: [tx("4isypPs2siqfyEnNMhXaQqVRBwBnkUBXaJmttPiV2BZzZE4FByXSkynWgQfoDxaUfr2vX84u3ad6r5XFmWS51PDS"), file("apps/demo/test/devnet.live.ts")] },
      { says: "A limit comes back only together with the money.", shown: "$9.45 returned to the company account in the same step that gave the limits back. Our test pretended that the load had failed.",
        links: [tx("4zTV9AcsDYK8DRizYeWv4NrEDoyhNmUwRDBy7xqTyVKjhmbVKiyqifMg6hChY4wEdUFuRAPs53TD5SVg9f8J5C9W"), file("tests/program/money.test.mjs")] },
      { says: "A person can change while the seat stays.", shown: "One seat was emptied and somebody else was placed in the same seat.",
        links: [tx("5pCFGf6onK4GPhCWZHE83tDWoECHmK1ZaaGH2yugDaMEmiuZkEgCaPqcxJJ2AxnntyAXUurWFKAvGnirC2mkWAFd", "Emptied"), tx("3ZGeqF7TRz8oqahfbt8odrAv7t3LjNKUeLGE23ZKnGnVCqaxNfTaEKXxzaoixkzzM91Bbs6qi3RVVYwTETig8Uh6", "Placed")] },
    ],
  },
  {
    title: "With Vibed's own sandbox",
    about: "Vibed's test system, with test cards, on 31 December 2026. It gives no Solana address, so our test money went to an address that we made up. Only we can repeat these tests, because they need our test key.",
    claims: [
      { says: "Each person gets their own virtual card.", shown: "An online card and a standard card were ordered from the company account, switched on, and loaded again later.", links: [file("tests/sandbox/features.live.ts")] },
      { says: "A frozen card is declined.", shown: "A purchase on a frozen card was refused. The card of a person who left was frozen and stayed frozen.", links: [file("tests/sandbox/features.live.ts")] },
      { says: "Only the holder sees the card details.", shown: "They came after a new signature each time, and were not in our log or database.", links: [file("tests/sandbox/features.live.ts")] },
      { says: "A load is paid once, even if our service stops.", shown: "We stopped it at three moments and once restored an old copy of its records. There was one payment each time.", links: [file("tests/sandbox/features.live.ts")] },
    ],
  },
  {
    title: "Only on our own computers",
    about: "Tests with the real program on a private copy of Solana. Where a card is needed, a stand-in takes the place of Vibed. Anyone can run them.",
    claims: [
      { says: "A load over any limit is refused.", shown: "One unit over the limit fails at each level, and so do two loads in one transaction and a list of seats that leaves one out.", links: [file("tests/program/limits.test.mjs"), file("tests/program/random.test.mjs")] },
      { says: "The right person signs.", shown: "A load above a person's own limit goes to someone above who may sign for that much. A person below cannot sign it.", links: [file("tests/program/limits.test.mjs"), file("apps/web/test/people.e2e.ts")] },
      { says: "A person's time in a seat can end on a date.", shown: "It works one second before the end and not at the end. The team below carries on.", links: [file("tests/program/until.test.mjs")] },
      { says: "A failed load comes back.", shown: "The money and the limits returned once, and nothing was tried again by itself.", links: [file("apps/card-service/test/loads.test.ts"), file("apps/card-service/dev/live.test.ts")] },
      { says: "We notice money sent to a wrong address.", shown: "A separate alarm reported it, after the money had moved.", links: [file("tests/alarm/system.test.ts")] },
      { says: "A company can belong to several people together.", shown: "A real Squads multisig accepted a company and emptied its account. One approval of two was not enough.", links: [file("tests/squads/squads.test.ts")] },
    ],
  },
];
