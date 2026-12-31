import type { CardView } from "../lib/service.ts";
import { getKept } from "../lib/db.ts";
import { demoOn } from "../lib/demo.ts";
import { atGiftCardSeller, wasPaid } from "../lib/gift-cards.ts";
import { dollars, toUnits } from "../lib/money.ts";
import { PurchaseNote } from "./purchase-note.tsx";
import { receiptUrl } from "../lib/receipt-url.ts";

const when = (at: string) => new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/** Whose card it is, and who is looking. `change`: they may add notes and receipts. */
export interface Of { org: string; seat: number; seq: number; wallet: string; change: boolean }

export function Purchases({ view, csv, of }: { view: CardView; csv?: string; of: Of }) {
  if (!view.card) return <p className="muted">There is no virtual card in this seat yet.</p>;
  const { rows, stale } = view.purchases;
  const { id: card } = view.card, { org, seat, seq, wallet, change } = of;
  const kept = getKept(org, card), files = !demoOn();
  const bare = rows.filter((r) => wasPaid(r) && !kept.get(r.id)?.note && !kept.get(r.id)?.receipt).length;
  return (
    <>
      {stale && <p className="muted">The card supplier has not sent fresh activity. The newest may be missing.</p>}
      {bare > 0 && <p>{bare} {bare === 1 ? "purchase has" : "purchases have"} no {files ? "receipt or note" : "note"}.</p>}
      {rows.length === 0 ? <p className="muted">Nothing has happened on this card yet.</p> : (
        <table>
          <thead><tr><th>Date</th><th>Description</th><th className="num">Amount</th></tr></thead>
          <tbody>
            {rows.map((r) => {
              // The supplier writes money leaving the card as a negative amount.
              const amount = toUnits(r.amountUsd) ?? 0n;
              const { note = "", category = "", receipt = null } = kept.get(r.id) ?? {};
              const which = { org, seat, seq, card, purchase: r.id };
              return (
              <tr key={r.id} className={r.status === "declined" ? "declined" : undefined}>
                <td>{when(r.date)}</td>
                <td>{r.description}{r.status !== "success" && <small>{r.status}{r.declineReason && r.declineReason.toLowerCase() !== r.status && `: ${r.declineReason}`}</small>}{atGiftCardSeller(r) && <small className="flag">Known gift-card seller</small>}
                  {(category || note) && <small>{[category, note].filter(Boolean).join(": ")}</small>}
                  {files && receipt && <small><a href={receiptUrl(which)} download aria-label={`Download the receipt for ${r.description}`}>Receipt</a></small>}
                  {change && wasPaid(r) && <>{" "}<PurchaseNote which={which} shop={r.description} note={note} category={category} receipt={!files ? null : !receipt ? "none" : receipt === wallet ? "mine" : "theirs"} /></>}
                </td>
                <td className="num">{amount > 0n ? `+${dollars(amount)}` : dollars(-amount)}</td>
              </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {csv && rows.length > 0 && (
        <p><a href={csv} download>Download as CSV</a></p>
      )}
    </>
  );
}
