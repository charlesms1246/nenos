import "server-only";
import { toUnits } from "./money.ts";
import type { World } from "@nenos/demo/world";
import { getCompany } from "./company.ts";
import { countDemos, getDemo, getOpenRemovals, getRequests, saveCompany, saveDemo, savePerson, saveTitle } from "./db.ts";

// The public trial. It exists only when DEMO_URL is set.
const PER_DAY = 60; // each made-up company costs about 0.02 test SOL
export const demoOn = () => !!process.env.DEMO_URL;

export interface DemoPerson { name: string; seat: number | null; address: string; key: string }
export interface DemoCompany { org: string; people: DemoPerson[] }

/** Takes a ready company. The keys go to this one visitor and are not kept here. A sentence means that there is none. */
export async function takeCompany(): Promise<DemoCompany | string> {
  if (countDemos() >= PER_DAY) return "Many people tried this today, and the test companies for today are used up. Come back tomorrow.";
  let response: Response;
  try {
    response = await fetch(`${process.env.DEMO_URL}/worlds/take`, {
      method: "POST", headers: { authorization: `Bearer ${process.env.DEMO_TOKEN}` }, cache: "no-store", signal: AbortSignal.timeout(20_000),
    });
  } catch {
    return "The test company could not be fetched. Try again in a minute.";
  }
  if (response.status === 503) return "The next test company is being made. Try again in a minute.";
  if (!response.ok) throw new Error(`the demo maker answered ${response.status}`);
  const world = await response.json() as World;
  const at = (seat: number) => world.people.find((p) => p.seat === seat)!.address as string;
  saveCompany(world.org, world.name, world.code);
  world.titles.forEach((title, seat) => saveTitle(world.org, seat, title));
  for (const p of world.people) if (p.seat !== null) savePerson(world.org, p.seat, 1, p.name, p.address);
  const company = await getCompany(world.org);
  saveDemo({ org: world.org, manager: at(MANAGER), next: world.people.find((p) => p.seat === null)!.address, loaded: String(company!.seats[MEMBER].spent) });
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
  if (seat.holder === demo.manager) return 0;
  if (getOpenRemovals(org).some((r) => r.seat === MANAGER)) return 1;
  if (company.seats[MEMBER].spent <= BigInt(demo.loaded)) return 2;
  if (seat.holder !== demo.next) return 3;
  // Loads that the member could not sign for alone.
  const member = company.seats[MEMBER];
  const asked = getRequests(org, MEMBER, member.holderSeq).filter((r) => (toUnits(r.total) ?? 0n) > member.signMax);
  if (asked.some((r) => !r.needs_approval || r.declined_by)) return 6;
  return asked.length ? 5 : 4;
}
