import "server-only";
import { approverOf, type Company, type Seat } from "./company.ts";
import { getRequests, WAIT, type LoadRow } from "./db.ts";
import { toUnits } from "./money.ts";
import { getLoad, STATES, type Load } from "./service.ts";

export function stateOf(company: Company, r: LoadRow & { load: Load | null }) {
  if (!r.needs_approval) return STATES[r.load!.state];
  if (r.declined_by) return `declined by ${r.declined_by}`;
  if (r.created_at < Date.now() - WAIT) return "not answered in two days";
  return `waiting for ${approverOf(company, r.seat, toUnits(r.total) ?? 0n)?.person ?? "a manager above"}`;
}

/** What the person in this seat asked for. `shown` leaves out prices that were never signed. */
export async function loadsOf(company: Company, seat: Seat) {
  const rows = await Promise.all(getRequests(company.org, seat.id, seat.holderSeq).map(async (r) => ({ ...r, load: await getLoad(r.id).catch(() => null) })));
  const shown = rows.filter((r) => r.needs_approval || (r.load && r.load.state !== "dropped" && (r.load.state !== "quoted" || r.load.signature))); // a quote without one was never signed
  return { rows, shown };
}
