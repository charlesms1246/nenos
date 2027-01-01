import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Resume } from "../../components/account-forms.tsx";
import { Bar } from "../../components/bars.tsx";
import { Person } from "../../components/person.tsx";
import { Shell } from "../../components/shell.tsx";
import { getAccount } from "../../lib/account.ts";
import { belongs, childrenOf, findPlaces, getCompany, short, type Company, type Seat } from "../../lib/company.ts";
import { getNames } from "../../lib/db.ts";
import { whySeatless } from "../../lib/demo.ts";
import { loadsOf, stateOf } from "../../lib/loads.ts";
import { dollars, toUnits } from "../../lib/money.ts";
import { getCard, getSession } from "../../lib/service.ts";
import { getViewer } from "../../lib/viewer.ts";

export const metadata: Metadata = { title: "Dashboard" };
const MOST = 100, LATEST = 5;

async function Mine({ company, seat, one }: { company: Company; seat: Seat; one: boolean }) {
  const [view, { shown }] = await Promise.all([getCard(company.org, seat.id).catch(() => null), loadsOf(company, seat)]);
  const card = view?.card, href = `/${company.org}/card${one ? "" : `?seat=${seat.id}`}`, team = childrenOf(company, seat.id);
  return (<>
    <section className="panel">
      <h2>{one ? "Your virtual card" : `Your virtual card, ${seat.title}`}</h2>
      {card ? <>
        <p className="figure num">{card.balance === null ? "Not known" : dollars(toUnits(card.balance) ?? 0n)}</p>
        <p className="muted">{card.frozen ? "Frozen" : card.switchingOn ? "Switching on" : "Ready to use"}, card ending in {card.last4 ?? "…"}</p>
      </> : <p>{view ? "You have no card yet." : "The card service did not answer. Reload in a moment."}</p>}
      <div className="row"><Link className="button primary" href={href}>{card ? "Load or show the card" : "Open your card page"}</Link></div>
    </section>
    <section className="panel">
      <h2>{one ? "Left to load this month" : `Left this month, ${seat.title}`}</h2>
      <p className="figure num">{dollars(seat.left)}</p>
      <Bar limit={seat.limit} spent={seat.spent} scale={seat.limit || 1n} closed={!seat.open} />
      <p className="muted">{dollars(seat.spent)} loaded of {dollars(seat.limit)}{seat.split && `: own ${dollars(seat.split.own)}, team ${dollars(seat.split.team)}`}. You may sign for {dollars(seat.signMax)} at a time. Resets on {company.resets}, UTC.</p>
    </section>
    {team.length > 0 && (
      <section className="panel">
        <h2>Right below you</h2>
        <ul className="below">{team.map((s) => (
          <li key={s.id}><Link href={`/${company.org}/seats/${s.id}`}><span><Person name={s.person} seat={s.id} /> <small>{s.title}</small></span><span className="num">{dollars(s.left)} left</span><Bar limit={s.limit} spent={s.spent} scale={s.limit || 1n} closed={!s.open} /></Link></li>
        ))}</ul>
      </section>
    )}
    {shown.length > 0 && (
      <section className="panel">
        <h2>{one ? "Your latest loads" : `Latest loads, ${seat.title}`}</h2>
        <ul className="below">{shown.slice(0, LATEST).map((r) => <li key={r.id}><span>{stateOf(company, r)}</span><span className="num">{dollars(toUnits(r.on_card) ?? 0n)}</span></li>)}</ul>
      </section>
    )}
  </>);
}

/** What the signed-in person can do in one company. */
async function Inside({ org }: { org: string }) {
  const { company, wallet, mine, isOwner, shell } = await getViewer(org);
  const top = company.seats[0], first = shell.person.split(" ")[0];
  return (
    <Shell {...shell} here="dashboard">
      <div className="title">
        <h1>Hello, {first}</h1>
        <p>{[...mine.map((s) => s.title), ...(isOwner ? ["Owner"] : [])].join(", ")} at {company.name}</p>
      </div>
      {!!shell.approvals && <p className="notice">{shell.approvals === 1 ? "A load waits" : `${shell.approvals} loads wait`} for your signature. <Link href={`/${org}/approvals`}>Look at {shell.approvals === 1 ? "it" : "them"}</Link></p>}
      <div className="desk">
        {mine.map((s) => <Mine key={s.id} company={company} seat={s} one={mine.length === 1} />)}
        {(isOwner || top.holder === wallet) && (
          <section className="panel">
            <h2>In the company account</h2>
            <p className="figure num">{dollars(company.balance)}</p>
            <p className="muted">{dollars(top.left)} of it can still leave this month.</p>
            <div className="row"><Link className="button" href={`/${org}`}>See the whole company</Link></div>
          </section>
        )}
      </div>
    </Shell>
  );
}

export default async function Dashboard({ searchParams }: { searchParams: Promise<{ company?: string }> }) {
  const [session, account] = await Promise.all([getSession(), getAccount()]);
  if (!session) {
    if (!account) redirect("/");
    return <Shell person={account.name}><Resume /></Shell>;
  }
  const { orgs } = await findPlaces(session.wallet);
  const wanted = (await searchParams).company, org = orgs.length === 1 ? orgs[0] : orgs.find((o) => o === wanted);
  const open = org && await getCompany(org);
  // A seat can end between the two looks at the chain.
  if (open && belongs(open, session.wallet)) return <Inside org={org} />;
  const why = orgs.length === 0 ? await whySeatless(session.wallet) : null;
  return (
    <Shell person="Account">
      <div className="door">
        <h1>{orgs.length ? "Your companies" : "You do not have a seat yet"}</h1>
        {orgs.length === 0 && <p>{why ?? "Ask your manager for an invite link, or send them your wallet address."}</p>}
        {orgs.length === 0 && !why && <p className="key">{session.wallet}</p>}
        <ul className="plain">{orgs.slice(0, MOST).map((o) => <li key={o}><Link href={`/dashboard?company=${o}`}>{getNames(o).company?.name ?? short(o)}</Link> <span className="muted">{short(o)}</span></li>)}</ul>
        {orgs.length > MOST && <p className="muted">Only {MOST} of {orgs.length} are listed. Open another one with the link your manager gave you.</p>}
        {!why && <Link className="button" href="/start">Create a company</Link>}
      </div>
    </Shell>
  );
}
