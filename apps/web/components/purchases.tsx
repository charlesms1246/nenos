import type { CardView } from "../lib/service.ts";
import { atGiftCardSeller } from "../lib/gift-cards.ts";
import { dollars, toUnits } from "../lib/money.ts";

const when = (at: string) => new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

export function Purchases({ view, csv }: { view: CardView; csv?: string }) {
  if (!view.card) return <p className="muted">There is no virtual card in this seat yet.</p>;
  const { rows, stale } = view.purchases;
  return (
    <>
      {stale && <p className="muted">The card supplier has not sent fresh activity. The newest may be missing.</p>}
      {rows.length === 0 ? <p className="muted">Nothing has happened on this card yet.</p> : (
        <table>
          <thead><tr><th>Date</th><th>Description</th><th className="num">Amount</th></tr></thead>
          <tbody>
            {rows.map((r) => {
              // The supplier writes money leaving the card as a negative amount.
              const amount = toUnits(r.amountUsd) ?? 0n;
              return (
              <tr key={r.id} className={r.status === "declined" ? "declined" : undefined}>
                <td>{when(r.date)}</td>
                <td>{r.description}{r.status !== "success" && <small>{r.status}{r.declineReason && r.declineReason.toLowerCase() !== r.status && `: ${r.declineReason}`}</small>}{atGiftCardSeller(r) && <small className="flag">Known gift-card seller</small>}</td>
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
