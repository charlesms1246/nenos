import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { CHECK_LASTS, findAnswer } from "./db.ts";

// An ID check is two sealed links. The checker keeps `view`, the person gets `id`. Nothing is stored until someone
// signs, so opening many checks costs us nothing. The key lives in memory: a restart ends the checks that are open.
const kept = globalThis as { nenosCheckKey?: Buffer };
const KEY = (kept.nenosCheckKey ??= randomBytes(32));

const seal = (kind: "view" | "id", name: Buffer, ends: number) => {
  const time = Buffer.alloc(6);
  time.writeUIntBE(ends, 0, 6);
  const body = Buffer.concat([name, time]);
  return Buffer.concat([body, createHmac("sha256", KEY).update(kind).update(body).digest().subarray(0, 16)]).toString("base64url");
};
function open(kind: "view" | "id", token: string) {
  const bytes = Buffer.from(token, "base64url");
  if (bytes.length !== 38) return null;
  const name = bytes.subarray(0, 16), ends = bytes.readUIntBE(16, 6);
  const same = timingSafeEqual(bytes, Buffer.from(seal(kind, name, ends), "base64url"));
  return same && ends >= Date.now() ? { name, ends } : null;
}

export const startCheck = () => seal("view", randomBytes(16), Date.now() + CHECK_LASTS);
/** For the checker. The person's link is made from a hash, so it does not lead back to the result. */
export function checkToView(view: string) {
  const check = open("view", view);
  if (!check) return null;
  const name = createHash("sha256").update(check.name).digest().subarray(0, 16);
  return { id: seal("id", name, check.ends), ends: check.ends, answer: findAnswer(name.toString("hex")) };
}
/** For the person. Null when the link is wrong or has ended. */
export function checkToSign(id: string) {
  const check = open("id", id);
  if (!check) return null;
  const key = check.name.toString("hex");
  return { key, ends: check.ends, used: findAnswer(key) !== undefined };
}

/** Seats to offer. Anyone can seat any wallet, so each company gets a few and cannot push the others off the list. */
export function toList<T extends { org: string }>(seats: T[], wanted?: string): T[] {
  const count = new Map<string, number>();
  return seats.filter(({ org }) => (wanted ? org === wanted : count.set(org, (count.get(org) ?? 0) + 1).get(org)! <= 5)).slice(0, 100);
}
