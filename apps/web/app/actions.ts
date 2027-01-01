"use server";
import { randomUUID } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { isAddress } from "@solana/kit";
import { monthOf } from "@nenos/client";
import { approverOf, belongs, forgetCompany, getCompany, isAbove, rpc, short, type Company } from "../lib/company.ts";
import { answerInvite, cleanName, dropInvite, dropPush, finishRemoval, getPush, getRemoval, getRequest, requestDeclined, requestSigned, saveAnswer, saveBought, saveDraft, saveMoved, savePerson, savePush, saveRemoval, saveRequest, saveTitle, useDraft } from "../lib/db.ts";
import { findBought, type Which } from "../lib/bought.ts";
import { CATEGORIES } from "../lib/categories.ts";
import { checkToSign, startCheck } from "../lib/check.ts";
import { whoPlaced } from "../lib/history.ts";
import { demoOn } from "../lib/demo.ts";
import { fewAtOnce } from "../lib/few.ts";
import { INVITE_LASTS, makeInvite, mayInvite, openInvite } from "../lib/invite.ts";
import { settled } from "../lib/settled.ts";
import { toUnits } from "../lib/money.ts";
import { lookSoon, pushKey, tellWhenOver } from "../lib/notices.ts";
import { goodAddress } from "../lib/push.ts";
import { closeCards, removedInside, stillSits } from "../lib/removal.ts";
import { callService, COOKIE, PUSH_COOKIE, getSession, ServiceError, getCard, getLoad, type Load, type LoadAnswer } from "../lib/service.ts";
import { noteEndedNow, waitingFor } from "../lib/viewer.ts";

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
  const { token, wallet, expiresAt } = await callService<{ token: string; wallet: string; expiresAt: number }>("POST", "/signin", { message, signature });
  await noticesOnlyFor(wallet);
  (await cookies()).set(COOKIE, token, { httpOnly: true, sameSite: "strict", secure: process.env.NODE_ENV === "production", path: "/", expires: new Date(expiresAt) });
  return null;
});

/** Ends the notices in this browser when they are for somebody else. */
async function noticesOnlyFor(wallet: string | null) {
  const jar = await cookies(), id = jar.get(PUSH_COOKIE)?.value;
  if (!id || (wallet !== null && getPush(id)?.wallet === wallet)) return;
  dropPush(id);
  jar.delete(PUSH_COOKIE);
}

export async function signOut() {
  await noticesOnlyFor(null);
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
  // Every visitor of the trial shares one account at the supplier, and a made-up phone number there would stop new cards for all of them.
  if (demoOn() && input.newCard && input.newCard.type !== "online") throw new Refused("In the trial you can order online cards only.");
  const answer = await callService<LoadAnswer>("POST", "/loads", { ...input, id: uuid(input.id) }).catch((error) => {
    if (demoOn() && input.newCard && error instanceof ServiceError && /^New cards .*paused/.test(error.message)) throw new Refused(`${error.message} You can still load the virtual cards that people already have.`);
    throw error;
  });
  const saved = saveRequest({
    id: input.id, org: company.org, seat: seat.id, seq: seat.holderSeq, needs_approval: Number(answer.status === "approval"), on_card: input.onCard, total: answer.total,
    card_type: input.newCard?.type ?? null,
    // Only an approver has to send it again.
    phone: (answer.status === "approval" && input.newCard?.phone) || null, created_at: Date.now(),
  });
  if (!saved) throw new Refused("This request was already used for something else. Reload the page.");
  if (answer.status === "sign") return answer;
  lookSoon();
  const approver = approverOf(company, seat.id, toUnits(answer.total) ?? 0n);
  return { ...answer, approver: approver ? `${approver.person} (${approver.title})` : "a manager above" };
}
export const startLoad = async (input: LoadInput) => result(async () => askForLoad((await member(input.org)).company, input));

export const submitLoad = async (id: string, tx: string) => result(async () => {
  const load = await callService<Load>("POST", `/loads/${uuid(id)}/submit`, { tx }).catch(async (error) => {
    // The answer may be lost although the load was sent.
    const sent = await sentLoad(id);
    if (!sent) throw error;
    return sent;
  });
  await noteSigned(load);
  return load;
});
/** Only reads. Null when it was not sent, or when that is not known. */
async function sentLoad(id: string) {
  const load = await getLoad(uuid(id)).catch(() => null);
  return load && load.state !== "quoted" && load.state !== "dropped" ? load : null;
}
async function noteSigned(load: Load) {
  const company = await getCompany(load.org).catch(() => null);
  requestSigned(load.id, company?.seats[load.signerSeat]?.holder ?? null);
  tellWhenOver(load.id);
}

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
  }).catch(async (error) => {
    const sent = await sentLoad(id);
    if (!sent) throw error;
    await noteSigned(sent);
    return { status: "sent" as const };
  });
  if (answer.status !== "approval") return answer;
  throw new Refused(`This now needs ${approverOf(company, row.seat, toUnits(answer.total) ?? 0n)?.person ?? "someone above you"}. Reload the page.`);
});
export const decline = async (id: string) => result(async () => {
  const { company, wallet } = await toApprove(id);
  requestDeclined(id, company.seats.find((s) => s.holder === wallet)?.person ?? short(wallet));
  tellWhenOver(id);
  return null;
});

