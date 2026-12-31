import type { CardView } from "../lib/service.ts";
import { dollars } from "../lib/money.ts";
import { repeating } from "../lib/repeating.ts";

const when = (at: string) => new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/** Payments that someone may have to move to another card. `views` holds a null for each card that could not be read. */
export function Repeating({ views, mayStop, none = null }: {
  views: (CardView | null)[];
  /** The person is leaving or has an end date, or has left. */
  mayStop: boolean;
  /** What to show when there are none. */
  none?: React.ReactNode;
}) {
  const unread = views.some((v) => !v || (v.card && v.purchases.stale));
  const found = views.flatMap((v) => (v?.card ? repeating(v.purchases.rows).map((r) => ({ ...r, last4: v.card.last4, key: `${v.card.id} ${r.shop}` })) : []));
  const missing = unread && <p className="bad">Not every payment could be read, so some that repeat may be missing here. Reload in a moment.</p>;
  if (!found.length) return missing || none;
  return (
    <>
      {missing}
      <ul className="below">
        {found.map((r) => (
          <li key={r.key}>
            <span>{r.shop}<small> {r.often ? `about ${r.often}` : "a known subscription service"}, last on {when(r.last)}{views.length > 1 && r.last4 && `, card •••• ${r.last4}`}</small>{mayStop && <>{" "}<small className="flag">May stop</small></>}</span>
            <span className="num">{dollars(r.amount)}</span>
          </li>
        ))}
      </ul>
      <p className="muted">{mayStop ? "These may stop, because the card is frozen when its holder goes." : "If this person leaves, these may stop, because their card is frozen."} We cannot move them: give the shop another card. This is a guess from names, amounts and dates.</p>
    </>
  );
}
