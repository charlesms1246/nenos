import {
  address, appendTransactionMessageInstructions, assertIsSendableTransaction, compileTransaction, createNoopSigner,
  createTransactionMessage, decompileTransactionMessage, fetchEncodedAccount, getBase64EncodedWireTransaction,
  getCompiledTransactionMessageDecoder, getPublicKeyFromAddress, getSignatureFromTransaction, getTransactionDecoder,
  getTransactionEncoder, isSolanaError, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, verifySignature,
  type Address, type Base64EncodedBytes, type Blockhash, type Instruction, type Rpc, type Signature, type SolanaRpcApi, type Transaction,
  type TransactionPartialSigner,
} from "@solana/kit";
import {
  decodeLoadRecord, fetchAllMaybeSeat, fetchAllSeat, fetchMaybeOrg, fetchOrg, fetchSeat, fetchSeatPath, findLoadRecordPda, findSeatPda, findUsdcAccount, getCloseLoadInstructionAsync, getLoadRecordDecoder, load,
  LOAD_RECORD_DISCRIMINATOR, NENOS_PROGRAM_ADDRESS, returnLoad, timeOver, TooDeep,
  type LoadRecord, type Org, type Seat,
} from "@nenos/client";

// Phantom may add this program's read-only checks to a transaction it signs.
const LIGHTHOUSE = address("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95");
const NOBODY = address("11111111111111111111111111111111");
const COMPUTE_BUDGET = address("ComputeBudget111111111111111111111111111111");

export interface Lifetime { blockhash: Blockhash; lastValidBlockHeight: bigint }

/** What the service needs from Solana. Every read is at `finalized`. */
export interface Chain {
  org(org: Address): Promise<Org | null>;
  seat(org: Address, seat: number): Promise<Seat>;
  /** Many seats of any organisations with few requests, in the order asked. Null where there is none. */
  someSeats(at: { org: Address; seat: number }[]): Promise<(Seat | null)[]>;
  /** The seat and all above it. Can be longer than the program's limit of levels: freezing must work there too. */
  seatPath(org: Address, seat: number): Promise<Seat[]>;
  seats(org: Address): Promise<Seat[]>;
  record(payAddress: Address): Promise<LoadRecord | null>;
  /** Every load record that is still open, for all organisations. */
  records(): Promise<LoadRecord[]>;
  lifetime(): Promise<Lifetime>;
  send(tx: Uint8Array): Promise<void>;
  /** "landed": the load record exists. "dead": it does not, and the transaction can never land. */
  outcome(payAddress: Address, lastValidHeight: bigint): Promise<"landed" | "dead" | "unknown">;
  usdc(wallet: Address): Promise<bigint>;
  /** How old the last final block is, in milliseconds. A node that has stopped would show people in seats they have left. */
  age(): Promise<number>;
}

export const STALE = 5 * 60_000;

