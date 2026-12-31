import type { Which } from "./bought.ts";
export const receiptUrl = (w: Which) => `/${w.org}/seats/${w.seat}/receipt?${new URLSearchParams({ seq: String(w.seq), card: w.card, purchase: w.purchase })}`;
