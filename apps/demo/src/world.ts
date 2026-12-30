// Makes one made-up company with test money, ready for a visitor.
import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
  appendTransactionMessageInstructions, assertIsSendableTransaction, compileTransaction, createKeyPairSignerFromPrivateKeyBytes, createSignableMessage,
  createTransactionMessage, getBase64EncodedWireTransaction, getSignatureFromTransaction, getTransactionDecoder, getTransactionEncoder,
  partiallySignTransaction, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash, type Address, type Instruction,
  type KeyPairSigner, type Rpc, type SolanaRpcApi,
} from "@solana/kit";
import { createSeat, findOrgPda, getCreateOrgInstructionAsync, setHolder } from "@nenos/client";
import { giveMoney } from "@nenos/card-service/test-money";

const SEATS: { title: string; path: number[]; person?: string; limit: number; signMax: number; manages?: boolean; placedBy?: number }[] = [
  { title: "Finance lead", path: [], person: "Priya Nair", limit: 1560, signMax: 500, manages: true },
  { title: "Sales lead", path: [0], person: "Maya Lindqvist", limit: 600, signMax: 250, manages: true },
  { title: "Sales rep", path: [1, 0], person: "Sam Okoye", limit: 312, signMax: 60 },
  // Placed by Maya, so removing Maya brings this person up.
  { title: "Contractor", path: [1, 0], person: "Dario Conti", limit: 600, signMax: 100, placedBy: 1 },
  { title: "Engineering lead", path: [0], person: "Ines Duarte", limit: 700, signMax: 300, manages: true },
  { title: "Backend engineer", path: [4, 0], person: "Tomasz Zielinski", limit: 312, signMax: 220 },
  { title: "Test engineer", path: [4, 0], limit: 156, signMax: 60 },
];
/** Seat, card type, first amount, then what was bought with it. */
const CARDS: [number, "standard" | "online", string, [string, string, string?][]][] = [
  [0, "online", "50", [["Notion Labs", "27.25"]]],
  [1, "standard", "150", [["Uber Trip", "18.70"], ["Zoom.us", "15.99"], ["LinkedIn Premium", "39.99", "declined"], ["Pret A Manger 0312", "11.45"], ["Trainline London", "38.60"]]],
  [2, "online", "45", [["Uber Trip", "13.85"]]],
  [3, "online", "70", [["Figma", "45.00"]]],
  [5, "standard", "180", [["Cloudflare", "40.00"], ["Hetzner Online", "41.60"]]],
];
/** Someone without a seat, to take over from a person who is removed. */
const SPARE = "Leo Marchetti";

export interface Person { name: string; seat: number | null; address: Address; /** Private key, base64. Worth nothing: it only ever holds test money. */ key: string }
export interface World { org: Address; name: string; code: string; madeAt: number; owner: Person; people: Person[]; titles: string[] }
export interface Place {
  rpc: Rpc<SolanaRpcApi>; mint: Address;
  /** Pays for everything, and is the authority of the test mint. */
  bank: KeyPairSigner;
  /** The card service. */
  api: string;
  /** Vibed's sandbox, for the made-up purchases. */
  vibed: string; vibedKey: string;
}

const units = (dollars: number) => BigInt(dollars) * 1_000_000n;

