import "server-only";
import { cache } from "react";
import { address, fetchEncodedAccount, isAddress, type Address, type Base58EncodedBytes, type Signature } from "@solana/kit";
import { connect, fetchAllSeat, fetchMaybeOrg, findSeatPda, findUsdcAccount, getSeatDecoder, NENOS_PROGRAM_ADDRESS } from "@nenos/client";
import { getNames, getOpenRemovals } from "./db.ts";
import { min } from "./money.ts";

export const NONE = address("11111111111111111111111111111111");
const MINT = address(process.env.NENOS_MINT ?? "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU");
export const rpc = connect(process.env.SOLANA_RPC_URL ?? "http://127.0.0.1:8899");
const read = { commitment: "confirmed" } as const;

export interface Seat {
  id: number; parent: number | null; holder: string | null; holderSeq: number; limit: bigint;
  /** Loaded this month by this seat and all below, fees included. Some of it may still be on the cards. */
  spent: bigint; signMax: bigint;
  canManage: boolean; active: boolean;
  /** Their removal has started, so they may no longer load, approve or manage. */
  leaving: boolean;
  /** Every seat from here up to seat 0 is open. */
  open: boolean;
  /** Seat ids from this one up to seat 0. */
  path: number[];
  /** What can still leave the vault through this seat this month: the tightest limit on the path. */
  left: bigint;
  title: string; person: string | null; badge: string;
}
export interface Company { org: string; name: string; owner: string; vault: string; balance: bigint; seats: Seat[]; resets: string }

export const getCompany = cache(async (orgText: string): Promise<Company | null> => {
  if (!isAddress(orgText)) return null;
  const org = orgText as Address;
  const account = await fetchMaybeOrg(rpc, org, read);
  if (!account.exists || account.programAddress !== NENOS_PROGRAM_ADDRESS) return null;

  const addresses = await Promise.all(Array.from({ length: account.data.nextSeat }, (_, id) => findSeatPda(org, id)));
  const pages: Address[][] = [];
  for (let i = 0; i < addresses.length; i += 100) pages.push(addresses.slice(i, i + 100));
  const vault = await findUsdcAccount(org, MINT);
  const [vaultAccount, ...seatPages] = await Promise.all([fetchEncodedAccount(rpc, vault, read), ...pages.map((p) => fetchAllSeat(rpc, p, read))]);
  const balance = vaultAccount.exists ? new DataView(vaultAccount.data.buffer, vaultAccount.data.byteOffset).getBigUint64(64, true) : 0n;

  const now = new Date();
  const month = now.getUTCFullYear() * 12 + now.getUTCMonth() + 1;
  const { company, titles, people } = getNames(org);
  const code = company?.code ?? codeOf(org);
  const leaving = new Set(getOpenRemovals(org).map((r) => `${r.seat}.${r.seq}`));
  const seats = seatPages.flat().map(({ data: s }): Seat => ({
    id: s.seatId, parent: s.seatId === 0 ? null : s.parent, holder: s.holder === NONE ? null : s.holder, holderSeq: s.holderSeq,
    limit: s.limit, spent: s.month === month ? s.spent : 0n, signMax: s.signMax, canManage: s.canManage, active: s.active,
    leaving: s.holder !== NONE && leaving.has(`${s.seatId}.${s.holderSeq}`), open: true, path: [], left: 0n,
    title: titles.get(s.seatId) ?? `Seat ${s.seatId}`,
    person: s.holder === NONE ? null : people.get(`${s.seatId}.${s.holderSeq}`) ?? short(s.holder),
    badge: badgeOf(code, s.seatId, s.holderSeq),
  }));
  for (const seat of seats) {
    for (let at: number | null = seat.id; at !== null; at = seats[at].parent) seat.path.push(at);
    const path = seat.path.map((id) => seats[id]);
    seat.open = path.every((s) => s.active);
    seat.left = path.map((s) => (s.limit > s.spent ? s.limit - s.spent : 0n)).reduce(min);
  }
  const resets = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
  return { org, name: company?.name ?? short(org), owner: account.data.owner, vault, balance, seats, resets };
});

