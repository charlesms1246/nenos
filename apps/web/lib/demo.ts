import "server-only";
import { toUnits } from "./money.ts";
import type { World } from "@nenos/demo/world";
import { belongs, getCompany } from "./company.ts";
import { getDemo, getMadeUp, getNames, getOpenRemovals, getRequests, saveCompany, saveDemo, savePerson, saveTitle } from "./db.ts";

// The public trial. It exists only when DEMO_URL is set.
export const demoOn = () => !!process.env.DEMO_URL;

export interface DemoPerson { name: string; seat: number | null; address: string; key: string }
export interface DemoCompany { org: string; people: DemoPerson[] }

/** Takes a ready company. The keys go to this one visitor and are not kept here. A sentence means that there is none. */
export async function takeCompany(): Promise<DemoCompany | string> {
  let response: Response;
  try {
    response = await fetch(`${process.env.DEMO_URL}/worlds/take`, {
      method: "POST", headers: { authorization: `Bearer ${process.env.DEMO_TOKEN}` }, cache: "no-store", signal: AbortSignal.timeout(20_000),
    });
  } catch {
    return "The test company could not be fetched. Try again in a minute.";
  }
  if (response.status === 429) return "Many people tried this today, and the test companies for today are used up. Come back tomorrow.";
  if (response.status === 503) return "The next test company is being made. Try again in a few minutes.";
  if (!response.ok) throw new Error(`the demo maker answered ${response.status}`);
  const world = await response.json() as World;
  const at = (seat: number) => world.people.find((p) => p.seat === seat)!.address as string;
  saveCompany(world.org, world.name, world.code);
  world.titles.forEach((title, seat) => saveTitle(world.org, seat, title));
  for (const p of world.people) if (p.seat !== null) savePerson(world.org, p.seat, 1, p.name, p.address);
  const company = await getCompany(world.org);
  saveDemo({ org: world.org, manager: at(MANAGER), next: world.people.find((p) => p.seat === null)!.address, loaded: String(company!.seats[MEMBER].spent) }, world.people);
  // The owner's key stays behind: nothing on this site needs it.
  return { org: world.org, people: world.people.map(({ name, seat, address, key }) => ({ name, seat, address, key })) };
}

const MANAGER = 1, MEMBER = 2;
/** How far a visitor has come, read from the chain. The bar has a line for each number. */
export async function demoStep(org: string): Promise<number | null> {
  const demo = getDemo(org);
  const company = demo && await getCompany(org);
  if (!company) return null;
  const seat = company.seats[MANAGER];
  // Someone who removes the manager early is not sent back.
  if (seat.holder !== demo.manager) {
    if (getOpenRemovals(org).some((r) => r.seat === MANAGER)) return 4;
    return seat.holder === demo.next ? 6 : 5;
  }
  const member = company.seats[MEMBER];
  if (member.spent <= BigInt(demo.loaded)) return 0;
  // Loads that the member could not sign for alone.
  const asked = getRequests(org, MEMBER, member.holderSeq).filter((r) => (toUnits(r.total) ?? 0n) > member.signMax);
  if (asked.some((r) => !r.needs_approval || r.declined_by)) return 3;
  return asked.length ? 2 : 1;
}

/** Why a made-up person sees nothing of their company. Null for everyone who has a seat, and for real people. */
export async function whySeatless(wallet: string): Promise<string | null> {
  const person = demoOn() ? getMadeUp(wallet) : undefined;
  if (!person?.org || !person.name) return null;
  const company = await getCompany(person.org);
  if (!company || belongs(company, wallet)) return null;
  const name = person.name.split(" ")[0];
  return getNames(person.org).wallets.has(wallet) ? `${name} was removed and sees nothing of this company any more.` : `${name} has no seat yet. Act as Priya and put ${name} in one.`;
}
