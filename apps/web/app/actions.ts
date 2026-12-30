"use server";
import { cookies } from "next/headers";
import { belongs, getCompany, isAbove, settled } from "../lib/company.ts";
import { savePerson, saveRequest, saveTitle } from "../lib/db.ts";
import { callService, COOKIE, getSession, ServiceError, type Load, type LoadAnswer } from "../lib/service.ts";

type Result<T> = { ok: T; error?: undefined } | { ok?: undefined; error: string };
async function result<T>(work: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: await work() };
  } catch (error) {
    if (error instanceof ServiceError || error instanceof Refused) return { error: error.message };
    console.error(error);
    return { error: "Something went wrong on our side. Reload the page before trying again." };
  }
}
class Refused extends Error {}

export const startSignIn = async (wallet: string) => result(() => callService<{ message: string }>("POST", "/signin/challenge", { wallet }));

export const finishSignIn = async (message: string, signature: string) => result(async () => {
  const { token, expiresAt } = await callService<{ token: string; expiresAt: number }>("POST", "/signin", { message, signature });
  (await cookies()).set(COOKIE, token, { httpOnly: true, sameSite: "strict", secure: process.env.NODE_ENV === "production", path: "/", expires: new Date(expiresAt) });
  return null;
});

export async function signOut() {
  await callService("DELETE", "/session").catch(() => {});
  (await cookies()).delete(COOKIE);
}

async function member(org: string) {
  const [session, company] = await Promise.all([getSession(), getCompany(org)]);
  if (!session) throw new Refused("Your sign-in has ended. Reload the page to sign in again.");
  if (!company || !belongs(company, session.wallet)) throw new Refused("You do not have a seat in this company.");
  return { company, wallet: session.wallet };
}

export interface LoadInput { id: string; org: string; seat: number; onCard: string; newCard?: { type: "standard" | "online"; phone?: string } }

export const startLoad = async (input: LoadInput) => result(async () => {
  const { company } = await member(input.org);
  const seat = company.seats[input.seat];
  if (!seat) throw new Refused("There is no such seat.");
  const answer = await callService<LoadAnswer>("POST", "/loads", input);
  saveRequest({
    id: input.id, org: input.org, seat: seat.id, seq: seat.holderSeq, approver: answer.status === "approval" ? answer.seat : null,
    on_card: input.onCard, card_type: input.newCard?.type ?? null, // Only an approver has to send it again.
    phone: (answer.status === "approval" && input.newCard?.phone) || null, created_at: Date.now(),
  });
  if (answer.status === "sign") return answer;
  const approver = company.seats[answer.seat];
  return { ...answer, approver: `${approver.person} (${approver.title})` };
});

export const submitLoad = async (id: string, tx: string) => result(() => callService<Load>("POST", `/loads/${id}/submit`, { tx }));

export type Change =
  | { kind: "createSeat"; parent: number; limit: string; signMax: string; canManage: boolean }
  | { kind: "setHolder"; seat: number; holder: string | null }
  | { kind: "setTerms"; seat: number; limit?: string; signMax?: string; canManage?: boolean; active?: boolean };

export const startChange = async (org: string, change: Change) => result(() => callService<{ id: string; tx: string }>("POST", "/changes", { ...change, org }));

/** `label` is the new seat's title or the new person's name. It is kept here, not on the chain. */
export const submitChange = async (org: string, change: Change, id: string, tx: string, label?: string) => result(async () => {
  const { signature } = await callService<{ signature: string }>("POST", `/changes/${id}/submit`, { tx });
  try {
    await settled(signature);
  } catch (error) {
    throw new Refused((error as Error).message);
  }
  const name = label?.trim().slice(0, 60);
  if (!name) return null;
  const { company, wallet } = await member(org);
  if (change.kind === "createSeat") {
    const made = company.seats.findLast((s) => s.parent === change.parent && s.holderSeq === 0 && s.title === `Seat ${s.id}`);
    if (made && isAbove(company, wallet, made.id)) saveTitle(org, made.id, name);
  }
  if (change.kind === "setHolder" && change.holder === company.seats[change.seat].holder && isAbove(company, wallet, change.seat)) {
    savePerson(org, change.seat, company.seats[change.seat].holderSeq, name);
  }
  return null;
});

export const setFrozen = async (org: string, seat: number, frozen: boolean) =>
  result(() => callService<{ frozen: boolean }>("POST", `/orgs/${org}/seats/${seat}/${frozen ? "freeze" : "unfreeze"}`, {}));
