import "server-only";
import { notFound, redirect } from "next/navigation";
import { approverOf, belongs, getCompany, rpc, short, type Company } from "./company.ts";
import { getWaiting, type LoadRow } from "./db.ts";
import { noteEnded } from "./ended.ts";
import { toUnits } from "./money.ts";
import { getSession } from "./service.ts";

/** The nearest person who may approve this load. When a manager leaves, theirs move up by themselves. */
export const waitsFor = (company: Company, r: LoadRow) => {
  const seat = company.seats[r.seat];
  return seat?.holder && seat.holderSeq === r.seq && seat.open ? approverOf(company, r.seat, toUnits(r.total) ?? 0n)?.holder ?? null : null;
};
export const waitingFor = (company: Company, wallet: string) => getWaiting(company.org).filter((r) => waitsFor(company, r) === wallet);

/** Goes on when it fails: a page must not depend on it. */
export const noteEndedNow = (company: Company) => noteEnded(company, blockTime).catch((error: Error) => console.error("an ended time could not be written down:", error.message));
const blockTime = async () => Number(await rpc.getBlockTime(await rpc.getSlot({ commitment: "finalized" }).send()).send() ?? NaN) * 1000;

/** The signed-in person inside one company. Strangers get the same answer as for a company that does not exist. */
export async function getViewer(org: string) {
  const [session, company] = await Promise.all([getSession(), getCompany(org)]);
  if (!session) redirect("/");
  if (!company || !belongs(company, session.wallet)) notFound();
  await noteEndedNow(company);
  const mine = company.seats.filter((s) => s.holder === session.wallet);
  const isOwner = company.owner === session.wallet;
  const person = mine[0]?.person ?? (isOwner ? "Owner" : short(session.wallet));
  const approvals = mine.some((s) => s.canManage) ? waitingFor(company, session.wallet).length : null;
  return { company, wallet: session.wallet, mine, isOwner, shell: { org, name: company.name, person, card: mine.length > 0, approvals } };
}
