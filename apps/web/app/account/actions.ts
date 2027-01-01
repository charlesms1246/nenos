"use server";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { cookies, headers } from "next/headers";
import { ACCOUNT, getAccount, hash } from "../../lib/account.ts";
import { NAME } from "../../lib/account-lock.ts";
import { addAccount, closeLogins, dropAccount, findAccount, openLogin, saveLock } from "../../lib/db.ts";
import { demoOn } from "../../lib/demo.ts";
import { addressFrom, mayTake } from "../../lib/visits.ts";
import { signOut } from "../actions.ts";

type Answer<T = null> = { ok: T; error?: undefined } | { ok?: undefined; error: string };
const LASTS = 30 * 86_400_000;
const SIGN_UPS = 10, TRIES = 60; // for one internet connection in a day
const signUps = new Map<string, number[]>(), tries = new Map<string, number[]>();
const WRONG = { error: "The name or the password is wrong." }, BROKEN = { error: "This request is not valid. Reload the page." };

const goodProof = (proof: unknown): proof is string => typeof proof === "string" && /^[\w+/]{43}=$/.test(proof);
const goodKeys = (keys: unknown): keys is string => typeof keys === "string" && keys.length < 6000 && /^[\w+/]{16}\.[\w+/]+={0,2}$/.test(keys);
const may = async (seen: Map<string, number[]>, most: number) =>
  mayTake(addressFrom((await headers()).get("x-forwarded-for"), Number(process.env.TRUSTED_PROXIES ?? 1)), Date.now(), most, seen);

async function enter(name: string) {
  const token = randomBytes(32).toString("base64url"), ends = Date.now() + LASTS;
  openLogin(hash(token), name, ends);
  (await cookies()).set(ACCOUNT, token, { httpOnly: true, sameSite: "strict", secure: process.env.NODE_ENV === "production", path: "/", expires: new Date(ends) });
}
/** What is kept can be read by whoever copies the database, so it is a hash. The proof itself is as long as a key. */
const proves = (kept: string, proof: unknown) => goodProof(proof) && timingSafeEqual(Buffer.from(kept), Buffer.from(hash(proof)));

export async function signUp(name: string, proof: string, keys: string): Promise<Answer> {
  if (!demoOn() || typeof name !== "string" || !NAME.test(name) || !goodProof(proof) || !goodKeys(keys)) return BROKEN;
  if (findAccount(name)) return { error: "This name is taken. Choose another one." };
  if (!(await may(signUps, SIGN_UPS))) return { error: `${SIGN_UPS} accounts were made from your internet connection today. Come back tomorrow.` };
  if (!addAccount({ name, proof: hash(proof), keys })) return { error: "This name is taken. Choose another one." };
  await enter(name);
  return { ok: null };
}

export async function logIn(name: string, proof: string): Promise<Answer<string>> {
  if (!demoOn() || typeof name !== "string") return BROKEN;
  if (!(await may(tries, TRIES))) return { error: "Too many tries from your internet connection today. Come back tomorrow." };
  const account = findAccount(name);
  if (!account || !proves(account.proof, proof)) return WRONG;
  await enter(account.name);
  return { ok: account.keys };
}

/** The account of this browser, if the password is right too. Someone at an open screen cannot take it over. */
async function sure(proof: unknown) {
  const me = await getAccount();
  if (!me) return { error: "Please log in again." };
  if (!(await may(tries, TRIES))) return { error: "Too many tries from your internet connection today. Come back tomorrow." };
  return proves(findAccount(me.name)!.proof, proof) ? me : { error: "The password is wrong." };
}

/** A new password, a new test company, or both. */
export async function changeLock(proof: string, next: string, keys: string): Promise<Answer> {
  if (!goodProof(next) || !goodKeys(keys)) return BROKEN;
  const me = await sure(proof);
  if ("error" in me) return me;
  saveLock(me.name, hash(next), keys);
  if (next !== proof) { // whoever else was logged in with the old password is out
    closeLogins(me.name);
    await enter(me.name);
  }
  return { ok: null };
}

export async function deleteAccount(proof: string): Promise<Answer> {
  const me = await sure(proof);
  if ("error" in me) return me;
  dropAccount(me.name);
  await logOut();
  return { ok: null };
}

export async function logOut() {
  const jar = await cookies(), token = jar.get(ACCOUNT)?.value;
  if (token) closeLogins(null, hash(token));
  jar.delete(ACCOUNT);
  await signOut();
}
