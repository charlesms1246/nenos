// What happened in one month, worked out from Solana alone.
import { isSome, type Address, type Rpc, type Signature, type SolanaRpcApi } from "@solana/kit";
import { readCalls, type Seat } from "@nenos/client";
import { NenosInstruction as Kind, parseNenosInstruction } from "@nenos/client/owner";

const PAGE = 1000;
const AT_ONCE = 5; // public nodes allow about 40 of these in 10 seconds

interface Event { time: Date; signature: string }
export interface LoadEvent extends Event { seat: number; amount: bigint; human: Address; ownLoad: boolean; to: Address }
export interface Summary {
  /** Loaded less what was returned, by seat number. `below` includes the seat itself. */
  seats: { own: bigint; below: bigint; loads: number }[];
  loads: LoadEvent[];
  people: (Event & { seat: number; holder: Address; by: Address })[];
  changes: (Event & { text: string; by: Address })[];
  returned: (Event & { seat: number | null; amount: bigint; thisMonth: boolean })[];
  withdrawals: (Event & { amount: bigint; to: Address })[];
  /** Why this may leave something out. Empty when everything was there. */
  gaps: string[];
}

export function parseMonth(text: string, now = new Date()) {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(text);
  if (!match) return null;
  const [year, month] = [Number(match[1]), Number(match[2])];
  const [start, end] = [Date.UTC(year, month - 1, 1), Date.UTC(year, month, 1)];
  if (start > now.getTime()) return null;
  return { start: start / 1000, end: end / 1000, current: end > now.getTime(), number: year * 12 + month };
}

