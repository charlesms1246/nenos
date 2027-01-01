import "server-only";
import { cache } from "react";
import { address, fetchEncodedAccounts, isAddress, type Address, type Base58EncodedBytes } from "@solana/kit";
import { connect, findSeatPda, findUsdcAccount, getOrgDecoder, getSeatDecoder, MAX_LEVELS, monthOf, NENOS_PROGRAM_ADDRESS, timeOver } from "@nenos/client";
import { limitName, manages } from "./above.ts";
import { getMoved, getNames, getOpenRemovals } from "./db.ts";
import { min } from "./money.ts";
import { ownAndTeam } from "./own.ts";
import { share } from "./share.ts";

export const NONE = address("11111111111111111111111111111111");
const MINT = address(process.env.NENOS_MINT ?? "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU");
export const rpc = connect(process.env.SOLANA_RPC_URL ?? "http://127.0.0.1:8899");
/** Of the year 9999. Someone who does not use this site can set any end, and later ones are no dates. */
const LAST_SECOND = 253_402_300_799n;
const read = { commitment: "confirmed" } as const;

export interface Seat {
  id: number; parent: number | null; holder: string | null; holderSeq: number; limit: bigint;
  /** Loaded this month by this seat and all below, fees included. Some of it may still be on the cards. */
  spent: bigint; signMax: bigint;
  canManage: boolean; active: boolean;
  /** Their removal has started, so they may no longer load, approve or manage. */
  leaving: boolean;
  /** When the time of the person in it ends, in milliseconds. */
  until: number | null;
  /** Whose time in it is over, while nobody else was placed. They no longer count as the holder. */
  ended: { wallet: string; name: string; until: bigint } | null;
  /** Every seat from here up to seat 0 is open. */
  open: boolean;
  /** Seat ids from this one up to seat 0. */
  path: number[];
  /** What can still leave the vault through this seat this month: the tightest limit on the path. */
  left: bigint;
  /** `spent` taken apart: this seat itself, and the seats below. See ownAndTeam. */
  split: { own: bigint; team: bigint } | null;
  title: string; person: string | null; badge: string;
}
export interface Company { org: string; name: string; owner: string; vault: string; balance: bigint; seats: Seat[]; resets: string }

/** Solana reads up to 100 accounts in one request: the organisation, its vault and the first seats. */
const AT_ONCE = 100;
const FIRST = 30;
const { get: readChain, forget: forgetCompany } = share(async (org: string) => {
  const at = org as Address;
  const places = async (from: number, to: number) => Promise.all(Array.from({ length: to - from }, (_, i) => findSeatPda(at, from + i)));
  const vault = await findUsdcAccount(at, MINT);
  const [orgAccount, vaultAccount, ...first] = await fetchEncodedAccounts(rpc, [at, vault, ...(await places(0, FIRST))], read);
  if (!orgAccount.exists || orgAccount.programAddress !== NENOS_PROGRAM_ADDRESS) return null;
  const { owner, nextSeat } = getOrgDecoder().decode(orgAccount.data);
  const pages: Promise<typeof first>[] = [];
  for (let i = FIRST; i < nextSeat; i += AT_ONCE) pages.push(places(i, Math.min(i + AT_ONCE, nextSeat)).then((p) => fetchEncodedAccounts(rpc, p, read)));
  const seats = [...first, ...(await Promise.all(pages)).flat()].slice(0, nextSeat).map((a) => {
    if (!a.exists) throw new Error("a seat could not be read");
    return getSeatDecoder().decode(a.data);
  });
  const balance = vaultAccount.exists ? new DataView(vaultAccount.data.buffer, vaultAccount.data.byteOffset).getBigUint64(64, true) : 0n;
  return { owner, vault, balance, seats };
}, 1500);
export { forgetCompany };

