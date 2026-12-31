import type { Purchase } from "./csv.ts";

/** Shops that sell gift cards, as they may be written on a statement. In small letters, with a space for every other sign. */
const SELLERS = [
  "gift ?cards?", "e ?gift(er| cards?)?", "bitrefill", "cardcash", "coinsbee", "dundle", "eneba", "g2a", "giftly", "gyft", "kinguin", "prezzee", "raise com", "startselect", "tango card",
];
const PATTERN = new RegExp(`\\b(${SELLERS.join("|")})\\b`);

/** Money left the card. A refund is a positive amount. */
export const wasPaid = (p: Purchase) => p.status !== "declined" && p.amountUsd.startsWith("-");
/** The shop in small letters, with a space for every other sign. */
export const nameOf = (p: Purchase) => p.description.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** Money that went to a known gift-card seller. Only a hint: shops choose their own names, and this list is short. */
export const atGiftCardSeller = (p: Purchase) => wasPaid(p) && PATTERN.test(nameOf(p));