/** True when we cannot know if the node took the transaction: it may still land. */
export const isUnsure = (e: unknown) =>
  (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError" || e instanceof TypeError)) || isSolanaError(e, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR);

function pathIn(all: Seat[], seat: number): Seat[] {
  const path = [all[seat]!];
  while (path.at(-1)!.seatId !== 0) {
    if (path.length > all.length) throw new Error("the seats form a loop");
    path.push(all[path.at(-1)!.parent]!);
  }
  return path;
}

/** The same chain for showing things only: a company's seats are read together and used for one second.
 * Never for loads, changes, freezing or card details. */
export function glance(chain: Chain): Chain {
  const seen = new Map<string, { until: number; read: Promise<{ org: Org | null; seats: Seat[] }> }>();
  const look = (org: Address) => {
    for (const [key, { until }] of seen) if (until < Date.now()) seen.delete(key);
    const known = seen.get(org);
    if (known) return known.read;
    const read = chain.org(org).then(async (o) => ({ org: o, seats: o ? await chain.seats(org) : [] }));
    seen.set(org, { until: Date.now() + 1000, read });
    read.catch(() => seen.delete(org));
    return read;
  };
  return { ...chain, org: async (org) => (await look(org)).org, seatPath: async (org, seat) => pathIn((await look(org)).seats, seat) };
}

/** Block times are estimates, and two nodes can be a little apart. */
const GRACE = 2 * 60_000;
/**
 * The holder is gone for certain, for what cannot be undone. `blockTime` is the time of a final block from before the seat
 * was read. Our own clock may be wrong, and only a block can show that nobody can give more time any more.
 */
export const isGone = (seat: Seat, blockTime: number) =>
  seat.holder === NOBODY && (seat.until === 0n || (Number.isFinite(blockTime) && timeOver(seat, blockTime - GRACE)));
/** Someone whose time in the seat is over is gone, although the chain still names them. Everything here reads seats through this. */
export const present = (seat: Seat, now = Date.now()): Seat => (timeOver(seat, now) ? { ...seat, holder: NOBODY } : seat);

export function rpcChain(rpc: Rpc<SolanaRpcApi>, mint: Address): Chain {
  const commitment = "finalized";
  const recordAt = async (payAddress: Address, minContextSlot?: bigint) => {
    const [pda] = await findLoadRecordPda({ payAddress });
    return fetchEncodedAccount(rpc, pda, { commitment, minContextSlot });
  };
  return {
    async org(at) {
      const account = await fetchMaybeOrg(rpc, at, { commitment });
      return account.exists ? account.data : null;
    },
    seat: async (org, seat) => present((await fetchSeat(rpc, await findSeatPda(org, seat), { commitment })).data),
    async someSeats(at) {
      const all = await Promise.all(at.map(({ org, seat }) => findSeatPda(org, seat)));
      const found: (Seat | null)[] = [];
      while (all.length) {
        const page = await fetchAllMaybeSeat(rpc, all.splice(0, 100), { commitment });
        found.push(...page.map((s) => (s.exists ? present(s.data) : null)));
      }
      return found;
    },
    async seatPath(org, seat) {
      try {
        return (await fetchSeatPath(rpc, org, seat)).map((s) => present(s));
      } catch (e) {
        if (!(e instanceof TooDeep)) throw e;
        return pathIn(await this.seats(org), seat);
      }
    },
    async age() {
      const time = await rpc.getBlockTime(await rpc.getSlot({ commitment }).send()).send();
      return time === null ? Infinity : Date.now() - Number(time) * 1000;
    },
    async seats(at) {
      const { data } = await fetchOrg(rpc, at, { commitment });
      const all = await Promise.all(Array.from({ length: data.nextSeat }, (_, id) => findSeatPda(at, id)));
      const pages: Address[][] = [];
      while (all.length) pages.push(all.splice(0, 100));
      return (await Promise.all(pages.map((p) => fetchAllSeat(rpc, p, { commitment })))).flat().map((s) => present(s.data));
    },
    async record(payAddress) {
      const account = await recordAt(payAddress);
      return account.exists ? decodeLoadRecord(account).data : null;
    },
    async records() {
      const found = await rpc.getProgramAccounts(NENOS_PROGRAM_ADDRESS, {
        commitment, encoding: "base64",
        filters: [{ memcmp: { offset: 0n, encoding: "base64", bytes: Buffer.from(LOAD_RECORD_DISCRIMINATOR).toString("base64") as Base64EncodedBytes } }],
      }).send();
      return found.map((f) => getLoadRecordDecoder().decode(Buffer.from(f.account.data[0], "base64")));
    },
    async lifetime() {
      return (await rpc.getLatestBlockhash({ commitment }).send()).value;
    },
    async send(tx) {
      const decoded = getTransactionDecoder().decode(tx);
      assertIsSendableTransaction(decoded);
      await rpc.sendTransaction(getBase64EncodedWireTransaction(decoded), { encoding: "base64" }).send();
    },
    async outcome(payAddress, lastValidHeight) {
      // Height first, record second and no older than it: a record missing after the
      // last possible block can never appear later.
      const { blockHeight, absoluteSlot } = await rpc.getEpochInfo({ commitment }).send();
      const account = await recordAt(payAddress, absoluteSlot);
      if (account.exists) return "landed";
      return blockHeight > lastValidHeight ? "dead" : "unknown";
    },
    async usdc(wallet) {
      const at = await fetchEncodedAccount(rpc, await findUsdcAccount(wallet, mint), { commitment });
      return at.exists ? new DataView(Uint8Array.from(at.data).buffer).getBigUint64(64, true) : 0n;
    },
  };
}

function compile(payer: Address, lifetime: Lifetime, instructions: Instruction[]) {
  return compileTransaction(appendTransactionMessageInstructions(
    instructions,
    setTransactionMessageLifetimeUsingBlockhash(
      lifetime,
      setTransactionMessageFeePayer(payer, createTransactionMessage({ version: "legacy" })),
    ),
  ));
}

function computeLimit(units: number): Instruction {
  const data = new Uint8Array(5);
  data[0] = 2;
  new DataView(data.buffer).setUint32(1, units, true);
  return { programAddress: COMPUTE_BUDGET, data };
}

const encode = (tx: Transaction) => new Uint8Array(getTransactionEncoder().encode(tx));

/** An unsigned transaction that we pay for. */
export const buildTx = (service: Address, lifetime: Lifetime, instructions: Instruction[]) =>
  encode(compile(service, lifetime, instructions));

/** The unsigned load, for the human's wallet to sign first. */
export async function buildLoad(input: {
  service: Address; human: Address; org: Address; mint: Address; payAddress: Address;
  path: number[]; amount: bigint; holderSeq: number; signerIndex: number; lifetime: Lifetime;
}): Promise<Uint8Array> {
  const service = createNoopSigner(input.service);
  const instruction = await load({
    cardService: service, human: createNoopSigner(input.human), payer: service, org: input.org, mint: input.mint,
    payAddress: input.payAddress, path: input.path, amount: input.amount, holderSeq: input.holderSeq,
    signerIndex: input.signerIndex,
  });
  return buildTx(input.service, input.lifetime, [computeLimit(200_000), instruction]);
}

function open(tx: Uint8Array) {
  const { messageBytes, signatures } = getTransactionDecoder().decode(tx);
  const compiled = getCompiledTransactionMessageDecoder().decode(messageBytes);
  if (compiled.version !== "legacy") throw new Error("the transaction format was changed");
  const instructions = decompileTransactionMessage(compiled).instructions as readonly Instruction[];
  return { messageBytes, signatures, instructions, payer: compiled.staticAccounts[0], blockhash: compiled.lifetimeToken };
}

const shape = (i: Instruction) =>
  JSON.stringify([i.programAddress, (i.accounts ?? []).map((a) => [a.address, a.role]), Buffer.from(i.data ?? []).toString("hex")]);

/**
 * Co-signs only if the wallet returned exactly what we built. The one change allowed is
 * added Lighthouse checks that do not touch our own account.
 */
export async function coSign(built: Uint8Array, returned: Uint8Array, human: Address, service: TransactionPartialSigner) {
  const ours = open(built);
  const theirs = open(returned);
  const changed = () => new Error("the signed transaction is not the one we prepared");
  // After a break-in our key is another one.
  if (!(service.address in ours.signatures)) throw new Error("it was prepared before our key changed. Go back and ask for it again");
  if (theirs.payer !== ours.payer || theirs.blockhash !== ours.blockhash) throw changed();
  if (Object.keys(theirs.signatures).sort().join() !== Object.keys(ours.signatures).sort().join()) throw changed();
  const [added, kept] = [true, false].map((l) => theirs.instructions.filter((i) => (i.programAddress === LIGHTHOUSE) === l));
  if (kept!.map(shape).join() !== ours.instructions.map(shape).join()) throw changed();
  if (added!.some((i) => i.accounts?.some((a) => a.address === service.address))) throw changed();

  const signature = theirs.signatures[human];
  if (!signature || !(await verifySignature(await getPublicKeyFromAddress(human), signature, theirs.messageBytes))) {
    throw new Error("the wallet's signature is missing or wrong");
  }
  return sign(getTransactionDecoder().decode(returned), service);
}

async function sign(tx: Transaction, service: TransactionPartialSigner): Promise<{ tx: Uint8Array; signature: Signature }> {
  const [signatures] = await service.signTransactions([tx as Parameters<TransactionPartialSigner["signTransactions"]>[0][0]]);
  const signed = { ...tx, signatures: { ...tx.signatures, ...signatures } };
  return { tx: encode(signed), signature: getSignatureFromTransaction(signed) };
}

/** Sends our own USDC into the vault, which restores the limits. */
export async function buildReturn(record: LoadRecord, amount: bigint, mint: Address, service: TransactionPartialSigner, lifetime: Lifetime) {
  const [pda] = await findLoadRecordPda({ payAddress: record.payAddress });
  const instruction = await returnLoad({
    sourceAuthority: service, source: await findUsdcAccount(service.address, mint), load: pda, org: record.org, mint,
    path: record.path.slice(0, record.pathLen), amount,
  });
  return sign(compile(service.address, lifetime, [instruction]), service);
}

export async function buildClose(payAddress: Address, service: TransactionPartialSigner, lifetime: Lifetime) {
  const [pda] = await findLoadRecordPda({ payAddress });
  return sign(compile(service.address, lifetime, [await getCloseLoadInstructionAsync({ cardService: service, load: pda })]), service);
}