// ---- the tree
async function final(org: string, signature: string, tx: string) {
  try {
    await settled(rpc, signature, tx);
    // The card service may show a card as it was for one more second. After a replacement that would be the earlier person's card.
    await new Promise((done) => setTimeout(done, 1000));
  } catch (error) {
    throw new Refused((error as Error).message);
  } finally {
    forgetCompany(org);
  }
}

export interface NewCompany { name: string; code: string; limit: string; signMax: string; title: string; holder: string; person: string }
/** Names wait as a draft until the company is signed. */
export const startCompany = async (c: NewCompany) => result(async () => {
  const [name, title, person] = [c.name, c.title, c.person].map(cleanName);
  if ([name, title, person].some((text) => !text)) throw new Refused("Write a name for the company, the top seat and the person in it.");
  if (!/^[A-Z0-9]{2,6}$/.test(c.code)) throw new Refused("The short code is 2 to 6 capital letters or digits, such as ACME.");
  if (!isAddress(c.holder)) throw new Refused("This is not a Solana wallet address.");
  const made = await callService<{ id: string; tx: string; org: string }>("POST", "/changes", { kind: "createOrg", limit: c.limit, signMax: c.signMax, holder: c.holder });
  const session = await getSession();
  if (!session) throw new Refused("Your sign-in has ended. Reload the page to sign in again.");
  saveDraft(made.org, session.wallet, { name, code: c.code, title, person, holder: c.holder });
  return made;
});
export const submitCompany = async (org: string, id: string, tx: string) => result(async () => {
  const { signature } = await callService<{ signature: string }>("POST", `/changes/${uuid(id)}/submit`, { tx });
  const session = await getSession();
  if (session) useDraft(org, session.wallet);
  await final(org, signature, tx);
  // The deposit address is shown only for a company whose owner on the chain is this person.
  const company = await getCompany(org);
  if (!session || company?.owner !== session.wallet) throw new Refused("The new company does not name you as its owner. Do not send money to it.");
  return null;
});
export type Change =
  | { kind: "createSeat"; parent: number; limit: string; signMax: string; canManage: boolean }
  | { kind: "setHolder"; seat: number; holder: string | null; until?: number }
  | { kind: "setTerms"; seat: number; limit?: string; signMax?: string; canManage?: boolean; active?: boolean; until?: number }
  | { kind: "moveSeat"; seat: number; newParent: number };

export const startChange = async (org: string, change: Change) => result(async () => {
  // Before the seat names someone else, or nobody.
  const company = change.kind === "setHolder" ? await getCompany(org) : null;
  if (company) await noteEndedNow(company);
  return callService<{ id: string; tx: string }>("POST", "/changes", { ...change, org });
});

