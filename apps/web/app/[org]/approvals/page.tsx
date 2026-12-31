import type { Metadata } from "next";
import Link from "next/link";
import { Approval } from "../../../components/approval.tsx";
import { Watch } from "../../../components/load.tsx";
import { Notices } from "../../../components/notices.tsx";
import { Person } from "../../../components/person.tsx";
import { Shell } from "../../../components/shell.tsx";
import { isAbove, limitsOf, type Company } from "../../../lib/company.ts";
import { getSigned } from "../../../lib/db.ts";
import { endsSoon, lastDayText } from "../../../lib/last-day.ts";
import { dollars, toUnits } from "../../../lib/money.ts";
import { FOLLOW, getLoad, MOVING, STATES } from "../../../lib/service.ts";
import { getViewer, waitingFor } from "../../../lib/viewer.ts";

export const metadata: Metadata = { title: "Approvals" };
const ago = (at: number) => {
  const minutes = Math.floor((Date.now() - at) / 60_000);
  return minutes < 1 ? "just now" : minutes < 60 ? `${minutes} min ago` : minutes < 2880 ? `${Math.floor(minutes / 60)} h ago` : "two days ago";
};

const MOST = 5;
/** Loads for others that this person signed in the last hour, while they are still above those seats. */
const signedLoads = (company: Company, wallet: string) => Promise.all(getSigned(company.org, wallet).filter((r) => isAbove(company, wallet, r.seat)).slice(0, MOST).map(async (r) => {
  const state = (await getLoad(r.id).catch(() => null))?.state;
  const seat = company.seats[r.seat], person = seat.holderSeq === r.seq ? seat.person : null;
  return {
    id: r.id, amount: dollars(toUnits(r.on_card) ?? 0n), follow: (!state || MOVING.includes(state)) && r.signed_at! > Date.now() - FOLLOW,
    text: `${person ?? "Someone who left"} (${seat.title})${r.card_type ? ", new card" : ""}: ${state ? STATES[state] : "we cannot say right now. Ask them to look at their loads"}`,
  };
}));

export default async function Approvals({ params }: { params: Promise<{ org: string }> }) {
  const { org } = await params;
  const { company, wallet, shell } = await getViewer(org);
  const waiting = waitingFor(company, wallet);
  const signed = await signedLoads(company, wallet);
  return (
    <Shell {...shell} here="approvals">
      <div className="title">
        <h1>Approvals</h1>
        <p>Loads that are more than the person may sign for alone. A request waits for two days.</p>
      </div>
      <div className="stack">
        {signed.some((l) => l.follow) && <Watch />}
        {waiting.length === 0 && <section className="panel"><p>Nothing is waiting for you.</p></section>}
        {waiting.map((r) => {
          const seat = company.seats[r.seat];
          const amount = dollars(toUnits(r.on_card) ?? 0n);
          return (
            <section key={r.id} className="panel" aria-label={`Request from ${seat.person}`}>
              <div className="ask">
                <h2>{r.card_type ? `Order a virtual card (${r.card_type === "standard" ? "standard" : "online only"}) with ${amount} on it` : `Load ${amount} on their virtual card`}</h2>
                <p><Person name={seat.person} seat={seat.id} /> <Link href={`/${org}/seats/${seat.id}`}>{seat.title}</Link> <span className="badge">{seat.badge}</span> <small>asked {ago(r.created_at)}, may sign for {dollars(seat.signMax)}</small></p>
                {r.phone && <p>Payment codes will go to the number ending in {r.phone.slice(-4)}. Check that it is theirs.</p>}
                {endsSoon(seat.until) && <p className="notice">Their last day in this seat is {lastDayText(seat.until!)} (UTC). After it their card is frozen, and what is on it then cannot be moved back.</p>}
              </div>
              <Approval id={r.id} wallet={wallet} total={r.total} limits={limitsOf(company, seat)} />
            </section>
          );
        })}
        {signed.length > 0 && (
          <section className="panel" aria-live="polite">
            <h2>Loads you signed in the last hour</h2>
            <ul className="below">{signed.map((l) => <li key={l.id}><span>{l.text}</span><span className="num">{l.amount}</span></li>)}</ul>
          </section>
        )}
        <Notices org={org} wallet={wallet} />
      </div>
    </Shell>
  );
}
