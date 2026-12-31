import type { Metadata } from "next";
import Link from "next/link";
import { Approval } from "../../../components/approval.tsx";
import { Watch } from "../../../components/load.tsx";
import { Notices } from "../../../components/notices.tsx";
import { Person } from "../../../components/person.tsx";
import { Shell } from "../../../components/shell.tsx";
import { isAbove, limitsOf, type Company } from "../../../lib/company.ts";
import { getRequest } from "../../../lib/db.ts";
import { endsSoon, lastDayText } from "../../../lib/last-day.ts";
import { dollars, toUnits } from "../../../lib/money.ts";
import { callService, type LoadState } from "../../../lib/service.ts";
import { getViewer, waitingFor } from "../../../lib/viewer.ts";

export const metadata: Metadata = { title: "Approvals" };
const ago = (at: number) => {
  const minutes = Math.floor((Date.now() - at) / 60_000);
  return minutes < 1 ? "just now" : minutes < 60 ? `${minutes} min ago` : minutes < 2880 ? `${Math.floor(minutes / 60)} h ago` : "two days ago";
};

const MOVING: LoadState[] = ["sent", "landed", "switching"];
/** What became of the load that this person signed last. Null for anything that is not theirs to know. */
async function signedLoad(company: Company, wallet: string, id: string | undefined) {
  const r = id ? getRequest(id) : undefined;
  if (!r || r.org !== company.org || r.needs_approval || !isAbove(company, wallet, r.seat)) return null;
  const { state } = await callService<{ state: LoadState }>("GET", `/loads/${r.id}/state`).catch(() => ({ state: null }));
  const person = company.seats[r.seat].holderSeq === r.seq ? company.seats[r.seat].person : null, amount = dollars(toUnits(r.on_card) ?? 0n);
  const card = `${person ? `${person}\u2019s` : "their"} ${r.card_type ? "new card" : "card"}`, moving = !!state && MOVING.includes(state);
  return { moving, text: state === "completed" ? `Signed. ${amount} is on ${card}.` : moving ? `Signed. ${amount} is on its way to ${card}.` : `You signed ${amount} for ${card}. We cannot say that it arrived: ask them to look at their loads.` };
}

export default async function Approvals({ params, searchParams }: { params: Promise<{ org: string }>; searchParams: Promise<{ signed?: string }> }) {
  const { org } = await params;
  const { company, wallet, shell } = await getViewer(org);
  const waiting = waitingFor(company, wallet);
  const { signed } = await searchParams, last = await signedLoad(company, wallet, typeof signed === "string" ? signed : undefined);
  return (
    <Shell {...shell} here="approvals">
      <div className="title">
        <h1>Approvals</h1>
        <p>Loads that are more than the person may sign for alone. A request waits for two days.</p>
      </div>
      <div className="stack">
        {last && <p className="notice" role="status">{last.text}</p>}
        {last?.moving && <Watch />}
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
              <Approval org={org} id={r.id} wallet={wallet} total={r.total} limits={limitsOf(company, seat)} />
            </section>
          );
        })}
        <Notices org={org} wallet={wallet} />
      </div>
    </Shell>
  );
}
