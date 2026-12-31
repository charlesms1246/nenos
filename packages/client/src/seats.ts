import {
  AccountRole,
  address,
  getAddressEncoder,
  getProgramDerivedAddress,
  getU32Encoder,
  type AccountMeta,
  type Address,
  type FetchAccountConfig,
  type Instruction,
} from "@solana/kit";
import { fetchSeat, type Seat } from "./generated/accounts/index.ts";
import {
  getCreateSeatInstruction,
  getLoadInstructionAsync,
  getMoveSeatInstruction,
  getReturnLoadInstruction,
  getSetHolderInstruction,
  getSetTermsInstruction,
  type CreateSeatInput,
  type LoadAsyncInput,
  type MoveSeatInput,
  type ReturnLoadInput,
  type SetHolderInput,
  type SetTermsInput,
} from "./generated/instructions/index.ts";
import { NENOS_PROGRAM_ADDRESS } from "./generated/programs/index.ts";

/** The program checks no longer path than this, from a seat up to seat 0. */
export const MAX_LEVELS = 8;
/** The month as the program counts it, in UTC. A seat's `spent` counts only for this one. */
export const monthOf = (ms = Date.now()) => { const d = new Date(ms); return d.getUTCFullYear() * 12 + d.getUTCMonth() + 1; };
const TOKEN_PROGRAM = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ATA_PROGRAM = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

/** Seat ids from a seat up to seat 0. */
export type SeatPath = readonly number[];

export async function findSeatPda(org: Address, seatId: number): Promise<Address> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: NENOS_PROGRAM_ADDRESS,
    seeds: ["seat", getAddressEncoder().encode(org), getU32Encoder().encode(seatId)],
  });
  return pda;
}

/** The associated USDC account of a wallet. For an org address this is the vault. */
export async function findUsdcAccount(wallet: Address, mint: Address): Promise<Address> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: ATA_PROGRAM,
    seeds: [wallet, TOKEN_PROGRAM, mint].map((a) => getAddressEncoder().encode(a)),
  });
  return pda;
}

/** The program lets a team be moved below the last level. Its loads fail there. */
export class TooDeep extends Error {}

/** Reads a seat and every seat above it from the chain, at `finalized` unless told otherwise. */
export async function fetchSeatPath(
  rpc: Parameters<typeof fetchSeat>[0],
  org: Address,
  seatId: number,
  config: FetchAccountConfig = { commitment: "finalized" },
): Promise<Seat[]> {
  const seats: Seat[] = [];
  for (let id = seatId; ; id = seats[seats.length - 1].parent) {
    if (seats.length === MAX_LEVELS) throw new TooDeep(`Seat ${seatId} is deeper than ${MAX_LEVELS} levels`);
    seats.push((await fetchSeat(rpc, await findSeatPda(org, id), config)).data);
    if (id === 0) return seats;
  }
}

async function withSeats<T extends Instruction>(
  instruction: T,
  org: Address,
  ids: SeatPath,
  role: AccountRole.READONLY | AccountRole.WRITABLE,
): Promise<T> {
  const seats: AccountMeta[] = await Promise.all(
    ids.map(async (id) => ({ address: await findSeatPda(org, id), role })),
  );
  return { ...instruction, accounts: [...(instruction.accounts ?? []), ...seats] };
}

type OnSeat<T> = Omit<T, "org" | "seat" | "signerIndex"> & {
  org: Address;
  seatId: number;
  /** The signer's place in the path. Leave out when the owner signs. */
  signerIndex?: number;
};

/** `seatId` is `Org.nextSeat`. The new seat starts empty. */
export async function createSeat(input: OnSeat<CreateSeatInput> & { parentPath: SeatPath }) {
  const seat = await findSeatPda(input.org, input.seatId);
  const instruction = getCreateSeatInstruction({ ...input, seat, signerIndex: input.signerIndex ?? 0 });
  return withSeats(instruction, input.org, input.parentPath, AccountRole.READONLY);
}

function refuseSeatZero(seatId: number) {
  if (seatId === 0) throw new Error("Seat 0 can only be changed by the owner tool");
}

/**
 * `above` runs from the seat's parent to seat 0. Leave it empty when the owner signs.
 * `until` is the second from which the person counts as gone. Leave it out for no end.
 */
export async function setHolder(input: OnSeat<Omit<SetHolderInput, "until">> & { above: SeatPath; until?: bigint }) {
  refuseSeatZero(input.seatId);
  const seat = await findSeatPda(input.org, input.seatId);
  const instruction = getSetHolderInstruction({ ...input, until: input.until ?? 0n, seat, signerIndex: input.signerIndex ?? 0 });
  return withSeats(instruction, input.org, input.above, AccountRole.READONLY);
}

/** `above` as in `setHolder`. A null field stays as it is. */
export async function setTerms(input: OnSeat<Omit<SetTermsInput, "until">> & { above: SeatPath; until?: bigint | null }) {
  refuseSeatZero(input.seatId);
  const seat = await findSeatPda(input.org, input.seatId);
  const instruction = getSetTermsInstruction({ ...input, until: input.until ?? null, seat, signerIndex: input.signerIndex ?? 0 });
  return withSeats(instruction, input.org, input.above, AccountRole.READONLY);
}

/** `signerIndex` is the signer's place in `newParentPath`. `above` may be empty when the owner signs. */
export async function moveSeat(
  input: OnSeat<Omit<MoveSeatInput, "newPathLen">> & { newParentPath: SeatPath; above: SeatPath },
) {
  const instruction = getMoveSeatInstruction({
    ...input,
    seat: await findSeatPda(input.org, input.seatId),
    newPathLen: input.newParentPath.length,
    signerIndex: input.signerIndex ?? 0,
  });
  return withSeats(instruction, input.org, [...input.newParentPath, ...input.above], AccountRole.READONLY);
}

/** `path` starts at the seat being loaded. `signerIndex` is the human's place in it. */
export async function load(input: Omit<LoadAsyncInput, "org"> & { org: Address; path: SeatPath }) {
  return withSeats(await getLoadInstructionAsync(input), input.org, input.path, AccountRole.WRITABLE);
}

/** `path` is the first `pathLen` entries of the load record's `path`. */
export async function returnLoad(
  input: Omit<ReturnLoadInput, "vault" | "mint"> & { org: Address; mint: Address; path: SeatPath },
) {
  const vault = await findUsdcAccount(input.org, input.mint);
  return withSeats(getReturnLoadInstruction({ ...input, vault }), input.org, input.path, AccountRole.WRITABLE);
}

/** True once the time of the person in this seat is over. They then count as gone, though their wallet is still written there. */
export const timeOver = (seat: Pick<Seat, "until">, now = Date.now()) => seat.until !== 0n && BigInt(Math.floor(now / 1000)) >= seat.until;
/** Block times are estimates, and two nodes can be a little apart. */
const GRACE = 2 * 60_000;
/** The same for what cannot be undone. `blockTime` is that of a final block, because our own clock may be wrong. After it, nobody can give more time. */
export const surelyOver = (seat: Pick<Seat, "until">, blockTime: number) => Number.isFinite(blockTime) && timeOver(seat, blockTime - GRACE);
