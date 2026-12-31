import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { inviteStands } from "./above.ts";
import { getCompany, manages, type Company } from "./company.ts";
import { getDemo, getInvite, getInviteTo, saveInvite, type InviteRow } from "./db.ts";
import { demoOn } from "./demo.ts";

/** How long a link can be answered, and after that how long the answer waits for the person above. */
export const INVITE_LASTS = 7 * 86_400_000;
const hashOf = (secret: string) => createHash("sha256").update(secret).digest("hex");

/** In the trial, strangers can make companies. Only the ones that we made may send people to our site. */
export const mayInvite = (org: string) => !demoOn() || !!getDemo(org);
const holds = (company: Company, i: InviteRow) => mayInvite(company.org) && inviteStands(company.seats, i);
/** Gives the secret part of the link, or null when the last one was answered. It is not kept, so it can be shown once only. */
export function makeInvite(company: Company, seat: number, by: string): string | null {
  const from = company.seats[company.seats[seat].path.slice(1).find((id) => manages(company.seats[id], by))!];
  const secret = randomBytes(24).toString("base64url"), last = getInviteTo(company.org, seat);
  return saveInvite({
    hash: hashOf(secret), org: company.org, seat, seq: company.seats[seat].holderSeq, by, by_seat: from.id, by_seq: from.holderSeq, ends: Date.now() + INVITE_LASTS,
  }, last && !holds(company, last) ? last.hash : null) ? secret : null;
}
/** For the person who was invited. `open` is false once the seat is filled or closed, the time is over, or the inviter is gone. */
export async function openInvite(secret: string) {
  const invite = getInvite(hashOf(secret));
  const company = invite && await getCompany(invite.org);
  return invite && company ? { invite, company, seat: company.seats[invite.seat], open: holds(company, invite) } : null;
}
/** For the people above the seat. */
export function inviteTo(company: Company, seat: number): InviteRow | null {
  const invite = getInviteTo(company.org, seat);
  return invite && holds(company, invite) ? invite : null;
}
