// Starts the whole system on this computer with a made-up company in it, for looking at screens and for tests.
// Needs target/deploy/nenos.so built with the test-mint feature. Everything is test money and is deleted at the end.
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  appendTransactionMessageInstructions, compileTransaction, createSignableMessage, createSolanaRpc, createTransactionMessage, generateKeyPairSigner,
  getBase64EncodedWireTransaction, getSignatureFromTransaction, getTransactionDecoder, getTransactionEncoder, partiallySignTransaction,
  setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash, type Instruction, type KeyPairSigner,
} from "@solana/kit";
import { createSeat, findOrgPda, getCreateOrgInstructionAsync, setHolder } from "@nenos/client";
import { startLocal } from "../../card-service/dev/local.ts";

const SEATS: { title: string; parents: number[]; person?: string; limit: number; signMax: number; manages?: boolean }[] = [
  { title: "Finance lead", parents: [], person: "Priya Nair", limit: 1560, signMax: 500, manages: true },
  { title: "Sales lead", parents: [0], person: "Maya Lindqvist", limit: 600, signMax: 250, manages: true },
  { title: "Sales rep", parents: [1, 0], person: "Sam Okoye", limit: 312, signMax: 60 },
  { title: "Contractor", parents: [1, 0], person: "Dario Conti", limit: 600, signMax: 100 },
  { title: "Engineering lead", parents: [0], person: "Ines Duarte", limit: 700, signMax: 300, manages: true },
  { title: "Backend engineer", parents: [4, 0], person: "Tomasz Zielinski", limit: 312, signMax: 220 },
  { title: "Test engineer", parents: [4, 0], limit: 156, signMax: 60 },
];
/** Seat, card type, first amount, then what was bought with it. */
const CARDS: [number, "standard" | "online", string, [string, string, string?][]][] = [
  [0, "online", "50", [["Notion Labs", "27.25"]]],
  [1, "standard", "150", [["Uber Trip", "18.70"], ["Zoom.us", "15.99"], ["LinkedIn Premium", "39.99", "declined"], ["Pret A Manger 0312", "11.45"], ["Trainline London", "38.60"]]],
  [2, "online", "45", [["Uber Trip", "13.85"]]],
  [3, "online", "70", [["Figma", "45.00"]]],
  [5, "standard", "180", [["Cloudflare", "40.00"], ["Hetzner Online", "41.60"]]],
];
const units = (dollars: number) => BigInt(dollars) * 1_000_000n;

