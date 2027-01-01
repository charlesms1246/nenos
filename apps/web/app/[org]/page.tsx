import type { Metadata } from "next";
import { Fragment, Suspense } from "react";
import Link from "next/link";
import { Copy } from "../../components/copy.tsx";
import { Bar } from "../../components/bars.tsx";
import { Person } from "../../components/person.tsx";
import { Shell } from "../../components/shell.tsx";
import { Unfinished } from "../../components/unfinished.tsx";
import { getStranded } from "../../lib/db.ts";
import { openRemovals } from "../../lib/removal.ts";
import { fewAtOnce } from "../../lib/few.ts";
import { atGiftCardSeller } from "../../lib/gift-cards.ts";
import { childrenOf, isAbove, type Company, type Seat } from "../../lib/company.ts";
import { dollars, min, toUnits } from "../../lib/money.ts";
import { getCard, getOwed } from "../../lib/service.ts";
import { getViewer } from "../../lib/viewer.ts";

export const metadata: Metadata = { title: "Company" };

const inOrder = (company: Company, id = 0): Seat[] => [company.seats[id], ...childrenOf(company, id).flatMap((s) => inOrder(company, s.id))];

const OWNER_COMMANDS = [
  ["See balance, seats and loads", "status"], ["Withdraw everything", "withdraw --amount all"], ["Change the top seat's limit", "seat0 --limit <usdc>"],
  ["Put someone else in the top seat", "seat0 --holder <wallet>"], ["Hand over to a new owner", "propose-owner --new <wallet>"],
];

/** Card balances + the lower of vault and remaining limit + anything owed back. */
async function getRisk(company: Company) {
  const [views, owed] = await Promise.all([fewAtOnce(company.seats, (s) => getCard(company.org, s.id)), getOwed(company.org)]);
  const cards = views.reduce((sum, v) => {
    if (v.card && v.card.balance === null) throw new Error("a card balance is missing");
    return sum + (v.card ? toUnits(v.card.balance!) ?? 0n : 0n);
  }, 0n);
  const debt = owed.reduce((sum, o) => sum + (toUnits(o.amount) ?? 0n), 0n);
  const top = company.seats[0];
  const canLeave = min(company.balance, top.limit > top.spent ? top.limit - top.spent : 0n);
  return { cards, debt, canLeave, total: cards + debt + canLeave };
}

/** A hint for the people above a seat. Nothing is stopped by it. */
async function GiftCards({ company, seats }: { company: Company; seats: Seat[] }) {
  const views = await fewAtOnce(seats, async (seat) => ({ seat, view: await getCard(company.org, seat.id).catch(() => null) }));
  const found = views.map(({ seat, view }) => ({ seat, count: view?.card ? view.purchases.rows.filter(atGiftCardSeller).length : 0 })).filter((f) => f.count > 0);
  const total = found.reduce((sum, f) => sum + f.count, 0);
  if (total === 0) return null;
  return (
    <section className="panel">
      <h2>{total} {total === 1 ? "purchase" : "purchases"} at gift-card sellers</h2>
      <ul className="below">{found.map(({ seat, count }) => <li key={seat.id}><Link href={`/${company.org}/seats/${seat.id}`}><span>{seat.person}, {seat.title}</span><span className="num">{count}</span></Link></li>)}</ul>
      <p className="muted">Gift cards can be passed on like cash, so you may want to ask. This is only a notice: we cannot stop such purchases, and sellers with other names are not found.</p>
    </section>
  );
}

/** Every card is asked for its balance, so the rest of the page does not wait for this. */
async function Risk({ company }: { company: Company }) {
  const risk = await getRisk(company).catch(() => null);
  const stranded = getStranded(company.org).reduce((sum, amount) => sum + (toUnits(amount) ?? 0n), 0n);
  return (
    <section className="panel">
      <h2>At risk now</h2>
      {risk ? (
        <>
          <p className="figure num">{dollars(risk.total)}</p>
          <dl className="price">
            <dt>On virtual cards</dt><dd>{dollars(risk.cards)}</dd>
            <dt>Can still leave the company account this month</dt><dd>{dollars(risk.canLeave)}</dd>
            <dt>Owed back to you{risk.debt > 0n && ", pending"}</dt><dd>{dollars(risk.debt)}</dd>
          </dl>
        </>
      ) : <p className="bad">The card balances could not be read, so this figure is not known right now.</p>}
      {stranded > 0n && <p className="muted">Not counted: {dollars(stranded)} left on the frozen cards of people who were removed. It cannot be moved back.</p>}
      <p className="muted">If your owner key or our program's upgrade key is stolen: everything in the company account.</p>
    </section>
  );
}

