import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ChangePassword, DeleteAccount, NewCompany, Resume } from "../../components/account-forms.tsx";
import { Notices } from "../../components/notices.tsx";
import { Person } from "../../components/person.tsx";
import { Shell } from "../../components/shell.tsx";
import { SignOut } from "../../components/sign-out.tsx";
import { getAccount } from "../../lib/account.ts";
import { findPlaces, getCompany, short } from "../../lib/company.ts";
import { getMadeUp } from "../../lib/db.ts";
import { demoOn } from "../../lib/demo.ts";
import { lastDayText } from "../../lib/last-day.ts";
import { dollars } from "../../lib/money.ts";
import { getSession } from "../../lib/service.ts";
import { getViewer } from "../../lib/viewer.ts";

export const metadata: Metadata = { title: "Your account" };
const MOST = 10;

const BEFORE = [
  "An outside firm has checked the program that holds the money.",
  "Vibed has agreed in writing to cards that a company pays for.",
  "A small load with real USDC has worked from start to end.",
  "We have legal advice on holding payments that failed.",
  "Changing the program takes several people and is announced before.",
];

export default async function Account() {
  const [session, account] = await Promise.all([getSession(), getAccount()]);
  if (!session) {
    if (!account) redirect("/");
    return <Shell person={account.name}><Resume /></Shell>;
  }
  const { wallet } = session, { seats } = await findPlaces(wallet);
  const held = (await Promise.all(seats.slice(0, MOST).map(async ({ org, id }) => ({ company: await getCompany(org), id })))).flatMap(({ company, id }) => (company ? [{ company, seat: company.seats[id] }] : []));
  const madeUp = demoOn() ? getMadeUp(wallet) : undefined;
  const person = held[0]?.seat.person ?? madeUp?.name ?? short(wallet);
  const only = held.length === 1 ? held[0].company : null;
  return (
    <Shell {...(only ? (await getViewer(only.org)).shell : { person })}>
      <div className="title"><h1>Your account</h1><p>{account ? <>Logged in as <strong>{account.name}</strong></> : madeUp ? "You are playing without an account." : "Signed in with your wallet."}</p></div>
      <div className="split">
        <div className="stack">
          <section className="panel">
            <h2>{madeUp ? "The person you are playing" : "You"}</h2>
            <p><Person name={person} seat={held[0]?.seat.id ?? 0} /></p>
            {held.length === 0 && <p>No seat in a company right now.</p>}
            {held.map(({ company, seat }) => (
              <dl className="price" key={`${company.org}.${seat.id}`}>
                <dt>Company</dt><dd><Link href={`/${company.org}`}>{company.name}</Link></dd>
                <dt>Seat</dt><dd><Link href={`/${company.org}/seats/${seat.id}`}>{seat.title}</Link></dd>
                <dt>Employee ID</dt><dd className="badge">{seat.badge}</dd>
                <dt>Monthly limit</dt><dd>{dollars(seat.limit)}</dd>
                <dt>May sign for</dt><dd>{dollars(seat.signMax)} at a time</dd>
                <dt>May add seats below</dt><dd>{seat.canManage ? "Yes" : "No"}</dd>
                {seat.until && <><dt>Last day in this seat</dt><dd>{lastDayText(seat.until)} (UTC)</dd></>}
              </dl>
            ))}
            <p>Wallet address</p><p className="key">{wallet}</p>
            {madeUp && <p className="muted">To play someone else, choose them in the bar at the bottom.</p>}
          </section>
          {account ? <section className="panel"><h2>Password</h2><ChangePassword name={account.name} /></section>
            : madeUp && <section className="panel"><h2>Keep this company</h2><p>It is gone when you close this tab. Sign up, and you can come back to it from any device.</p><div className="row"><Link className="button primary" href="/signup">Sign up</Link></div></section>}
        </div>
        <aside>
          <section className="panel" id="settings">
            <h2>Settings</h2>
            <div className="toggle">
              <span id="real">Spend real money</span>
              <button type="button" role="switch" aria-checked="false" aria-labelledby="real" aria-describedby="why" disabled><i /></button>
            </div>
            <div id="why"><p>Locked. Everything here uses test money. Before this can be switched on:</p><ul className="before">{BEFORE.map((b) => <li key={b}>{b}</li>)}</ul></div>
          </section>
          {only && <Notices org={only.org} wallet={wallet} />}
          <section className="panel">
            <h2>{account ? "This account" : "Leave"}</h2>
            <p><SignOut /></p>
            {account && <><NewCompany name={account.name} /><DeleteAccount name={account.name} /></>}
          </section>
        </aside>
      </div>
    </Shell>
  );
}
