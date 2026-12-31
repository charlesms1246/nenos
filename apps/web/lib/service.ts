import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { limitName } from "./above.ts";
import type { Purchase } from "./csv.ts";
import { getNames } from "./db.ts";

const URL_BASE = process.env.CARD_SERVICE_URL ?? "http://127.0.0.1:4020";
export const COOKIE = "nenos";
/** Names the notices of this browser, so that signing out ends them. */
export const PUSH_COOKIE = "nenos-push";

/** A refusal with a sentence that can be shown to the person. */
export class ServiceError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** The card service knows seats by number only. People know them by title. */
function named({ error, org, seat }: { error?: string; org?: string; seat?: number }) {
  const title = org && seat !== undefined && getNames(org).titles.get(seat);
  return title ? error?.replace(`Seat ${seat}`, () => limitName(seat!, title)) : error;
}

export async function callService<T>(method: string, path: string, body?: unknown): Promise<T> {
  const token = (await cookies()).get(COOKIE)?.value;
  let response: Response;
  try {
    response = await fetch(URL_BASE + path, {
      method,
      cache: "no-store",
      headers: { ...(body !== undefined && { "content-type": "application/json" }), ...(token && { authorization: `Bearer ${token}` }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(45_000),
    });
  } catch {
    throw new ServiceError(503, "The card service did not answer. Try again in a moment.");
  }
  const answer = await response.json().catch(() => ({}));
  if (response.status === 401 && token) throw new ServiceError(401, "Your sign-in has ended. Go back to the first page to go on.");
  if (!response.ok) throw new ServiceError(response.status, named(answer) ?? "The card service could not do this.");
  return answer as T;
}

export interface Session { wallet: string }
export async function getSession(): Promise<Session | null> {
  if (!(await cookies()).has(COOKIE)) return null;
  try {
    return await callService<Session>("GET", "/session");
  } catch (error) {
    if (error instanceof ServiceError && error.status === 401) return null;
    throw error;
  }
}

export interface Card {
  id: string; type: "standard" | "online"; last4: string | null;
  /** Null while the supplier has not said. */
  balance: string | null;
  frozen: boolean; frozenBy: "holder" | "above" | null; left: boolean; switchingOn: boolean;
}
export type { Purchase };
export type CardView = { card: null } | { card: Card; purchases: { stale: boolean; rows: Purchase[] } };
/** One page may need a card in several places. */
export const getCard = cache((org: string, seat: number) => callService<CardView>("GET", `/orgs/${org}/seats/${seat}/card`));

/** What someone who was in this seat before bought, for those above it. */
export const getPast = async (org: string, seat: number, seq: number) => (await callService<{ cards: PastCard[] }>("GET", `/orgs/${org}/seats/${seat}/card/${seq}`)).cards;
export type PastCard = Exclude<CardView, { card: null }>;

export interface Owed { requestId: string; seat: number; amount: string; reason: string }
export const getOwed = async (org: string) => (await callService<{ owed: Owed[] }>("GET", `/orgs/${org}/owed`)).owed;

export type LeaverCard =
  | { id: string; seat: number; outOfReach: true }
  | { id: string; seat: number; outOfReach?: false; last4: string | null; frozen: boolean; balance: string | null };
/** One person removed from the seat, with their cards in every seat. `holder` is null when the service does not know of it. */
export const getLeaver = (org: string, seat: number, seq: number) => callService<{ holder: string | null; holderSeq: number | null; cards: LeaverCard[] }>("GET", `/orgs/${org}/seats/${seat}/removal/${seq}`);

export type LoadState = "quoted" | "sent" | "landed" | "switching" | "completed" | "owed" | "returned" | "dropped";
export interface Load { id: string; org: string; seat: number; kind: string; onCard: string; total: string; state: LoadState; signature: string | null; /** Of the person who signed last. */ signerSeat: number }
/** For the person whose card it is, and for whoever signed. */
export const STATES: Record<LoadState, string> = {
  quoted: "not taken by Solana. Nothing was paid, and it can be asked for again", sent: "sending", landed: "on its way", switching: "card is switching on", completed: "on the card",
  owed: "failed, being returned to the company account", returned: "failed, returned to the company account. It can be loaded again", dropped: "not made",
};
/** How long a page looks again by itself when it is not known what became of a load. */
export const FOLLOW = 10 * 60_000;
export const MOVING: LoadState[] = ["sent", "landed", "switching", "owed"];
export const getLoad = (id: string) => callService<Load>("GET", `/loads/${id}`);

export type LoadAnswer =
  | { status: "sign"; tx: string; total: string; price: { onCard: string; cardPrice: string; vibedFee: string; ourFee: string } }
  | { status: "approval"; seat: number; total: string };
