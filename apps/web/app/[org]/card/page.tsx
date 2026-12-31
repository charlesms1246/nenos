import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CardSecrets, FreezeButton } from "../../../components/card-tools.tsx";
import { LoadCard, Watch } from "../../../components/load.tsx";
import { Notices } from "../../../components/notices.tsx";
import { Purchases } from "../../../components/purchases.tsx";
import { Mark, Shell } from "../../../components/shell.tsx";
import { approverOf, limitsOf, type Company } from "../../../lib/company.ts";
import { getRequests, WAIT, type LoadRow } from "../../../lib/db.ts";
import { demoOn } from "../../../lib/demo.ts";
import { lastDayText } from "../../../lib/last-day.ts";
import { dollars, toUnits } from "../../../lib/money.ts";
import { getCard, getLoad, type Load, type LoadState } from "../../../lib/service.ts";
import { getViewer } from "../../../lib/viewer.ts";

export const metadata: Metadata = { title: "My card" };

const STATES: Record<LoadState, string> = {
  quoted: "not taken by Solana. Nothing was paid, and you can ask again", sent: "sending", landed: "on its way", switching: "card is switching on", completed: "on the card",
  owed: "failed, being returned to the company account", returned: "failed, returned to the company account. You can load again", dropped: "not made",
};
/** Set when the site runs on a public test cluster. A local node has no page on the explorer. */
const CLUSTER = process.env.SOLANA_CLUSTER === "devnet" ? "devnet" : null;
const MOVING: LoadState[] = ["sent", "landed", "switching", "owed"];

function stateOf(company: Company, r: LoadRow & { load: Load | null }) {
  if (!r.needs_approval) return STATES[r.load!.state];
  if (r.declined_by) return `declined by ${r.declined_by}`;
  if (r.created_at < Date.now() - WAIT) return "not answered in two days";
  return `waiting for ${approverOf(company, r.seat, toUnits(r.total) ?? 0n)?.person ?? "a manager above"}`;
}

export default async function MyCard({ params, searchParams }: { params: Promise<{ org: string }>; searchParams: Promise<{ seat?: string }> }) {
  const { org } = await params;
  const { company, wallet, mine, shell } = await getViewer(org);
  const wanted = (await searchParams).seat;
  const seat = wanted === undefined ? mine[0] : mine.find((s) => String(s.id) === wanted);
  if (!seat) notFound();

  const view = await getCard(org, seat.id).catch(() => null);
  const card = view?.card ?? null;
  const rows = await Promise.all(getRequests(org, seat.id, seat.holderSeq).map(async (r) => ({ ...r, load: await getLoad(r.id).catch(() => null) })));
  const shown = rows.filter((r) => r.needs_approval || (r.load && r.load.state !== "dropped" && (r.load.state !== "quoted" || r.load.signature))); // a quote without one was never signed
  const limits = limitsOf(company, seat);

  return (
    <Shell {...shell} here="card">
      <div className="title">
        <h1>My virtual card</h1>
        <p>{seat.title}, <span className="badge">{seat.badge}</span></p>
        {mine.length > 1 && <p>{mine.filter((s) => s.id !== seat.id).map((s) => <Link key={s.id} href={`/${org}/card?seat=${s.id}`}>Switch to {s.title}</Link>)}</p>}
      </div>
      {!view && <p className="notice">The card service did not answer, so your card cannot be shown. Reload in a moment.</p>}
      {rows.some((r) => r.load && MOVING.includes(r.load.state)) && <Watch />}

      <div className="split card-page">
        <div className="stack">
          {seat.until && <p className="notice">Your last day in this seat is {lastDayText(seat.until)} (UTC). After it you cannot load, and your card is frozen. What is on the card then cannot be moved back.</p>}
          {card?.switchingOn && <p className="notice">Your card is switching on. This can take a few minutes. You can load it again after that.</p>}
          {seat.leaving && <p className="notice">You are being removed from this seat, so you cannot load.</p>}
          {view && seat.open && !seat.leaving && !card?.switchingOn && !card?.frozen && (
            <section className="panel" id="load">
              <h2>{card ? "Load the card" : "Order your virtual card"}</h2>
              <LoadCard org={org} seat={seat.id} wallet={wallet} limits={limits} order={!card} waiting={rows.some((r) => r.load?.state === "sent" || r.load?.state === "landed")} onlineOnly={demoOn()} />
            </section>
          )}
          {card?.frozen && <p className="notice">{card.frozenBy === "above" ? "Someone above you froze this card. Ask them to unfreeze it." : "This card is frozen. New payments are blocked and it cannot be loaded."}</p>}
          {!seat.open && <p className="notice">A seat above you, or yours, is closed. You cannot load until it is reopened.</p>}
          {view?.card && <section className="panel"><h2>Card activity</h2><Purchases view={view} csv={`/${org}/seats/${seat.id}/activity.csv`} of={{ org, seat: seat.id, seq: seat.holderSeq, wallet, change: true }} /></section>}
          <Notices org={org} wallet={wallet} />
        </div>
        {(card || shown.length > 0) && <aside>
          {card && (
            <section className="panel">
              <div className={`plastic${card.frozen ? " frozen" : ""}`}>
                <span><Mark />{company.name}</span>
                <span className="num">•••• {card.last4 ?? "••••"}</span>
                <span>{seat.person}<small>Virtual card, {card.type === "standard" ? "standard" : "online only"}</small></span>
              </div>
              <p className="muted">On the card</p>
              <p className="figure num">{card.balance === null ? "Not known" : dollars(toUnits(card.balance) ?? 0n)}</p>
              {!card.switchingOn && <CardSecrets org={org} seat={seat.id} wallet={wallet} standard={card.type === "standard"} />}
              {card.frozenBy !== "above" && !card.left && <div className="row"><FreezeButton org={org} seat={seat.id} frozen={card.frozen} /></div>}
            </section>
          )}
          {shown.length > 0 && (
            <section className="panel">
              <h2>Your loads</h2>
              <ul className="below">
                {shown.map((r) => (
                  <li key={r.id}><span>{stateOf(company, r)}{r.load?.signature && r.load.state !== "quoted" && CLUSTER && <a className="proof" href={`https://explorer.solana.com/tx/${r.load.signature}?cluster=${CLUSTER}`} target="_blank" rel="noreferrer">See it on Solana</a>}</span><span className="num">{dollars(toUnits(r.on_card) ?? 0n)}</span></li>
                ))}
              </ul>
            </section>
          )}
        </aside>}
      </div>
    </Shell>
  );
}