export default async function CompanyPage({ params }: { params: Promise<{ org: string }> }) {
  const { company, wallet, isOwner, shell } = await getViewer((await params).org);
  const top = company.seats[0];
  const seesAll = isOwner || top.holder === wallet;
  const scale = company.seats.reduce((most, s) => (s.limit > most ? s.limit : most), 1n);
  const short = company.balance < top.left;

  return (
    <Shell {...shell} here="company">
      <div className="title">
        <h1>{company.name}</h1>
        <p><strong className="num">{dollars(top.left)}</strong> left of {dollars(top.limit)} this month. Limits reset on {company.resets}, UTC.</p>
      </div>

      <Unfinished company={company} wallet={wallet} removals={openRemovals(company, wallet)} />

      <div className="split">
        <section className="panel tree" aria-labelledby="seats">
          <header><h2 id="seats">Seats</h2><p className="legend"><i className="used" />loaded <i className="room" />limit. All bars use one scale</p></header>
          <ul>
            {inOrder(company).map((s) => {
              const below = childrenOf(company, s.id);
              const promised = below.reduce((sum, b) => sum + b.limit, 0n);
              const own = s.limit > s.spent ? s.limit - s.spent : 0n;
              // Lines run down past this row for every branch that still has seats to come.
              const branches = s.path.slice(0, -1).reverse();
              const lines = branches.map((id, at) => ({ at, id, more: company.seats.some((o) => o.parent === company.seats[id].parent && o.id > id) }));
              const cap = s.left < own ? s.path.map((id) => company.seats[id]).find((p) => p.limit - p.spent <= s.left) : undefined;
              return (
                <li key={s.id} style={{ "--depth": s.path.length - 1 } as React.CSSProperties} className={s.open ? undefined : "shut"}>
                  {lines.map(({ at, id, more }) => (
                    <Fragment key={at}>
                      {more && <i style={{ "--at": at } as React.CSSProperties} />}
                      {id === s.id && <i className="turn" style={{ "--at": at } as React.CSSProperties} />}
                    </Fragment>
                  ))}
                  <Link href={`/${company.org}/seats/${s.id}`}>
                    <span className="who"><b>{s.title}</b><Person name={s.person} seat={s.id} /></span>
                    <span className="budget">
                      <Bar limit={s.limit} spent={s.spent} scale={scale} closed={!s.open} />
                      <small>{dollars(s.spent)} loaded of {dollars(s.limit)}{promised > s.limit && `. Limits below add up to ${dollars(promised)}`}</small>
                      {s.split && <small>own {dollars(s.split.own)}, team {dollars(s.split.team)}</small>}
                    </span>
                    <span className="left num">{s.open ? <><b>{dollars(s.left)}</b><small>{cap ? `left, capped by ${cap.title}` : "left"}</small></> : <><b>Closed</b><small>no loads</small></>}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>

        <aside>
          <section className="panel">
            <h2>In the company account</h2>
            <p className="figure num">{dollars(company.balance)}</p>
            <p className="muted">{short ? `This is less than the ${dollars(top.left)} left this month. Loads stop when the company account is empty.` : "This covers everything left this month."}</p>
            <details><summary>Add USDC</summary><p>Send USDC on Solana to the company account:</p><p className="key">{company.vault}</p></details>
          </section>
          {seesAll && (
            <Suspense fallback={<section className="panel"><h2>At risk</h2><p className="muted">Reading the balance of every card</p></section>}><Risk company={company} /></Suspense>
          )}
          <Suspense><GiftCards company={company} seats={company.seats.filter((s) => s.holder && (isOwner || isAbove(company, wallet, s.id)))} /></Suspense>
          {isOwner && (
            <section className="panel">
              <h2>Owner</h2>
              <p>This site cannot withdraw, change the top seat or change the owner. Do that with the owner tool on your own computer.</p>
              {OWNER_COMMANDS.map(([what, command]) => <Copy key={what} label={what} text={`nenos-owner ${command} --org ${company.org} --rpc <url> --keypair <file>`} />)}
            </section>
          )}
        </aside>
      </div>
    </Shell>
  );
}
