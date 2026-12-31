import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { getCompany, isAbove, type Company } from "./company.ts";
import { getInvite, getInviteTo, saveInvite, type InviteRow } from "./db.ts";

/** How long a link can be answered, and after that how long the answer waits for the person above. */
export const INVITE_LASTS = 7 * 86_400_000;
const hashOf = (secret: string) => createHash("sha256").update(secret).digest("hex");

/** Only for the seat as it was then, and only while the person who invited is still above it. */
const holds = (company: Company, i: InviteRow) => {
  const seat = company.seats[i.seat];
  return i.ends > Date.now() && seat?.holder === null && seat.holderSeq === i.seq && isAbove(company, i.by, i.seat);
};
/** Gives the secret part of the link. It is not kept, so it can be shown once only. */
export function makeInvite(company: Company, seat: number, by: string): string {
  const secret = randomBytes(24).toString("base64url");
  saveInvite({ hash: hashOf(secret), org: company.org, seat, seq: company.seats[seat].holderSeq, by, ends: Date.now() + INVITE_LASTS });
  return secret;
}
/** For the person who was invited. `open` is false once the seat is filled, the time is over, or the inviter is gone. */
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