export async function readMonth(o: {
  rpc: Rpc<SolanaRpcApi>; org: Address; vault: Address; month: NonNullable<ReturnType<typeof parseMonth>>;
  /** Addresses of all seats, by number. */
  seatAt: Address[];
  /** The seats as they are after the history was read. */
  readSeats: () => Promise<Seat[]>;
  usdc: (units: bigint) => string; none: Address; progress?: (text: string) => void;
}): Promise<Summary> {
  const { rpc, org, vault, month, seatAt, usdc } = o;
  const gaps: string[] = [];
  const numberOf = new Map(seatAt.map((at, i) => [at, i]));

  // Every change names the organisation, except money coming back, which names only the vault.
  type Found = { signature: Signature; slot: bigint; time: number | null; failed: boolean };
  const listOf = async (at: Address) => {
    const all: Found[] = [];
    for (let before: Signature | undefined; ;) {
      const page = await rpc.getSignaturesForAddress(at, { limit: PAGE, commitment: "confirmed", ...(before && { before }) }).send();
      all.push(...page.map((s) => ({ signature: s.signature, slot: s.slot, time: s.blockTime === null ? null : Number(s.blockTime), failed: s.err !== null })));
      const last = all.at(-1);
      if (last?.time != null && last.time < month.start) return { all, reachedStart: true };
      if (page.length < PAGE) return { all, reachedStart: false };
      before = last!.signature;
    }
  };
  const lists = await Promise.all([listOf(org), listOf(vault)]);

  // A list that ends before the month began must go back to the creation. If not, the node has dropped the older part.
  const oldest = lists[0].all.findLast((s) => !s.failed);
  const first = !lists[0].reachedStart && oldest ? await readCalls(rpc, oldest.signature) : null;
  const created = first?.some((c) => parse(c)?.instructionType === Kind.CreateOrg) ? oldest!.signature : null;
  if (lists.some((l) => !l.reachedStart && !(created && l.all.some((s) => s.signature === created)))) {
    gaps.push("This Solana server does not keep the whole history of this month. Loads and changes from its earlier part are missing here.");
  }

  const wanted = [...new Map(lists.flatMap((l) => l.all).filter((s) => !s.failed && (s.time === null || (s.time >= month.start && s.time < month.end))).map((s) => [s.signature, s])).values()]
    .reverse().sort((a, b) => Number(a.slot - b.slot));
  if (wanted.some((s) => s.time === null)) gaps.push("This Solana server does not know when some transactions happened. They are left out.");
  const dated = wanted.filter((s) => s.time !== null);
  if (dated.length > 50) o.progress?.(`Reading ${dated.length} transactions`);

  const result: Summary = { seats: seatAt.map(() => ({ own: 0n, below: 0n, loads: 0 })), loads: [], people: [], changes: [], returned: [], withdrawals: [], gaps };
  const records = new Set<Address>();
  let [missing, unknown] = [0, 0];
  for (let i = 0; i < dated.length; i += AT_ONCE) {
    const batch = dated.slice(i, i + AT_ONCE);
    const calls = await Promise.all(batch.map((s) => readCalls(rpc, s.signature)));
    for (const [n, found] of calls.entries()) {
      if (!found) { missing++; continue; }
      const at = { time: new Date(batch[n]!.time! * 1000), signature: batch[n]!.signature as string };
      for (const call of found) {
        const c = parse(call);
        if (!c) { unknown++; continue; }
        // One transaction can hold changes of several organisations.
        if ("org" in c.accounts && c.accounts.org.address !== org) continue;
        /** Seat numbers named after the fixed accounts. */
        const rest = () => call.accounts.slice(Object.keys(c.accounts).length).map((a) => numberOf.get(a.address)).filter((s) => s !== undefined);
        const seat = "seat" in c.accounts ? numberOf.get(c.accounts.seat.address)! : 0;
        switch (c.instructionType) {
          case Kind.Load: {
            const path = rest();
            const { amount, signerIndex } = c.data;
            records.add(c.accounts.load.address);
            for (const id of path) result.seats[id]!.below += amount;
            result.seats[path[0]!]!.own += amount;
            result.seats[path[0]!]!.loads++;
            result.loads.push({ ...at, seat: path[0]!, amount, human: c.accounts.human.address, ownLoad: signerIndex === 0, to: c.accounts.payAddress.address });
            break;
          }
          case Kind.ReturnLoad: {
            if (c.accounts.vault.address !== vault) break;
            const path = rest();
            // The program gives the limit back only in the month of the load.
            const thisMonth = records.has(c.accounts.load.address);
            if (thisMonth) {
              for (const id of path) result.seats[id]!.below -= c.data.amount;
              result.seats[path[0]!]!.own -= c.data.amount;
            }
            result.returned.push({ ...at, seat: path[0] ?? null, amount: c.data.amount, thisMonth });
            break;
          }
          case Kind.CreateOrg:
            result.changes.push({ ...at, by: c.accounts.owner.address, text: `Company created. Seat 0: ${usdc(c.data.limit)} a month, up to ${usdc(c.data.signMax)} per load` });
            if (c.data.holder !== o.none) result.people.push({ ...at, seat: 0, holder: c.data.holder, by: c.accounts.owner.address });
            break;
          case Kind.CreateSeat:
            result.changes.push({ ...at, by: c.accounts.authority.address, text: `Seat ${seat} added: ${usdc(c.data.limit)} a month, up to ${usdc(c.data.signMax)} per load${c.data.canManage ? ", may manage" : ""}` });
            break;
          case Kind.SetHolder:
            result.people.push({ ...at, seat, holder: c.data.holder, by: c.accounts.authority.address });
            break;
          case Kind.SetTerms: {
            const { limit, signMax, canManage, active } = c.data;
            const parts = [
              isSome(limit) && `monthly limit now ${usdc(limit.value)}`, isSome(signMax) && `now up to ${usdc(signMax.value)} per load`,
              isSome(canManage) && (canManage.value ? "may manage now" : "may no longer manage"), isSome(active) && (active.value ? "opened" : "closed"),
            ].filter(Boolean);
            result.changes.push({ ...at, by: c.accounts.authority.address, text: `Seat ${seat}: ${parts.join(", ") || "nothing changed"}` });
            break;
          }
          case Kind.MoveSeat:
            result.changes.push({ ...at, by: c.accounts.authority.address, text: `Seat ${seat} moved under seat ${rest()[0]}` });
            break;
          case Kind.Withdraw:
            result.withdrawals.push({ ...at, amount: c.data.amount, to: c.accounts.destination.address });
            break;
          case Kind.ProposeOwner:
            result.changes.push({ ...at, by: c.accounts.owner.address, text: c.data.newOwner === o.none ? "Proposed change of owner cancelled" : `${c.data.newOwner} proposed as the new owner` });
            break;
          case Kind.AcceptOwner:
            result.changes.push({ ...at, by: c.accounts.pendingOwner.address, text: `${c.accounts.pendingOwner.address} became the owner` });
        }
      }
    }
  }
  if (missing) gaps.push(`This Solana server no longer has ${missing} of the ${dated.length} transactions of this month. They are left out.`);
  if (unknown) gaps.push(`${unknown} actions are newer than this tool and are left out. Get the newest version.`);

  // The program keeps its own total for the running month, so a hole in the history shows.
  if (month.current && !gaps.length) {
    const seats = await o.readSeats();
    if (seats.some((s) => result.seats[s.seatId] && (s.month === month.number ? s.spent : 0n) !== result.seats[s.seatId]!.below)) {
      gaps.push("The loads found do not add up to what the program has counted this month. Someone may have loaded just now: run this again. If it stays, this Solana server lacks part of the history.");
    }
  }
  return result;
}

function parse(call: Parameters<typeof parseNenosInstruction>[0]) {
  try {
    return parseNenosInstruction(call);
  } catch {
    return null;
  }
}