/** The limits a load from this seat has to pass. Seat 0's limit is the whole company's. */
export const limitsOf = (company: Company, seat: Seat) => seat.path.map((id) => {
  const { title, limit, spent } = company.seats[id];
  return { id, title: id === 0 ? `Whole company (${title})` : title, limit, spent };
});

export const codeOf = (org: string) => org.slice(0, 4).toUpperCase();
export const badgeOf = (code: string, seat: number, seq: number) => `${code}-${String(seat).padStart(4, "0")}.${seq}`;
export const short = (key: string) => `${key.slice(0, 4)}…${key.slice(-4)}`;

/** The wallet holds an open managing seat strictly above this one. The owner uses the owner tool instead. */
export const isAbove = (company: Company, wallet: string, seatId: number) =>
  company.seats[seatId].path.slice(1).some((id) => manages(company.seats[id], wallet));
export const manages = (seat: Seat, wallet: string) => seat.holder === wallet && seat.canManage && seat.open && !seat.leaving;
/** The nearest open managing seat above that may sign for this total. The card service decides again before anything is signed. */
export const approverOf = (company: Company, seatId: number, total: bigint) => {
  const path = company.seats[seatId].path.map((id) => company.seats[id]);
  return path.find((s, i) => i > 0 && s.holder && s.canManage && !s.leaving && path.slice(i).every((up) => total <= up.signMax));
};
/** Seats this person may move the given seat under. They must sit above both the old place and the new one. */
export function placesFor(company: Company, wallet: string, seat: Seat): Seat[] {
  const levels = Math.max(...company.seats.filter((s) => s.path.includes(seat.id)).map((s) => s.path.length)) - seat.path.length + 1;
  return company.seats.filter((to) => to.id !== seat.parent && to.canManage && to.open && !to.leaving && !to.path.includes(seat.id) &&
    to.path.length + levels <= MAX_LEVELS && to.path.some((id) => seat.path.slice(1).includes(id) && manages(company.seats[id], wallet)));
}
const MAX_LEVELS = 8;
export const belongs = (company: Company, wallet: string) => company.owner === wallet || company.seats.some((s) => s.holder === wallet);

/** Every seat this wallet holds and every organisation it owns. Anyone can seat any wallet, so this list can be long. */
export async function findPlaces(wallet: string) {
  const accounts = (offset: bigint, bytes: number) => rpc.getProgramAccounts(NENOS_PROGRAM_ADDRESS, {
    commitment: "confirmed", encoding: "base64",
    filters: [{ dataSize: BigInt(bytes) }, { memcmp: { offset, bytes: wallet as Base58EncodedBytes, encoding: "base58" } }],
  }).send();
  const [owned, held] = await Promise.all([accounts(16n, 85), accounts(48n, 111)]);
  const seats = held.map((a) => getSeatDecoder().decode(Buffer.from(a.account.data[0], "base64"))).map((s) => ({ org: s.org as string, id: s.seatId, seq: s.holderSeq }));
  return { seats, orgs: [...new Set([...owned.map((a) => a.pubkey as string), ...seats.map((s) => s.org)])] };
}

/** Waits until a change is final. The card service reads only final state, so the next change needs this too. */
export async function settled(signature: string): Promise<void> {
  for (let i = 0; i < 80; i++) {
    const { value: [status] } = await rpc.getSignatureStatuses([signature as Signature]).send();
    if (status?.err) throw new Error("Solana refused this change. Nothing was changed.");
    if (status && status.confirmationStatus === "finalized") return;
    await new Promise((resolve) => setTimeout(resolve, 750));
  }
  throw new Error("Solana has not confirmed this yet. Reload the page in a minute before trying again.");
}
