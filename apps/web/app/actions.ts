"use server";
import { cookies } from "next/headers";
import { isAddress } from "@solana/kit";
import { approverOf, belongs, getCompany, isAbove, settled, short, type Company } from "../lib/company.ts";
import { finishRemoval, getRemoval, getRequest, requestDeclined, requestSigned, savePerson, saveRemoval, saveRequest, saveStranded, saveTitle } from "../lib/db.ts";
import { whoPlaced } from "../lib/history.ts";
import { toUnits } from "../lib/money.ts";
import { cardsOf, removedInside, stillSits } from "../lib/removal.ts";
import { callService, COOKIE, getSession, ServiceError, type LeaverCard, type Load, type LoadAnswer } from "../lib/service.ts";
import { waitingFor } from "../lib/viewer.ts";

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

// Everything a browser sends is checked before it becomes part of a card service address.
function uuid(id: unknown): string {
  if (typeof id !== "string" || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) throw new Refused("This request is not valid. Reload the page.");
  return id;
}
function seatUrl(org: unknown, seat: unknown): string {
  if (typeof org !== "string" || !isAddress(org) || !Number.isSafeInteger(seat) || (seat as number) < 0) throw new Refused("There is no such seat.");
  return `/orgs/${org}/seats/${seat}`;
}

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

// ---- loads
export interface LoadInput { id: string; org: string; seat: number; onCard: string; newCard?: { type: "standard" | "online"; phone?: string } }

async function askForLoad(company: Company, input: LoadInput) {
  const seat = company.seats[input.seat];
  if (!seat) throw new Refused("There is no such seat.");
  const answer = await callService<LoadAnswer>("POST", "/loads", { ...input, id: uuid(input.id) });
  const saved = saveRequest({
    id: input.id, org: company.org, seat: seat.id, seq: seat.holderSeq, needs_approval: Number(answer.status === "approval"), on_card: input.onCard, total: answer.total,
    card_type: input.newCard?.type ?? null,
    // Only an approver has to send it again.
    phone: (answer.status === "approval" && input.newCard?.phone) || null, created_at: Date.now(),
  });
  if (!saved) throw new Refused("This request was already used for something else. Reload the page.");
  if (answer.status === "sign") return answer;
  const approver = approverOf(company, seat.id, toUnits(answer.total) ?? 0n);
  return { ...answer, approver: approver ? `${approver.person} (${approver.title})` : "a manager above" };
}
export const startLoad = async (input: LoadInput) => result(async () => askForLoad((await member(input.org)).company, input));

export const submitLoad = async (id: string, tx: string) => result(async () => {
  const load = await callService<Load>("POST", `/loads/${uuid(id)}/submit`, { tx });
  requestSigned(id);
  return load;
});

/** The request as it was asked, so the approver cannot be shown one thing and sign another. */
async function toApprove(id: string) {
  const row = getRequest(uuid(id));
  if (!row) throw new Refused("There is no such request.");
  const { company, wallet } = await member(row.org);
  if (!waitingFor(company, wallet).some((r) => r.id === id)) throw new Refused("This request is no longer waiting for you.");
  return { row, company, wallet };
}
export const startApproval = async (id: string) => result(async () => {
  const { row, company } = await toApprove(id);
  const answer = await callService<LoadAnswer>("POST", "/loads", {
    id, org: row.org, seat: row.seat, onCard: row.on_card, ...(row.card_type && { newCard: { type: row.card_type, ...(row.phone && { phone: row.phone }) } }),
  });
  if (answer.status === "sign") return answer;
  throw new Refused(`This now needs ${approverOf(company, row.seat, toUnits(answer.total) ?? 0n)?.person ?? "someone above you"}. Reload the page.`);
});
export const decline = async (id: string) => result(async () => {
  const { company, wallet } = await toApprove(id);
  requestDeclined(id, company.seats.find((s) => s.holder === wallet)?.person ?? short(wallet));
  return null;
});

// ---- the tree
export type Change =
  | { kind: "createSeat"; parent: number; limit: string; signMax: string; canManage: boolean }
  | { kind: "setHolder"; seat: number; holder: string | null }
  | { kind: "setTerms"; seat: number; limit?: string; signMax?: string; canManage?: boolean; active?: boolean };

export const startChange = async (org: string, change: Change) => result(() => callService<{ id: string; tx: string }>("POST", "/changes", { ...change, org }));

/** `label` is the new seat's title or the new person's name. It is kept here, not on the chain. */
export const submitChange = async (org: string, change: Change, id: string, tx: string, label?: string) => result(async () => {
  const { signature } = await callService<{ signature: string }>("POST", `/changes/${uuid(id)}/submit`, { tx });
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
  if (change.kind === "setHolder" && change.holder) {
    const seat = company.seats[change.seat];
    if (seat.holder === change.holder && isAbove(company, wallet, seat.id)) savePerson(org, seat.id, seat.holderSeq, name, change.holder);
    // Found at once now. Later it may lie behind many loads.
    await whoPlaced(company, seat).catch(() => null);
  }
  return null;
});

export const setFrozen = async (org: string, seat: number, frozen: boolean) =>
  result(() => callService<{ frozen: boolean }>("POST", `${seatUrl(org, seat)}/${frozen ? "freeze" : "unfreeze"}`, {}));

// ---- removing a person
export const confirmRemoval = async (org: string, seat: number) => result(() => callService<{ message: string }>("POST", `${seatUrl(org, seat)}/confirm`, { action: "removal" }));

/** Stops the person's loads and freezes their cards. Emptying the seat on the chain comes after. */
export const startRemoval = async (org: string, seatId: number, message: string, signature: string) => result(async () => {
  const url = seatUrl(org, seatId);
  const { company } = await member(org);
  const seat = company.seats[seatId];
  if (!seat?.holder) throw new Refused("Nobody is in this seat.");
  const { cards } = await callService<{ cards: LeaverCard[] }>("POST", `${url}/removal`, { message, signature });
  saveRemoval({
    org, seat: seat.id, seq: seat.holderSeq, wallet: seat.holder, name: seat.person ?? short(seat.holder),
    // Once the seat is empty the card service no longer links it to cards this person has in other seats.
    cards: JSON.stringify(cards.map((c) => ({ id: c.id, seat: c.seat, outOfReach: c.outOfReach === true }))),
  });
  return null;
});

/** Ends the review. Also ends the removals made during it, and writes down what is left on their cards. */
export const endRemoval = async (org: string, seatId: number, seq: number) => result(async () => {
  seatUrl(org, seatId);
  const { company, wallet } = await member(org);
  const removal = getRemoval(org, seatId, seq);
  if (!removal || !isAbove(company, wallet, seatId)) throw new Refused("Only someone above this seat can do this.");
  const all = [removal, ...removedInside(company, removal)].filter((r) => !stillSits(company, r));
  if (!all.includes(removal)) throw new Refused("The person is still in the seat.");
  const cards = await cardsOf(all);
  if (cards.some((c) => c.state === "usable")) throw new Refused("A card is still usable. We keep trying to freeze it, so finish this when it is frozen.");
  if (cards.some((c) => c.state === "unknown" || (c.state === "frozen" && c.balance === null))) throw new Refused("The card supplier did not answer for every card. Try again in a moment.");
  for (const c of cards) if (c.state === "frozen" && (toUnits(c.balance!) ?? 0n) > 0n) saveStranded(c.id, org, c.seat, c.balance!);
  for (const r of all) finishRemoval(org, r.seat, r.seq);
  return null;
});
