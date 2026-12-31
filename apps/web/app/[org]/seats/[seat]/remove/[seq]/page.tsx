import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Watch } from "../../../../../../components/load.tsx";
import { PeopleBelow, RemovalButton, type Below } from "../../../../../../components/removal.tsx";
import { Repeating } from "../../../../../../components/repeating.tsx";
import { Shell } from "../../../../../../components/shell.tsx";
import { isAbove, short, type Company, type Seat } from "../../../../../../lib/company.ts";
import { getNames, getRemoval, type Removal } from "../../../../../../lib/db.ts";
import { fewAtOnce } from "../../../../../../lib/few.ts";
import { whoPlaced } from "../../../../../../lib/history.ts";
import { dollars, toUnits } from "../../../../../../lib/money.ts";
import { cardsOf, openRemovals, removedInside, type LeftCard } from "../../../../../../lib/removal.ts";
import { getPast } from "../../../../../../lib/service.ts";
import { getViewer } from "../../../../../../lib/viewer.ts";

export const metadata: Metadata = { title: "Remove a person" };

/** Where the removal stands is read from the chain and the card service, so this page can be left and opened again. */
export default async function Remove({ params }: { params: Promise<{ org: string; seat: string; seq: string }> }) {
  const { org, seat: id, seq: number } = await params;
  const { company, wallet, shell } = await getViewer(org);
  const seat = /^\d{1,9}$/.test(id) ? company.seats[Number(id)] : undefined;
  if (!seat || !/^\d{1,9}$/.test(number) || !isAbove(company, wallet, seat.id)) notFound();
  const seq = Number(number);
  const removal = getRemoval(org, seat.id, seq);
  const sits = seat.holder !== null && seat.holderSeq === seq;
  if (removal?.done_at || (!removal && !sits)) redirect(`/${org}/seats/${seat.id}`);

  const newer = openRemovals(company, wallet).find((r) => r.seat === seat.id && r.seq > seq);
  if (newer) redirect(`/${org}/seats/${seat.id}/remove/${newer.seq}`);

  const inside = removal ? removedInside(company, removal) : [];
  const cards = removal ? await cardsOf([removal, ...inside]) : [];
  const people = removal && !sits ? await peopleBelow(company, seat) : [];
  const under = company.seats.filter((s) => s.id !== seat.id && s.path.includes(seat.id) && s.holder).length;
  const name = removal?.name ?? seat.person!;
  const leaver = removal?.wallet ?? seat.holder!;
  const ended = removal?.ended === 1;
  const what = ended ? `Check what ${name} left` : `Remove ${name}`;
  // After a removal their cards in other seats are frozen too, where this person is above the seat. When only a time ends, they are not.
  const places = [{ id: seat.id, seq }, ...inside.map((r) => ({ id: r.seat, seq: r.seq })),
    ...company.seats.filter((s) => !ended && s.id !== seat.id && s.holder === leaver && isAbove(company, wallet, s.id) && !inside.some((r) => r.seat === s.id && r.seq === s.holderSeq)).map((s) => ({ id: s.id, seq: s.holderSeq }))];
  const others = company.seats.filter((s) => s.id !== seat.id && s.holder === leaver && !s.path.includes(seat.id));

  return (
    <Shell {...shell}>
      <nav className="crumbs" aria-label="Seats above">
        <Link href={`/${org}/seats/${seat.id}`}>{seat.title}</Link><span aria-current="page">{what}</span>
      </nav>
      <div className="title">
        <h1>{what}</h1>
        <p>{ended && `The time of ${name} in this seat is over. `}The seat keeps its limit and what was loaded this month. The team below keeps loading.</p>
      </div>
      {cards.some((c) => c.state === "usable") && <Watch />}
      <div className="stack">
      <ol className="stack steps">
        <li className={`panel ${removal ? "done" : ""}`}>
          <h2>{removal ? (ended ? "Their time is over" : "Their loads are stopped") : "Stop their loads and freeze their cards"}</h2>
          {removal ? <Cards cards={cards} company={company} /> : (
            <>
              <p>{name} can no longer load, and every virtual card they have in seats below you is frozen. This comes first, so that no load can land on a card after it is frozen.</p>
              <p>Payments on these cards may stop. <a href="#stops">See the list below</a>.</p>
              <RemovalButton org={org} wallet={wallet} seat={seat.id} stopped={false} />
            </>
          )}
        </li>
        <li className={`panel ${!removal ? "later" : sits ? "" : "done"}`}>
          <h2>{removal && !sits ? (ended ? "The seat is free" : "The seat was emptied") : "Empty the seat"}</h2>
          {removal && !sits ? <p>You can <Link href={`/${org}/seats/${seat.id}`}>place someone new</Link> now or later. They get the same limits, and what was already loaded this month still counts.</p>
            : <p>This takes {name} off the seat on Solana.</p>}
          {removal && sits && <RemovalButton org={org} wallet={wallet} seat={seat.id} stopped />}
        </li>
        <li className={`panel ${removal && !sits ? "" : "later"}`}>
          <h2>Check the people below</h2>
          <p>{under === 0 ? "Nobody sits below this seat." : "Removing a manager does not remove people they added. Look for anyone you do not know."}</p>
          {others.length > 0 && <p className="notice">{name} also sits in {others.map((s, i) => <span key={s.id}>{i > 0 && ", "}<Link href={`/${org}/seats/${s.id}`}>{s.title}</Link></span>)}. That seat is not changed here.</p>}
          {removal && !sits && (
            <PeopleBelow org={org} wallet={wallet} seat={seat.id} seq={seq} people={people}
              // Someone who was placed in the same seat again is not gone, so their team starts as "keep".
              gone={[removal, ...inside].filter((r) => company.seats[r.seat].holder !== r.wallet).map((r: Removal) => r.wallet)} frozen={cards.every((c) => c.state !== "usable" && c.state !== "unknown")} />
          )}
        </li>
      </ol>
      <section className="panel" id="stops">
        <h2>Payments that may stop</h2>
        <Suspense fallback={<p className="muted">Reading what was bought</p>}><MayStop org={org} places={places} /></Suspense>
      </section>
      </div>
    </Shell>
  );
}