export const getCompany = cache(async (org: string): Promise<Company | null> => {
  const chain = isAddress(org) ? await readChain(org) : null;
  if (!chain) return null;
  const { owner, vault, balance } = chain;

  const now = new Date();
  const month = monthOf(now.getTime());
  const { company, titles, people } = getNames(org);
  const code = company?.code ?? codeOf(org);
  const leaving = new Set(getOpenRemovals(org).map((r) => `${r.seat}.${r.seq}`));
  // Someone whose time is over is gone, although the chain still names them.
  const seats = chain.seats.map((s) => (timeOver(s, now.getTime()) ? { ...s, holder: NONE, was: s.holder } : { ...s, was: NONE })).map((s): Seat => ({
    id: s.seatId, parent: s.seatId === 0 ? null : s.parent, holder: s.holder === NONE ? null : s.holder, holderSeq: s.holderSeq,
    limit: s.limit, spent: s.month === month ? s.spent : 0n, signMax: s.signMax, canManage: s.canManage, active: s.active,
    until: s.holder === NONE || s.until === 0n ? null : Number(min(s.until, LAST_SECOND)) * 1000,
    ended: s.was === NONE ? null : { wallet: s.was, name: people.get(`${s.seatId}.${s.holderSeq}`) ?? short(s.was), until: s.until },
    leaving: s.holder !== NONE && leaving.has(`${s.seatId}.${s.holderSeq}`), open: true, path: [], left: 0n, split: null,
    title: titles.get(s.seatId) ?? `Seat ${s.seatId}`,
    person: s.holder === NONE ? null : people.get(`${s.seatId}.${s.holderSeq}`) ?? short(s.holder),
    badge: badgeOf(code, s.seatId, s.holderSeq),
  }));
  const moved = getMoved(org, month);
  for (const seat of seats) {
    seat.split = ownAndTeam(seats, seat.id, moved);
    for (let at: number | null = seat.id; at !== null; at = seats[at].parent) seat.path.push(at);
    const path = seat.path.map((id) => seats[id]);
    seat.open = path.every((s) => s.active);
    seat.left = path.map((s) => (s.limit > s.spent ? s.limit - s.spent : 0n)).reduce(min);
  }
  const resets = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
  return { org, name: company?.name ?? short(org), owner, vault, balance, seats, resets };
});

/** The limits a load from this seat has to pass. Seat 0's limit is the whole company's. */
export const limitsOf = (company: Company, seat: Seat) => seat.path.map((id) => {
  const { title, limit, spent } = company.seats[id];
  return { id, title: limitName(id, title), limit, spent };
});

export const childrenOf = (company: Company, id: number) => company.seats.filter((s) => s.parent === id);

export const codeOf = (org: string) => org.slice(0, 4).toUpperCase();
export const badgeOf = (code: string, seat: number, seq: number) => `${code}-${String(seat).padStart(4, "0")}.${seq}`;
export const short = (key: string) => `${key.slice(0, 4)}…${key.slice(-4)}`;

/** The wallet holds an open managing seat strictly above this one. The owner uses the owner tool instead. */
export const isAbove = (company: Company, wallet: string, seatId: number) =>
  company.seats[seatId].path.slice(1).some((id) => manages(company.seats[id], wallet));
export { manages };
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
export const belongs = (company: Company, wallet: string) => company.owner === wallet || company.seats.some((s) => s.holder === wallet);

/** Every seat this wallet holds and every organisation it owns. Anyone can seat any wallet, so this list can be long. */
export async function findPlaces(wallet: string) {
  const accounts = (offset: bigint, bytes: number) => rpc.getProgramAccounts(NENOS_PROGRAM_ADDRESS, {
    commitment: "confirmed", encoding: "base64",
    filters: [{ dataSize: BigInt(bytes) }, { memcmp: { offset, bytes: wallet as Base58EncodedBytes, encoding: "base58" } }],
  }).send();
  const [owned, held] = await Promise.all([accounts(16n, 85), accounts(48n, 119)]);
  const seats = held.map((a) => getSeatDecoder().decode(Buffer.from(a.account.data[0], "base64"))).filter((s) => !timeOver(s)).map((s) => ({ org: s.org as string, id: s.seatId, seq: s.holderSeq }));
  return { seats, orgs: [...new Set([...owned.map((a) => a.pubkey as string), ...seats.map((s) => s.org)])] };
}
