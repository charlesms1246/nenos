// A company on an in-process chain running the real program, next to a fake Vibed.
// Needs the program built with its test-mint feature.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  address, appendTransactionMessageInstructions, compileTransaction, createKeyPairSignerFromPrivateKeyBytes,
  createTransactionMessage, generateKeyPairSigner, getAddressEncoder, getTransactionDecoder, getTransactionEncoder,
  lamports, partiallySignTransaction, setTransactionMessageFeePayer, type Address, type Instruction, type KeyPairSigner,
  type ReadonlyUint8Array,
} from "@solana/kit";
import { FailedTransactionMetadata, LiteSVM } from "litesvm";
import {
  createSeat, findConfigPda, findLoadRecordPda, findOrgPda, findSeatPda, findUsdcAccount, getConfigEncoder,
  getCreateOrgInstructionAsync, getLoadRecordDecoder, getOrgDecoder, getSeatDecoder, NENOS_PROGRAM_ADDRESS, setHolder, type Seat,
} from "@nenos/client";
import { startFakeVibed } from "../../../tests/fake-vibed/server.mjs";
import { present, type Chain } from "../src/chain.ts";
import { Loads } from "../src/loads.ts";
import { toBase } from "../src/money.ts";
import { Store } from "../src/store.ts";
import { Vibed } from "../src/vibed.ts";

const TOKEN = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const EMPTY = address("11111111111111111111111111111111");
const usd = toBase;

