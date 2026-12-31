// What happened in one month, worked out from Solana alone.
import { isSome, type Address, type Rpc, type Signature, type SolanaRpcApi } from "@solana/kit";
import { setTimeout as sleep } from "node:timers/promises";
import { monthOf, readTransaction, type PastTransaction, type Seat } from "@nenos/client";
import { NenosInstruction as Kind, parseNenosInstruction } from "@nenos/client/owner";
import { bySlot, routes, type Move } from "./balance.ts";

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
  return { start: start / 1000, end: end / 1000, current: end > now.getTime(), number: monthOf(start) };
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
      // Goes on until the whole slot of the last transaction before the month is there: its balance is where the month begins.
      const eve = all.find((s) => !s.failed && s.time !== null && s.time < month.start);
      if (eve && last!.slot < eve.slot) return { all, reachedStart: true };
      if (page.length < PAGE) return { all, reachedStart: !!eve };
      before = last!.signature;
    }
  };
  const lists = await Promise.all([listOf(org), listOf(vault)]);
  const kept = new Map<Signature, Promise<PastTransaction | null>>();
  const readOne = (s: Found) => {
    if (!kept.has(s.signature)) kept.set(s.signature, readTransaction(rpc, s.signature));
    return kept.get(s.signature)!;
  };

  // A list that ends before the month began must go back to the creation. If not, the node has dropped the older part.
  // Someone may have named the address before the company existed, so the creation can be a little later than the oldest.
  let created: Signature | null = null;
  for (const s of lists.some((l) => !l.reachedStart) ? lists[0].all.filter((s) => !s.failed).slice(-5).reverse() : []) {
    const creates = (await readOne(s))?.calls.some((call) => {
      const c = parse(call);
      return c?.instructionType === Kind.CreateOrg && c.accounts.org.address === org;
    });
    if (creates) { created = s.signature; break; }
  }
  if (lists.some((l) => !l.reachedStart && !(created && l.all.some((s) => s.signature === created)))) {
    gaps.push("This Solana server does not keep the whole history of this month. Loads and changes from its earlier part are missing here.");
  }

  const wanted = [...new Map(lists.flatMap((l) => l.all).filter((s) => !s.failed && (s.time === null || (s.time >= month.start && s.time < month.end))).map((s) => [s.signature, s])).values()]
    .reverse().sort((a, b) => Number(a.slot - b.slot));
  if (wanted.some((s) => s.time === null)) gaps.push("This Solana server does not know when some transactions happened. They are left out.");
  const dated = wanted.filter((s) => s.time !== null);
  if (dated.length > 50) o.progress?.(`Reading ${dated.length} transactions`);

  const result: Summary = { seats: seatAt.map(() => ({ own: 0n, below: 0n, loads: 0 })), loads: [], people: [], changes: [], returned: [], withdrawals: [], gaps };
  let [missing, unknown, hidden, unexplained] = [0, 0, 0, 0];
  const moves: { slot: bigint; time: number; move: Move | undefined }[] = [];
  for (let i = 0; i < dated.length; i += AT_ONCE) await Promise.all(dated.slice(i, i + AT_ONCE).map(readOne));
  // Found first: inside one slot, a return can be listed before its load.
  const records = new Set<Address>();
  for (const s of dated) for (const call of (await readOne(s))?.calls ?? []) {
    const c = parse(call);
    if (c?.instructionType === Kind.Load && c.accounts.org.address === org) records.add(c.accounts.load.address);
  }
  for (const s of dated) {
    const found = await readOne(s);
    const move = found ? found.held(vault) : undefined;
    if (move !== null) moves.push({ slot: s.slot, time: s.time!, move });
    if (!found) { missing++; continue; }
    if (!found.whole) hidden++;
    /** What the calls below take from the vault, less what they bring. */
    let taken = 0n;
    const at = { time: new Date(s.time! * 1000), signature: s.signature as string };
    for (const call of found.calls) {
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
          taken += amount;
          for (const id of path) result.seats[id]!.below += amount;
          result.seats[path[0]!]!.own += amount;
          result.seats[path[0]!]!.loads++;
          result.loads.push({ ...at, seat: path[0]!, amount, human: c.accounts.human.address, ownLoad: signerIndex === 0, to: c.accounts.payAddress.address });
          break;
        }
        case Kind.ReturnLoad: {
          if (c.accounts.vault.address !== vault) break;
          const path = rest();
          taken -= c.data.amount;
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
          taken += c.data.amount;
          result.withdrawals.push({ ...at, amount: c.data.amount, to: c.accounts.destination.address });
          break;
        case Kind.ProposeOwner:
          result.changes.push({ ...at, by: c.accounts.owner.address, text: c.data.newOwner === o.none ? "Proposed change of owner cancelled" : `${c.data.newOwner} proposed as the new owner` });
          break;
        case Kind.AcceptOwner:
          result.changes.push({ ...at, by: c.accounts.pendingOwner.address, text: `${c.accounts.pendingOwner.address} became the owner` });
      }
    }
    // More may have come in, by a plain transfer. More cannot have gone out without a call that we did not see.
    if (found.whole && move && move.before - move.after > taken) unexplained++;
  }
  if (missing) gaps.push(`This Solana server no longer has ${missing} of the ${dated.length} transactions of this month. They are left out.`);
  if (unknown) gaps.push(`${unknown} actions are newer than this tool and are left out. Get the newest version.`);

  if (hidden) gaps.push(`This Solana server did not record what ${hidden} transactions did inside other programs, such as a multisig. Withdrawals and changes made there may be missing.`);
  if (unexplained) gaps.push(`${unexplained} transactions took money from the company account in a way that this Solana server did not record.`);

  // Before the balance is read, so that a load made meanwhile shows there as a newer transaction.
  const seats = month.current ? await o.readSeats() : [];
  const { holes, newer } = await followVault();
  if (holes.length) {
    const second = (time: number) => `${new Date(time * 1000).toISOString().slice(0, 19).replace("T", " ")} UTC`;
    const [from, to] = holes[0]!;
    gaps.push(`Money went in or out of the company account ${from === null ? "before" : `between ${second(from)} and`} ${to === null ? "now" : second(to)}${holes.length > 1 ? `, and at ${holes.length - 1} other times,` : ""} that this Solana server does not list.`);
  }

  // The program keeps its own total for the running month, so a hole in the history shows.
  if (month.current && !newer) {
    if (seats.some((s) => result.seats[s.seatId] && (s.month === month.number ? s.spent : 0n) !== result.seats[s.seatId]!.below)) {
      gaps.push("The loads found do not add up to what the program has counted this month. Someone may have loaded just now: run this again. If it stays, this Solana server lacks part of the history.");
    }
  }
  return result;

  /** The balance after each transaction must be the balance before the next one. Answers with the times around each hole. */
  async function followVault() {
    const holes: [from: number | null, to: number | null][] = [];
    const list = lists[1].all.filter((s) => !s.failed && s.time !== null);
    /** Where a slot of the list leads from and to. Null when that cannot be read. */
    const slotOf = async (group: Found[]) => {
      const found = await Promise.all(group.map(async (s) => (await readOne(s))?.held(vault)));
      return found.every((m) => !!m) ? routes(found) : null;
    };
    const eve = bySlot(list.filter((s) => s.time! < month.start)).at(-1);
    // Null: not known, so the next one cannot be compared.
    let held: bigint[] | null = [0n];
    let last: number | null = null;
    if (eve) {
      held = (await slotOf(eve))?.map(([, to]) => to) ?? null;
      last = eve[0]!.time;
      if (!held) gaps.push("The company account's balance at the start of the month could not be read, so a missing transaction there would not show.");
    }
    for (const group of bySlot(moves)) {
      const found = group.map((g) => g.move);
      if (found.every((m) => !!m)) {
        const all = routes(found);
        const fits = all.filter(([from]) => held === null || held.includes(from));
        if (!fits.length) holes.push([last, group[0]!.time]);
        held = fits.length ? fits.map(([, to]) => to) : all.length ? all.map(([, to]) => to) : null;
      } else held = null;
      last = group[0]!.time;
    }
    if (moves.some((m) => m.move === undefined) && !missing) gaps.push("This Solana server did not record the company account's balance for every transaction, so a missing one may not show.");
    if (held === null) return { holes, newer: false };

    const next = bySlot(list.filter((s) => s.time! >= month.end))[0];
    if (next) {
      const after = await slotOf(next);
      if (!after) gaps.push("The company account's balance at the end of the month could not be read, so a missing transaction there would not show.");
      else if (!after.some(([from]) => held.includes(from))) holes.push([last, next[0]!.time]);
      return { holes, newer: false };
    }
    // Nothing later was listed, so it must be the balance now, or a transaction has landed since. A server can also lag behind itself.
    const known = new Set(lists[1].all.map((s) => s.signature));
    for (let tries = 0; tries < 3; tries++) {
      if (tries) await sleep(1500);
      const now = BigInt((await rpc.getTokenAccountBalance(vault, { commitment: "confirmed" }).send()).value.amount);
      const landed = (await rpc.getSignaturesForAddress(vault, { limit: PAGE, commitment: "confirmed", ...(lists[1].all[0] && { until: lists[1].all[0].signature }) }).send())
        .filter((s) => s.err === null && !known.has(s.signature)).map((s) => ({ signature: s.signature, slot: s.slot, time: Number(s.blockTime), failed: false }));
      const since = bySlot(landed)[0];
      if (since ? (await slotOf(since))?.some(([from]) => held.includes(from)) : held.includes(now)) return { holes, newer: !!since };
    }
    holes.push([last, null]);
    return { holes, newer: false };
  }
}

function parse(call: Parameters<typeof parseNenosInstruction>[0]) {
  try {
    return parseNenosInstruction(call);
  } catch {
    return null;
  }
}