/** `empty` starts the system without the company, for tests that make their own. */
export async function startNorthwind({ empty = false, ...options }: { shift?: number; fast?: boolean; empty?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "nenos-northwind-"));
  const local = await startLocal({ quiet: true, ...options });
  const stop = async () => { await local.stop(); rmSync(dir, { recursive: true, force: true }); };
  try {
    const database = process.env.NENOS_WEB_DB = join(dir, "web.db");
    const db = await import("../lib/db.ts");
    const rpc = createSolanaRpc(local.rpc);
    const owner = await generateKeyPairSigner();
    const people = new Map<string, KeyPairSigner>();
    for (const { person } of SEATS) if (person) people.set(person.split(" ")[0], await generateKeyPairSigner());
    const holder = (seat: number) => people.get(SEATS[seat].person!.split(" ")[0])!;

    const env = { CARD_SERVICE_URL: local.api, SOLANA_RPC_URL: local.rpc, NENOS_MINT: local.mint as string, NENOS_WEB_DB: database };
    const orgId = 7n;
    const [org] = await findOrgPda({ orgId });
    // Cards and loads go through the card service, as they do for a real person.
    const call = async (token: string | null, method: string, path: string, body?: object) => {
      const response = await fetch(local.api + path, { method, headers: token ? { authorization: `Bearer ${token}` } : {}, body: body && JSON.stringify(body) });
      const answer = await response.json() as any;
      if (!response.ok) throw new Error(`${method} ${path}: ${answer.error}`);
      return answer;
    };
    const login = async (who: KeyPairSigner): Promise<string> => {
      const { message } = await call(null, "POST", "/signin/challenge", { wallet: who.address });
      const [signed] = await who.signMessages([createSignableMessage(message)]);
      return (await call(null, "POST", "/signin", { message, signature: Buffer.from(signed[who.address]!).toString("base64") })).token;
    };
    if (empty) return { local, org, owner, people, login, env, stop };
    await local.fund(owner.address, { sol: "1" });
    const terms = (s: (typeof SEATS)[number]) => ({ limit: units(s.limit), signMax: units(s.signMax) });
    const asOwner = async (instructions: Instruction[], until: "confirmed" | "finalized") => {
      const { value } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
      const tx = await partiallySignTransaction([owner.keyPair], compileTransaction(appendTransactionMessageInstructions(instructions,
        setTransactionMessageLifetimeUsingBlockhash(value, setTransactionMessageFeePayer(owner.address, createTransactionMessage({ version: "legacy" }))))));
      await rpc.sendTransaction(getBase64EncodedWireTransaction(tx), { encoding: "base64", preflightCommitment: "confirmed" }).send();
      for (let i = 0; i < 160; i++) {
        const { value: [status] } = await rpc.getSignatureStatuses([getSignatureFromTransaction(tx)]).send();
        if (status?.err) throw new Error("Solana refused the set-up");
        if (status?.confirmationStatus === "finalized" || status?.confirmationStatus === until) return;
        await sleep(250);
      }
      throw new Error("the set-up was not confirmed");
    };
    await asOwner([await getCreateOrgInstructionAsync({ owner, payer: owner, mint: local.mint, orgId, ...terms(SEATS[0]), holder: holder(0).address })], "confirmed");
    const make = SEATS.slice(1).map((s, i) => createSeat({ authority: owner, payer: owner, org, seatId: i + 1, parentPath: s.parents, canManage: s.manages ?? false, ...terms(s) }));
    await asOwner(await Promise.all(make.slice(0, 3)), "confirmed");
    await asOwner(await Promise.all(make.slice(3)), "confirmed");
    const place = SEATS.flatMap((s, i) => (i > 0 && s.person ? [setHolder({ authority: owner, org, seatId: i, above: [], holder: holder(i).address })] : []));
    await asOwner(await Promise.all(place), "finalized");
    await local.fund(org, { usdc: "1600" });

    db.saveCompany(org, "Northwind", "NWND");
    SEATS.forEach((s, i) => { db.saveTitle(org, i, s.title); if (s.person) db.savePerson(org, i, 1, s.person, holder(i).address); });

    await local.fake.control("/settings", { activation_ms: 1000 });
    const vibed = async (path: string, body: object) => {
      const response = await fetch(local.fake.url + path, { method: "POST", headers: { authorization: "Bearer vbd_test_local" }, body: JSON.stringify(body) });
      if (!response.ok) throw new Error(`fake Vibed ${path}: ${await response.text()}`);
    };
    await Promise.all(CARDS.map(async ([seat, type, onCard, bought], i) => {
      const token = await login(holder(seat));
      const id = randomUUID();
      const { tx } = await call(token, "POST", "/loads", { id, org, seat, onCard, newCard: { type, ...(type === "standard" && { phone: `+1415555010${i}` }) } });
      const signed = await partiallySignTransaction([holder(seat).keyPair], getTransactionDecoder().decode(Buffer.from(tx, "base64")));
      await call(token, "POST", `/loads/${id}/submit`, { tx: Buffer.from(getTransactionEncoder().encode(signed)).toString("base64") });
      for (let tries = 0; (await call(token, "GET", `/loads/${id}`)).state !== "completed"; tries++) {
        if (tries > 240) throw new Error(`the card for seat ${seat} never arrived\n${local.log()}`);
        await sleep(500);
      }
      const { card } = await call(token, "GET", `/orgs/${org}/seats/${seat}/card`);
      for (const [merchant, amount_usd, outcome] of bought) await vibed(`/sandbox/cards/${card.id}/transactions`, { merchant, amount_usd, outcome });
    }));

    return { local, org, owner, people, login, env, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

if (import.meta.main ?? process.argv[1] === new URL(import.meta.url).pathname) {
  const { org, env, people, login, stop } = await startNorthwind();
  console.log(`Northwind is ready: ${org}\n\nStart the site with:\n${Object.entries(env).map(([k, v]) => `  ${k}=${v} \\`).join("\n")}\n  pnpm dev\n`);
  console.log("To look around as someone, set the cookie `nenos` to their test token:");
  for (const [name, signer] of people) console.log(`  ${name.padEnd(8)}${await login(signer)}`);
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void stop().then(() => process.exit(0)));
}