export async function company() {
  const svm = new LiteSVM();
  svm.addProgramFromFile(NENOS_PROGRAM_ADDRESS, new URL("../../../target/deploy/nenos.so", import.meta.url).pathname);
  // Always mid-month, so limits do not start over halfway through a test.
  const today = new Date();
  let clock = Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 10, 12);
  const setClock = () => { const c = svm.getClock(); c.unixTimestamp = BigInt(Math.floor(clock / 1000)); svm.setClock(c); };
  setClock();

  const put = (at: Address, programAddress: Address, data: ReadonlyUint8Array) => {
    const space = BigInt(data.length);
    svm.setAccount({ address: at, programAddress, data, space, executable: false, lamports: lamports(svm.minimumBalanceForRentExemption(space)) });
  };
  const read = (at: Address) => { const a = svm.getAccount(at); return a.exists && a.data.length ? a.data : null; };
  const mint = (await createKeyPairSignerFromPrivateKeyBytes(createHash("sha256").update("nenos test mint").digest())).address;
  const mintData = new Uint8Array(82);
  mintData[44] = 6;
  mintData[45] = 1;
  put(mint, TOKEN, mintData);
  const setTokens = async (wallet: Address, amount: bigint) => {
    const data = new Uint8Array(165);
    data.set(getAddressEncoder().encode(mint), 0);
    data.set(getAddressEncoder().encode(wallet), 32);
    new DataView(data.buffer).setBigUint64(64, amount, true);
    data[108] = 1;
    put(await findUsdcAccount(wallet, mint), TOKEN, data);
  };
  const tokens = async (wallet: Address) => {
    const data = read(await findUsdcAccount(wallet, mint));
    return data ? new DataView(Uint8Array.from(data).buffer).getBigUint64(64, true) : 0n;
  };

  const [service, owner, manager, member, stranger] = await Promise.all([1, 2, 3, 4, 5].map(() => generateKeyPairSigner())) as
    [KeyPairSigner, KeyPairSigner, KeyPairSigner, KeyPairSigner, KeyPairSigner];
  svm.airdrop(service.address, lamports(1_000_000_000_000n));
  const run = async (instructions: Instruction[], ...signers: KeyPairSigner[]) => {
    const message = appendTransactionMessageInstructions(instructions, svm.setTransactionMessageLifetimeUsingLatestBlockhash(
      setTransactionMessageFeePayer(service.address, createTransactionMessage({ version: "legacy" })),
    ));
    const result = svm.sendTransaction(await partiallySignTransaction([service, ...signers].map((s) => s.keyPair), compileTransaction(message)));
    if (result instanceof FailedTransactionMetadata) throw new Error(result.meta().logs().join("\n"));
    svm.expireBlockhash();
  };

  const [config, bump] = await findConfigPda();
  put(config, NENOS_PROGRAM_ADDRESS, getConfigEncoder().encode({ admin: owner.address, pendingAdmin: EMPTY, signer: service.address, bump }));
  // Seat 0: owner's deputy, seat 1: a manager, seat 2: a member who may sign up to $150.
  const [org] = await findOrgPda({ orgId: 1n });
  const byOwner = { authority: owner, payer: service, org };
  await run([await getCreateOrgInstructionAsync({ owner, payer: service, mint, orgId: 1n, limit: usd("5000"), signMax: usd("2000"), holder: EMPTY })], owner);
  await run([await createSeat({ ...byOwner, seatId: 1, parentPath: [0], limit: usd("1000"), signMax: usd("1000"), canManage: true })], owner);
  await run([await createSeat({ ...byOwner, seatId: 2, parentPath: [1, 0], limit: usd("600"), signMax: usd("150"), canManage: false })], owner);
  const place = async (seatId: number, holder: Address, until?: bigint) => run([await setHolder({ authority: owner, org, seatId, above: [], holder, until })], owner);
  await place(1, manager.address);
  await place(2, member.address);
  await setTokens(org, usd("3000"));
  await setTokens(service.address, usd("500"));

  // ---- the chain, with switches for things going wrong
  const net = { lose: false, dead: false, sent: 0, age: 0, now: () => clock };
  const seat = async (id: number, of = org): Promise<Seat> => present(getSeatDecoder().decode(read(await findSeatPda(of, id))!), net.now());
  const record = async (payAddress: Address) => {
    const data = read((await findLoadRecordPda({ payAddress }))[0]);
    return data ? getLoadRecordDecoder().decode(data) : null;
  };
  const chain: Chain = {
    async org(at) { const data = read(at); return data ? getOrgDecoder().decode(data) : null; },
    seat: (of, id) => seat(id, of),
    someSeats: (at) => Promise.all(at.map((a) => seat(a.seat, a.org).catch(() => null))),
    age: async () => net.age,
    async seatPath(of, id) {
      const path = [await seat(id, of)];
      while (path.at(-1)!.seatId !== 0) path.push(await seat(path.at(-1)!.parent, of));
      return path;
    },
    async seats(of) {
      return Promise.all(Array.from({ length: (await chain.org(of))!.nextSeat }, (_, id) => seat(id, of)));
    },
    record,
    async records() {
      const seen = await Promise.all(store.requestsIn("quoted", "sent", "landed", "switching", "completed", "owed", "returned", "dropped").map((r) => record(r.payAddress as Address)));
      return seen.filter((r) => r !== null);
    },
    lifetime: async () => { svm.expireBlockhash(); return { blockhash: svm.latestBlockhash() as never, lastValidBlockHeight: 100n }; },
    async send(tx) {
      net.sent++;
      if (net.lose) return;
      const result = svm.sendTransaction(getTransactionDecoder().decode(tx) as never);
      if (result instanceof FailedTransactionMetadata) throw new Error(result.meta().logs().join("\n"));
    },
    outcome: async (payAddress) => ((await record(payAddress)) ? "landed" : net.dead ? "dead" : "unknown"),
    usdc: tokens,
  };

  const fake = await startFakeVibed({ port: 0 });
  await fake.control("/advance", { seconds: (clock - Date.now()) / 1000 });
  const vibed = new Vibed(fake.url, "vbd_test_loads");
  const store = new Store(":memory:");
  const pages: string[] = [];
  const service_ = (over = {}) => new Loads({
    store, vibed, chain, signer: service, mint, partnerFeeBps: 100, sandbox: true, now: () => clock, page: (w) => pages.push(w), ...over,
  });

  return {
    fake, vibed, store, chain, net, org, mint, pages, service, owner, manager, member, stranger, seat, tokens, setTokens, place, record,
    loads: service_(), restart: service_,
    now: () => clock,
    async pass(seconds: number) {
      clock += seconds * 1000;
      setClock();
      await fake.control("/advance", { seconds });
    },
    vault: () => tokens(org),
    /** Gives the member in seat 2 a working card, without going through an order. */
    async card() {
      const { id } = await fake.control("/cards", { balance_usd: 0, type: "standard" });
      const s = await seat(2);
      store.addCard({ id, org, seat: 2, holderSeq: s.holderSeq, holder: s.holder, type: "standard", frozenBy: null, left: false });
      return id as string;
    },
    async sign(tx: Uint8Array, who: KeyPairSigner) {
      return new Uint8Array(getTransactionEncoder().encode(await partiallySignTransaction([who.keyPair], getTransactionDecoder().decode(tx))));
    },
    /** How many payments we asked Vibed to create. */
    async created() {
      const answer = await fake.control("/requests", undefined);
      const list = (Array.isArray(answer) ? answer : answer.data ?? answer.requests) as { method: string; path: string }[];
      return list.filter((r) => r.method === "POST" && /\/payments$/.test(r.path)).length;
    },
  };
}

export type Company = Awaited<ReturnType<typeof company>>;

export async function tap(c: Company, id: string, amount: string, who = c.member, extra = {}) {
  const p = await c.loads.prepare({ id, org: c.org, seat: 2, human: who.address, onCard: usd(amount), ...extra });
  assert.equal(p.status, "sign");
  return c.loads.submit(id, who.address, await c.sign((p as Extract<typeof p, { status: "sign" }>).tx, who));
}
