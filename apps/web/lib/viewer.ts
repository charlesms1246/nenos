import "server-only";
import { notFound, redirect } from "next/navigation";
import { belongs, getCompany, short } from "./company.ts";
import { getSession } from "./service.ts";

/** The signed-in person inside one company. Strangers get the same answer as for a company that does not exist. */
export async function getViewer(org: string) {
  const [session, company] = await Promise.all([getSession(), getCompany(org)]);
  if (!session) redirect("/");
  if (!company || !belongs(company, session.wallet)) notFound();
  const mine = company.seats.filter((s) => s.holder === session.wallet);
  const isOwner = company.owner === session.wallet;
  const person = mine[0]?.person ?? (isOwner ? "Owner" : short(session.wallet));
  return { company, wallet: session.wallet, mine, isOwner, shell: { org, name: company.name, person, card: mine.length > 0 } };
}