export async function makeWorld({ rpc, mint, bank, api, vibed, vibedKey }: Place): Promise<World> {
  const keys = new Map<string, KeyPairSigner>();
  const person = async (name: string, seat: number | null): Promise<Person> => {
    const seed = randomBytes(32);
    const signer = await createKeyPairSignerFromPrivateKeyBytes(seed);
    keys.set(name, signer);
    return { name, seat, address: signer.address, key: seed.toString("base64") };
  };
  const owner = await person("Owner", null);
  const people: Person[] = [];
  for (const [seat, s] of SEATS.entries()) if (s.person) people.push(await person(s.person, seat));
  people.push(await person(SPARE, null));
  const holder = (seat: number) => keys.get(SEATS[seat]!.person!)!;
  const boss = keys.get("Owner")!;

  const send = async (instructions: Instruction[], signers: KeyPairSigner[], until: "confirmed" | "finalized" = "confirmed") => {
    const { value } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
    const tx = await partiallySignTransaction([bank, ...signers].map((s) => s.keyPair), compileTransaction(appendTransactionMessageInstructions(instructions,
      setTransactionMessageLifetimeUsingBlockhash(value, setTransactionMessageFeePayer(bank.address, createTransactionMessage({ version: "legacy" }))))));
    assertIsSendableTransaction(tx);
    await rpc.sendTransaction(getBase64EncodedWireTransaction(tx), { encoding: "base64", preflightCommitment: "confirmed" }).send();
    for (let i = 0; i < 180; i++) {
      const { value: [status] } = await rpc.getSignatureStatuses([getSignatureFromTransaction(tx)]).send();
      if (status?.err) throw new Error("Solana refused the set-up");
      if (status?.confirmationStatus === "finalized" || status?.confirmationStatus === until) return;
      await sleep(500);
    }
    throw new Error("the set-up was not confirmed");
  };

  const orgId = randomBytes(8).readBigUInt64LE();
  const [org] = await findOrgPda({ orgId });
  const terms = (s: (typeof SEATS)[number]) => ({ limit: units(s.limit), signMax: units(s.signMax) });
  await send([await getCreateOrgInstructionAsync({ owner: boss, payer: bank, mint, orgId, ...terms(SEATS[0]!), holder: holder(0).address })], [boss]);
  const seats = await Promise.all(SEATS.slice(1).map((s, i) =>
    createSeat({ authority: boss, payer: bank, org, seatId: i + 1, parentPath: s.path, canManage: s.manages ?? false, ...terms(s) })));
  await send(seats.slice(0, 3), [boss]);
  await send(seats.slice(3), [boss]);
  const placed = SEATS.flatMap((s, seat) => (seat > 0 && s.person ? [{ seat, by: s.placedBy }] : []));
  await send(await Promise.all(placed.filter((p) => p.by === undefined).map((p) =>
    setHolder({ authority: boss, org, seatId: p.seat, above: [], holder: holder(p.seat).address }))), [boss]);
  for (const { seat, by } of placed) {
    if (by === undefined) continue;
    const { path } = SEATS[seat]!;
    await send([await setHolder({ authority: holder(by), org, seatId: seat, above: path, signerIndex: path.indexOf(by), holder: holder(seat).address })], [holder(by)]);
  }
  await send(await giveMoney(bank, mint, org, { usdc: "1600" }), [], "finalized");

  // From here on everything goes through the card service, as it does for a real person.
  const call = async (token: string | null, method: string, path: string, body?: object) => {
    const response = await fetch(api + path, {
      method, headers: token ? { authorization: `Bearer ${token}` } : {}, body: body && JSON.stringify(body), signal: AbortSignal.timeout(30_000),
    });
    const answer = (await response.json()) as any;
    if (!response.ok) throw new Error(`${method} ${path}: ${answer.error}`);
    return answer;
  };
  await Promise.all(CARDS.map(async ([seat, type, onCard, bought], i) => {
    const who = holder(seat);
    const { message } = await call(null, "POST", "/signin/challenge", { wallet: who.address });
    const [signed] = await who.signMessages([createSignableMessage(message)]);
    const { token } = await call(null, "POST", "/signin", { message, signature: Buffer.from(signed![who.address]!).toString("base64") });
    const id = randomUUID();
    const { tx } = await call(token, "POST", "/loads", { id, org, seat, onCard, newCard: { type, ...(type === "standard" && { phone: `+1415555010${i}` }) } });
    const back = await partiallySignTransaction([who.keyPair], getTransactionDecoder().decode(Buffer.from(tx, "base64")));
    await call(token, "POST", `/loads/${id}/submit`, { tx: Buffer.from(getTransactionEncoder().encode(back)).toString("base64") });
    // A standard card can take many minutes to switch on.
    for (let tries = 0; ; tries++) {
      const { state } = await call(token, "GET", `/loads/${id}`);
      if (state === "completed") break;
      if (state === "owed" || state === "returned" || tries > 1200) throw new Error(`the card for seat ${seat} is ${state}`);
      await sleep(1000);
    }
    const { card } = await call(token, "GET", `/orgs/${org}/seats/${seat}/card`);
    for (const [merchant, amount_usd, outcome] of bought) {
      const response = await fetch(`${vibed}/sandbox/cards/${card.id}/transactions`, {
        method: "POST", headers: { authorization: `Bearer ${vibedKey}`, "content-type": "application/json" }, body: JSON.stringify({ merchant, amount_usd, outcome }),
      });
      if (!response.ok) throw new Error(`a made-up purchase was refused: ${response.status}`);
    }
    await call(token, "DELETE", "/session");
  }));
  return { org, name: "Northwind", code: "NWND", madeAt: Date.now(), owner, people, titles: SEATS.map((s) => s.title) };
}
