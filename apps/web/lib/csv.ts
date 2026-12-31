export interface Purchase { id: string; date: string; description: string; amountUsd: string; status: string; declineReason: string | null }
/** What people keep with a purchase. */
export interface Extra { note: string; category: string; receipt: unknown }

/** Spreadsheets run text that starts like a formula, and shops choose their own names. */
const cell = (text: string) => `"${(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`;

/** The same rows as the screen. Money leaving the card is negative. */
export const toCsv = (cards: { rows: Purchase[]; kept?: Map<string, Extra>; who: { id: string; title: string; person: string; card: string } }[]) => [
  "Date,Description,Amount USD,Status,Reason,Employee ID,Seat,Person,Card,Category,Note,Receipt",
  ...cards.flatMap(({ rows, kept, who }) => rows.map((r) => [
    cell(r.date), cell(r.description), /^-?\d+(\.\d+)?$/.test(r.amountUsd) ? r.amountUsd : cell(r.amountUsd), cell(r.status), cell(r.declineReason ?? ""),
    cell(who.id), cell(who.title), cell(who.person), cell(who.card),
    cell(kept?.get(r.id)?.category ?? ""), cell(kept?.get(r.id)?.note ?? ""), cell(kept?.get(r.id)?.receipt ? "yes" : ""),
  ].join(","))),
].join("\r\n") + "\r\n";
