"use server";
import { headers } from "next/headers";
import { demoOn, takeCompany, type DemoCompany } from "../../lib/demo.ts";
import { addressFrom, giveBack, mayTake } from "../../lib/visits.ts";

export async function takeDemo(): Promise<{ ok: DemoCompany; error?: undefined } | { ok?: undefined; error: string }> {
  if (!demoOn()) return { error: "There is no trial on this site." };
  const address = addressFrom((await headers()).get("x-forwarded-for"), Number(process.env.TRUSTED_PROXIES ?? 1));
  if (!mayTake(address)) return { error: "You took three test companies today. Come back tomorrow for another one." };
  try {
    const taken = await takeCompany();
    if (typeof taken !== "string") return { ok: taken };
    giveBack(address);
    return { error: taken };
  } catch (error) {
    giveBack(address);
    console.error("a test company could not be taken:", (error as Error).message);
    return { error: "The test company could not be fetched. Try again in a minute." };
  }
}
