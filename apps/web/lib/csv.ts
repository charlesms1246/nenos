export interface Purchase { id: string; date: string; description: string; amountUsd: string; status: string; declineReason: string | null }

/** Spreadsheets run text that starts like a formula, and shops choose their own names. */
const cell = (text: string) => `"${(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`;

/** The same rows as the screen. Money leaving the card is negative. */
export const toCsv = (cards: { rows: Purchase[]; who: { id: string; title: string; person: string; card: string } }[]) => [
  "Date,Description,Amount USD,Status,Reason,Employee ID,Seat,Person,Card",
  ...cards.flatMap(({ rows, who }) => rows.map((r) => [
    cell(r.date), cell(r.description), /^-?\d+(\.\d+)?$/.test(r.amountUsd) ? r.amountUsd : cell(r.amountUsd), cell(r.status), cell(r.declineReason ?? ""),
    cell(who.id), cell(who.title), cell(who.person), cell(who.card),
  ].join(","))),
].join("\r\n") + "\r\n";