/** `label` is the new seat's title or the new person's name. It is kept here, not on the chain. */
export const submitChange = async (org: string, change: Change, id: string, tx: string, label?: string) => result(async () => {
  const before = change.kind === "moveSeat" ? await getCompany(org) : null;
  const { signature } = await callService<{ signature: string }>("POST", `/changes/${uuid(id)}/submit`, { tx });
  if (change.kind === "moveSeat") {
    const old = before?.seats[change.seat]?.parent;
    if (typeof old === "number" && before!.seats[change.newParent]) saveMoved(org, monthOf(Date.now()), [old, change.newParent]);
  }
  await final(org, signature, tx);
  const name = cleanName(label);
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

/** Closing a branch stops loads. This stops spending: it freezes every card in the branch. */
export const freezeBranch = async (org: string, seatId: number) => result(async () => {
  seatUrl(org, seatId);
  const { company, wallet } = await member(org);
  if (!company.seats[seatId] || !isAbove(company, wallet, seatId)) throw new Refused("Only someone above this seat can do this.");
  const seats = company.seats.filter((s) => s.holder && s.path.includes(seatId));
  let failed = 0;
  await fewAtOnce(seats, async (s) => {
    try {
      const { card } = await getCard(org, s.id);
      // A card that its holder froze is frozen again from above. Otherwise the holder could undo it.
      if (card && !(card.frozen && card.frozenBy === "above")) await callService("POST", `${seatUrl(org, s.id)}/freeze`, {});
    } catch {
      failed++;
    }
  });
  if (failed) throw new Refused(`${failed} ${failed === 1 ? "card is" : "cards are"} still usable. Try again.`);
  return null;
});

// ---- ID check
export async function newCheck() {
  redirect(`/check/${startCheck()}`);
}
const openCheck = (id: string) => {
  const check = typeof id === "string" ? checkToSign(id) : null;
  if (!check || check.used) throw new Refused("This check has ended. Ask for a new link.");
  return check;
};
export const askIdentity = async (id: string, org: string, seat: number) => result(async () => {
  openCheck(id);
  return callService<{ message: string }>("POST", `${seatUrl(org, seat)}/confirm`, { action: "identity" });
});
export const proveIdentity = async (id: string, org: string, seat: number, message: string, signature: string) => result(async () => {
  const { key, ends } = openCheck(id);
  const session = await getSession();
  if (!session) throw new Refused("Your sign-in has ended. Reload the page to sign in again.");
  const { holds, holderSeq } = await callService<{ holds: boolean; holderSeq: number }>("POST", `${seatUrl(org, seat)}/identity`, { message, signature });
  if (!saveAnswer(key, ends, { org, seat, seq: holderSeq, wallet: session.wallet, holds: Number(holds) })) throw new Refused("This check has ended. Ask for a new link.");
  return null;
});

// ---- removing a person
export const confirmRemoval = async (org: string, seat: number) => result(() => callService<{ message: string }>("POST", `${seatUrl(org, seat)}/confirm`, { action: "removal" }));

/** Stops the person's loads and freezes their cards. Emptying the seat on the chain comes after. */
export const startRemoval = async (org: string, seatId: number, message: string, signature: string) => result(async () => {
  const url = seatUrl(org, seatId);
  const { company } = await member(org);
  const seat = company.seats[seatId];
  if (!seat?.holder) throw new Refused("Nobody is in this seat.");
  await callService("POST", `${url}/removal`, { message, signature });
  saveRemoval({ org, seat: seat.id, seq: seat.holderSeq, wallet: seat.holder, name: seat.person ?? short(seat.holder) });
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
  const problem = await closeCards(all);
  if (problem) throw new Refused(problem);
  for (const r of all) finishRemoval(org, r.seat, r.seq);
  return null;
});

// ---- what people keep with a purchase
export const saveNote = async (which: Which, note: string, category: string) => result(async () => {
  if (category !== "" && !CATEGORIES.some((c) => c === category)) throw new Refused("Choose a category from the list.");
  const { mayChange } = await findBought(which);
  if (!mayChange) throw new Refused("Only the person whose card this is can change it.");
  saveBought(which, note, category);
  return null;
});

// ---- browser notices
export const turnNoticesOn = async (org: string, address: string) => result(async () => {
  const { wallet } = await member(org);
  if (!pushKey()) throw new Refused("Notices are switched off here.");
  if (!goodAddress(address)) throw new Refused("Your browser gave an address that we cannot use.");
  await noticesOnlyFor(null);
  const id = randomUUID();
  savePush({ id, wallet, address });
  (await cookies()).set(PUSH_COOKIE, id, { httpOnly: true, sameSite: "strict", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 365 * 86_400 });
  return null;
});
export const turnNoticesOff = async () => result(async () => (await noticesOnlyFor(null), null));

// ---- inviting someone to an empty seat. A link gives no rights: someone above still compares the address and signs.
async function emptySeat(org: string, seat: number) {
  seatUrl(org, seat);
  const { company, wallet } = await member(org);
  if (!company.seats[seat] || !isAbove(company, wallet, seat)) throw new Refused("Only someone above this seat can invite a person to it.");
  if (company.seats[seat].holder) throw new Refused("Someone is in this seat already.");
  return { company, wallet };
}
export const invite = async (org: string, seat: number) => result(async () => {
  if (!mayInvite(org)) throw new Refused("In the trial, only the test companies that we made can invite people.");
  const { company, wallet } = await emptySeat(org, seat);
  if (!company.seats[seat].open) throw new Refused("This seat is closed. Reopen it first.");
  const secret = makeInvite(company, seat, wallet);
  if (!secret) throw new Refused("Someone has answered the last link. Reload the page to see the answer.");
  return secret;
});
export const endInvite = async (org: string, seat: number) => result(async () => {
  await emptySeat(org, seat);
  dropInvite(org, seat);
  return null;
});
export const acceptInvite = async (secret: string, name: string) => result(async () => {
  const [session, found] = await Promise.all([getSession(), openInvite(String(secret))]);
  if (!session) throw new Refused("Your sign-in has ended. Reload the page to sign in again.");
  if (!found?.open) throw new Refused("This invite has ended. Ask for a new one.");
  const clean = cleanName(name);
  if (!clean) throw new Refused("Write your name.");
  if (!answerInvite(found.invite.hash, session.wallet, clean, Date.now() + INVITE_LASTS)) throw new Refused("Someone has answered this invite already. If it was not you, tell the person who sent it.");
  return null;
});
