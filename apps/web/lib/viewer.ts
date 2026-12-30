import "server-only";
import { notFound, redirect } from "next/navigation";
import { approverOf, belongs, getCompany, short, type Company } from "./company.ts";
import { getWaiting } from "./db.ts";
import { toUnits } from "./money.ts";
import { getSession } from "./service.ts";

/** Loads this person is the nearest one to approve. When a manager leaves, theirs move up by themselves. */
export const waitingFor = (company: Company, wallet: string) => getWaiting(company.org).filter((r) => {
  const seat = company.seats[r.seat];
  return seat?.holder && seat.holderSeq === r.seq && seat.open && approverOf(company, r.seat, toUnits(r.total) ?? 0n)?.holder === wallet;
});

/** The signed-in person inside one company. Strangers get the same answer as for a company that does not exist. */
export async function getViewer(org: string) {
  const [session, company] = await Promise.all([getSession(), getCompany(org)]);
  if (!session) redirect("/");
  if (!company || !belongs(company, session.wallet)) notFound();
  const mine = company.seats.filter((s) => s.holder === session.wallet);
  const isOwner = company.owner === session.wallet;
  const person = mine[0]?.person ?? (isOwner ? "Owner" : short(session.wallet));
  const approvals = mine.some((s) => s.canManage) ? waitingFor(company, session.wallet).length : null;
  return { company, wallet: session.wallet, mine, isOwner, shell: { org, name: company.name, person, card: mine.length > 0, approvals } };
}
