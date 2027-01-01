import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Bar, Limits } from "../../../../components/bars.tsx";
import { FreezeButton, FreezeBranch } from "../../../../components/card-tools.tsx";
import { Invite } from "../../../../components/invite.tsx";
import { Person } from "../../../../components/person.tsx";
import { Unfinished } from "../../../../components/unfinished.tsx";
import { Purchases, type Of } from "../../../../components/purchases.tsx";
import { Repeating } from "../../../../components/repeating.tsx";
import { SeatTools } from "../../../../components/seat-tools.tsx";
import { Shell } from "../../../../components/shell.tsx";
import { inviteTo, mayInvite } from "../../../../lib/invite.ts";
import { cardsOf, openRemovals } from "../../../../lib/removal.ts";
import { isAbove, limitsOf, manages, placesFor, type Seat } from "../../../../lib/company.ts";
import { getNames, getRemoval } from "../../../../lib/db.ts";
import { fewAtOnce } from "../../../../lib/few.ts";
import { earlierPeople, type Earlier } from "../../../../lib/past.ts";
import { lastDayOf } from "../../../../lib/last-day.ts";
import { dollars, toUnits } from "../../../../lib/money.ts";
import { getCard, getPast, type CardView } from "../../../../lib/service.ts";
import { getViewer } from "../../../../lib/viewer.ts";

export const metadata: Metadata = { title: "Seat" };
const plain = (units: bigint) => dollars(units).replace(/[$,]/g, "").replace(/\.00$/, "");