async function MayStop({ org, places }: { org: string; places: { id: number; seq: number }[] }) {
  const views = (await fewAtOnce(places, (p) => getPast(org, p.id, p.seq).catch(() => [null]))).flat();
  return <Repeating views={views} mayStop none={<p>We found no payments that repeat. Some may still be missing: this is a guess from names, amounts and dates.</p>} />;
}

function Cards({ cards, company }: { cards: LeftCard[]; company: Company }) {
  if (cards.length === 0) return <p>There is no virtual card to freeze.</p>;
  return (
    <ul className="people">
      {cards.map((c) => {
        const seat = company.seats[c.seat];
        const money = "balance" in c && c.balance !== null ? dollars(toUnits(c.balance) ?? 0n) : null;
        return (
          <li key={c.id}>
            <div>
              <b>{c.name}{"last4" in c && c.last4 && `, card •••• ${c.last4}`}</b>
              {c.state === "frozen" && <small>{money ? `${money} is on this card. We cannot move it back.` : "The supplier did not say how much is on this card."}</small>}
              {c.state === "usable" && <small>{money ? `${money} is on this card and can be spent. ` : ""}We keep trying to freeze it. This page updates by itself.</small>}
              {c.state === "elsewhere" && <small>They have another card in {seat.title}, and you are not above that seat. Someone above {seat.title} must handle it.</small>}
              {c.state === "unknown" && <small>Their cards could not be read. Reload in a moment.</small>}
            </div>
            <span className={c.state === "frozen" ? "" : "bad"}>{{ frozen: "Frozen", usable: "Still usable", elsewhere: "Out of your reach", unknown: "Not known" }[c.state]}</span>
          </li>
        );
      })}
    </ul>
  );
}

async function peopleBelow(company: Company, top: Seat): Promise<Below[]> {
  const seats = company.seats.filter((s) => s.id !== top.id && s.holder && s.path.includes(top.id)).sort((a, b) => a.path.length - b.path.length);
  const { wallets } = getNames(company.org);
  const rows: Below[] = [];
  for (let i = 0; i < seats.length; i += 5) {
    rows.push(...await Promise.all(seats.slice(i, i + 5).map(async (s) => {
      const by = await whoPlaced(company, s).catch((error) => (console.error("who placed a person could not be read:", (error as Error).message), null));
      return {
        id: s.id, title: s.title, person: s.person!, holder: s.holder!, limits: `Limit ${dollars(s.limit)} a month, signs for up to ${dollars(s.signMax)}`,
        placedBy: by, placer: !by ? "someone we could not find" : wallets.get(by) ?? (by === company.owner ? "the owner" : short(by)), leaving: s.leaving,
      };
    })));
  }
  return rows;
}
