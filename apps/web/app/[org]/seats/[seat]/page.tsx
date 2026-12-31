import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Bar, Limits } from "../../../../components/bars.tsx";
import { FreezeButton, FreezeBranch } from "../../../../components/card-tools.tsx";
import { Person } from "../../../../components/person.tsx";
import { Unfinished } from "../../../../components/unfinished.tsx";
import { Purchases } from "../../../../components/purchases.tsx";
import { SeatTools } from "../../../../components/seat-tools.tsx";
import { Shell } from "../../../../components/shell.tsx";
import { openRemovals } from "../../../../lib/removal.ts";
import { isAbove, limitsOf, manages, placesFor, type Seat } from "../../../../lib/company.ts";
import { dollars, toUnits } from "../../../../lib/money.ts";
import { getCard } from "../../../../lib/service.ts";
import { getViewer } from "../../../../lib/viewer.ts";

export const metadata: Metadata = { title: "Seat" };
const plain = (units: bigint) => dollars(units).replace(/[$,]/g, "").replace(/\.00$/, "");

export default async function SeatPage({ params }: { params: Promise<{ org: string; seat: string }> }) {
  const { org, seat: id } = await params;
  const { company, wallet, isOwner, shell } = await getViewer(org);
  const seat = /^\d{1,9}$/.test(id) ? company.seats[Number(id)] : undefined;
  if (!seat) notFound();

  const above = isAbove(company, wallet, seat.id);
  const seesCard = above || isOwner || seat.holder === wallet;
  const view = seesCard ? await getCard(org, seat.id).catch(() => null) : null;
  const path = seat.path.map((p) => company.seats[p]);
  const below = company.seats.filter((s) => s.parent === seat.id);
  const promised = below.reduce((sum, s) => sum + s.limit, 0n);
  const allBelow = company.seats.filter((s) => s.id !== seat.id && s.path.includes(seat.id)).length;
  const scale = below.reduce((most, s) => (s.limit > most ? s.limit : most), seat.limit || 1n);
  const closed = path.find((s: Seat) => !s.active);

  const branch = above && !seat.active ? await branchCards(org, company.seats.filter((s) => s.holder && s.path.includes(seat.id))) : null;

  return (
    <Shell {...shell}>
      <nav className="crumbs" aria-label="Seats above">
        {[...path].reverse().map((s) => (s.id === seat.id ? <span key={s.id} aria-current="page">{s.title}</span> : <Link key={s.id} href={`/${org}/seats/${s.id}`}>{s.title}</Link>))}
      </nav>
      <div className="title seat-title">
        <h1>{seat.title}</h1>
        <p><Person name={seat.person} seat={seat.id} /> <span className="badge">{seat.badge}</span></p>
        {(above || (manages(seat, wallet) && seat.holder === wallet)) && (
          <SeatTools org={org} wallet={wallet} above={above} below={allBelow} places={above ? placesFor(company, wallet, seat).map(({ id, title }) => ({ id, title })) : []}
            seat={{ id: seat.id, title: seat.title, limit: plain(seat.limit), signMax: plain(seat.signMax), canManage: seat.canManage, active: seat.active, empty: !seat.holder, open: seat.open, seq: seat.holderSeq, person: seat.person }} />
        )}
      </div>
      <Unfinished org={org} removals={openRemovals(company, wallet).filter((r) => r.seat === seat.id)} />
      {closed && <p className="notice">{closed.id === seat.id ? "This branch is closed." : `${closed.title} is closed.`} Nobody here can load until someone above it reopens it.</p>}
      {branch && branch.total > 0 && <section className="notice branch"><p>{branch.unknown ? "Not every card below could be read." : `${branch.frozen} of ${branch.total} ${branch.total === 1 ? "card" : "cards"} in this branch frozen.`} Money on the others can still be spent, or their holder can unfreeze them.</p>{(branch.unknown || branch.frozen < branch.total) && <FreezeBranch org={org} seat={seat.id} />}</section>}

      <div className="split">
        <div className="stack">
          <section className="panel">
            <h2>{dollars(seat.left)} can still be loaded this month</h2>
            <Limits rows={limitsOf(company, seat)} />
          </section>
          <section className="panel">
            <h2>Card activity</h2>
            {!seesCard ? <p className="muted">Only this person and the managers above them can see purchases.</p>
              : view ? <Purchases view={view} csv={`/${org}/seats/${seat.id}/activity.csv`} /> : <p className="bad">The card activity could not be read. Reload in a moment.</p>}
          </section>
        </div>
        <aside>
          <section className="panel">
            <h2>Terms</h2>
            <dl className="price">
              <dt>Monthly limit</dt><dd>{dollars(seat.limit)}</dd>
              <dt>Loaded this month, with fees</dt><dd>{dollars(seat.spent)}</dd>
              <dt>Largest single load</dt><dd>{dollars(seat.signMax)}</dd>
              <dt>May add seats</dt><dd>{seat.canManage ? "Yes" : "No"}</dd>
              {view?.card && <><dt>On the card</dt><dd>{view.card.balance === null ? "Not known" : dollars(toUnits(view.card.balance) ?? 0n)}{view.card.frozen && (view.card.frozenBy === "holder" ? ", frozen by the holder" : ", frozen")}</dd></>}
            </dl>
            {above && view?.card && !view.card.left && !view.card.switchingOn && <FreezeButton org={org} seat={seat.id} frozen={view.card.frozen && view.card.frozenBy !== "holder"} />}
            <p className="muted">The limit and what was loaded belong to the seat. They stay when the person changes.</p>
          </section>
          {below.length > 0 && (
            <section className="panel">
              <h2>Seats below</h2>
              {promised > seat.limit && <p>Promised {dollars(promised)} of {dollars(seat.limit)}. The first to load gets it.</p>}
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

async function branchCards(org: string, seats: Seat[]) {
  const views = await Promise.all(seats.map((s) => getCard(org, s.id).catch(() => null)));
  const cards = views.flatMap((v) => (v?.card ? [v.card] : []));
  return { total: cards.length + views.filter((v) => !v).length, frozen: cards.filter((c) => c.frozen && c.frozenBy !== "holder").length, unknown: views.includes(null) };
}