export default async function SeatPage({ params, searchParams }: { params: Promise<{ org: string; seat: string }>; searchParams: Promise<{ earlier?: string }> }) {
  const { org, seat: id } = await params;
  const { company, wallet, isOwner, shell } = await getViewer(org);
  const seat = /^\d{1,9}$/.test(id) ? company.seats[Number(id)] : undefined;
  if (!seat) notFound();

  const above = isAbove(company, wallet, seat.id);
  const sent = above && !seat.holder ? inviteTo(company, seat.id) : null;
  const seesCard = above || isOwner || seat.holder === wallet;
  // Not waited for here: the rest of the page comes from one read of the chain.
  const view = seesCard ? getCard(org, seat.id).catch(() => null) : null;
  const earlier = above || isOwner ? earlierPeople(seat, getNames(org).people) : [];
  const wanted = (await searchParams).earlier;
  const chosen = earlier.find((p) => String(p.seq) === wanted) ?? earlier[0];
  const path = seat.path.map((p) => company.seats[p]);
  const below = company.seats.filter((s) => s.parent === seat.id);
  const promised = below.reduce((sum, s) => sum + s.limit, 0n);
  const allBelow = company.seats.filter((s) => s.id !== seat.id && s.path.includes(seat.id)).length;
  const scale = below.reduce((most, s) => (s.limit > most ? s.limit : most), seat.limit || 1n);
  const closed = path.find((s: Seat) => !s.active);

  return (
    <Shell {...shell}>
      <nav className="crumbs" aria-label="Seats above">
        {[...path].reverse().map((s) => (s.id === seat.id ? <span key={s.id} aria-current="page">{s.title}</span> : <Link key={s.id} href={`/${org}/seats/${s.id}`}>{s.title}</Link>))}
      </nav>
      <div className="title seat-title">
        <h1>{seat.title}</h1>
        <p><Person name={seat.person} seat={seat.id} /> <span className="badge">{seat.holder ? seat.badge : seat.badge.replace(/\.\d+$/, "")}</span></p>
        {(above || (manages(seat, wallet) && seat.holder === wallet)) && (
          <SeatTools org={org} wallet={wallet} above={above} invited={sent?.wallet ? { name: sent.name!, wallet: sent.wallet } : null} below={allBelow} places={above ? placesFor(company, wallet, seat).map(({ id, title }) => ({ id, title })) : []}
            seat={{ id: seat.id, title: seat.title, limit: plain(seat.limit), signMax: plain(seat.signMax), canManage: seat.canManage, active: seat.active, empty: !seat.holder, open: seat.open, seq: seat.holderSeq, person: seat.person, lastDay: lastDayOf(seat.until) }} />
        )}
      </div>
      <Unfinished company={company} wallet={wallet} removals={openRemovals(company, wallet).filter((r) => r.seat === seat.id)} />
      {closed && <p className="notice">{closed.id === seat.id ? "This branch is closed." : `${closed.title} is closed.`} Nobody here can load until someone above it reopens it.</p>}
      {above && !seat.active && <Suspense><Branch org={org} seat={seat.id} seats={company.seats.filter((s) => s.holder && s.path.includes(seat.id))} /></Suspense>}

      <div className="split">
        <div className="stack">
          {above && !seat.holder && seat.open && mayInvite(org) && <Invite org={org} seat={seat.id} title={seat.title} sent={sent && { name: sent.name, until: new Date(sent.ends).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" }) }} />}
          <section className="panel">
            <h2>{dollars(seat.left)} can still be loaded this month</h2>
            <Limits rows={limitsOf(company, seat)} />
          </section>
          <section className="panel">
            <h2>Card activity</h2>
            {!seesCard ? <p className="muted">Only this person and the managers above them can see purchases.</p>
              : seat.leaving ? <Suspense fallback={READING}><LeaversCard org={org} seat={seat.id} seq={seat.holderSeq} shown={above || isOwner} self={seat.holder === wallet} /></Suspense>
              : <Suspense fallback={READING}><Activity view={view!} csv={`/${org}/seats/${seat.id}/activity.csv`} of={{ org, seat: seat.id, seq: seat.holderSeq, wallet, change: seat.holder === wallet }} /></Suspense>}
          </section>
          {(above || isOwner) && <Suspense><Repeats view={view!} mayStop={seat.leaving || seat.until !== null} /></Suspense>}
          {chosen && (
            <section className="panel" id="earlier">
              <h2>Earlier people in this seat</h2>
              {earlier.length > 1 && (
                <ul className="tabs">
                  {earlier.slice(0, MOST).map((p) => <li key={p.seq}><Link href={`/${org}/seats/${seat.id}?earlier=${p.seq}#earlier`} scroll={false} aria-current={p === chosen ? "true" : undefined}>{p.name}</Link></li>)}
                </ul>
              )}
              <p><b>{chosen.name}</b> <span className="badge">{chosen.badge}</span></p>
              <Suspense key={chosen.seq} fallback={READING}><Past org={org} seat={seat.id} who={chosen} wallet={wallet} /></Suspense>
            </section>
          )}
        </div>
        <aside>
          <section className="panel">
            <h2>Terms</h2>
            <dl className="price">
              <dt>Monthly limit</dt><dd>{dollars(seat.limit)}</dd>
              <dt>Loaded this month, with fees</dt><dd>{dollars(seat.spent)}</dd>
              {seat.split && <><dt>By this seat itself</dt><dd>{dollars(seat.split.own)}</dd><dt>By the team below</dt><dd>{dollars(seat.split.team)}</dd></>}
              <dt>Largest single load</dt><dd>{dollars(seat.signMax)}</dd>
              <dt>May add seats</dt><dd>{seat.canManage ? "Yes" : "No"}</dd>
              {seat.until && <><dt>Last day of {seat.person}</dt><dd>{new Date(seat.until - 1).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}</dd></>}
              {view && <Suspense><OnCard view={view} /></Suspense>}
            </dl>
            {above && <Suspense><Freeze view={view!} org={org} seat={seat.id} /></Suspense>}
            {below.length > 0 && !seat.split && <p className="muted">A seat was moved this month, so this seat's own loads and its team's cannot be told apart until {company.resets}.</p>}
            <p className="muted">The limit and what was loaded belong to the seat. They stay when the person changes.</p>
          </section>
          {below.length > 0 && (
            <section className="panel">
              <h2>Seats below</h2>
              {promised > seat.limit && <p>These limits add up to {dollars(promised)}, more than the {dollars(seat.limit)} of this seat. Whoever loads first gets it.</p>}
              <ul className="below">
                {below.map((s) => (
                  <li key={s.id}><Link href={`/${org}/seats/${s.id}`}>
                    <span>{s.title}</span><span className="num">{dollars(s.limit)}</span>
                    <Bar limit={s.limit} spent={s.spent} scale={scale} closed={!s.open} />
                  </Link></li>
                ))}
              </ul>
            </section>
          )}
        </aside>
      </div>
    </Shell>
  );
}

const READING = <p className="muted">Reading the card activity</p>;
/** Older ones can still be opened by their address. */
const MOST = 20;
type View = Promise<CardView | null>;

async function Activity({ view, csv, of }: { view: View; csv: string; of: Of }) {
  const card = await view;
  return card ? <Purchases view={card} csv={csv} of={of} /> : <p className="bad">The card activity could not be read. Reload in a moment.</p>;
}
/** While someone is being removed, their card no longer counts as the seat's card. */
async function LeaversCard({ org, seat, seq, shown, self }: { org: string; seat: number; seq: number; shown: boolean; self: boolean }) {
  const removal = shown ? getRemoval(org, seat, seq) : undefined;
  if (!removal) return <p className="muted">{self ? "You are being removed from this seat, so your card is not shown here." : "This person is being removed, so their card is not shown here."}</p>;
  const cards = (await cardsOf([removal])).filter((c) => c.seat === seat);
  const state = cards.some((c) => c.state === "unknown") ? "could not be read" : cards.some((c) => c.state !== "frozen") ? "can still be used. We keep trying to freeze it" : "is frozen";
  return <p className="muted">{cards.length ? `The card of ${removal.name} ${state}. Their purchases are listed here once the seat is empty.` : `${removal.name} has no virtual card in this seat.`}</p>;
}
async function Repeats({ view, mayStop }: { view: View; mayStop: boolean }) {
  const list = Repeating({ views: [await view], mayStop });
  return list && <section className="panel"><h2>Payments that repeat</h2>{list}</section>;
}
async function OnCard({ view }: { view: View }) {
  const card = (await view)?.card;
  return card && <><dt>On the card</dt><dd>{card.balance === null ? "Not known" : dollars(toUnits(card.balance) ?? 0n)}{card.frozen && (card.frozenBy === "holder" ? ", frozen by the holder" : ", frozen")}</dd></>;
}
async function Freeze({ view, org, seat }: { view: View; org: string; seat: number }) {
  const card = (await view)?.card;
  return card && !card.left && !card.switchingOn && <FreezeButton org={org} seat={seat} frozen={card.frozen && card.frozenBy !== "holder"} />;
}
/** What someone who left bought, for those above the seat. */
async function Past({ org, seat, who, wallet }: { org: string; seat: number; who: Earlier; wallet: string }) {
  const cards = await getPast(org, seat, who.seq).catch(() => null);
  if (!cards) return <p className="bad">Their card activity could not be read. Reload in a moment.</p>;
  if (!cards.length) return <p className="muted">They had no virtual card in this seat.</p>;
  return (
    <>
      {cards.map((view) => (
        <div className="past" key={view.card.id}>
          <p className="muted">Virtual card •••• {view.card.last4 ?? "••••"}, {view.card.frozen ? "frozen" : "not frozen"}. {view.card.balance === null ? "What is left on it is not known." : `${dollars(toUnits(view.card.balance) ?? 0n)} is left on it. We cannot move it back.`}</p>
          <Purchases view={view} of={{ org, seat, seq: who.seq, wallet, change: true }} />
        </div>
      ))}
      <Repeating views={cards} mayStop />
      {cards.some((c) => c.purchases.rows.length > 0) && <p><a href={`/${org}/seats/${seat}/activity.csv?earlier=${who.seq}`} download>Download as CSV</a></p>}
    </>
  );
}
async function Branch({ org, seat, seats }: { org: string; seat: number; seats: Seat[] }) {
  const branch = await branchCards(org, seats);
  if (branch.total === 0) return null;
  return <section className="notice branch"><p>{branch.unknown ? "Not every card below could be read." : `${branch.frozen} of ${branch.total} ${branch.total === 1 ? "card" : "cards"} in this branch frozen.`} Money on the others can still be spent, or their holder can unfreeze them.</p>{(branch.unknown || branch.frozen < branch.total) && <FreezeBranch org={org} seat={seat} />}</section>;
}

async function branchCards(org: string, seats: Seat[]) {
  const views = await fewAtOnce(seats, (s) => getCard(org, s.id).catch(() => null));
  const cards = views.flatMap((v) => (v?.card ? [v.card] : []));
  return { total: cards.length + views.filter((v) => !v).length, frozen: cards.filter((c) => c.frozen && c.frozenBy !== "holder").length, unknown: views.includes(null) };
}
