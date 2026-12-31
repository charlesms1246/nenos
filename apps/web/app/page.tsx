import Link from "next/link";
import { redirect } from "next/navigation";
import { Landing } from "../components/landing.tsx";
import { Shell } from "../components/shell.tsx";
import { SignIn } from "../components/signin.tsx";
import { SignOut } from "../components/sign-out.tsx";
import { findPlaces, short } from "../lib/company.ts";
import { getNames } from "../lib/db.ts";
import { demoOn } from "../lib/demo.ts";
import { getSession } from "../lib/service.ts";

const MOST = 100;

export default async function Home() {
  const session = await getSession();
  if (!session && demoOn()) return <Shell><Landing /></Shell>;
  if (!session) {
    return (
      <Shell>
        <div className="door">
          <h1>Sign in to your company</h1>
          <p>Each seat has a monthly budget and a virtual card. Sign in with the wallet that holds your seat.</p>
          <SignIn />
        </div>
      </Shell>
    );
  }
  const { orgs } = await findPlaces(session.wallet);
  if (orgs.length === 1) redirect(`/${orgs[0]}`);
  const companies = orgs.slice(0, MOST).map((org) => ({ org, name: getNames(org).company?.name ?? short(org) }));
  return (
    <Shell>
      <div className="door">
        <h1>{companies.length ? "Your companies" : "You do not have a seat yet"}</h1>
        {companies.length === 0 && <p>Send your wallet address to your manager so they can place you in a seat, or create a company of your own.</p>}
        {companies.length === 0 && <p className="key">{session.wallet}</p>}
        <ul className="plain">{companies.map((c) => <li key={c.org}><Link href={`/${c.org}`}>{c.name}</Link> <span className="muted">{short(c.org)}</span></li>)}</ul>
        {orgs.length > MOST && <p className="muted">Only {MOST} of {orgs.length} are listed. Open another one with the link your manager gave you.</p>}
        <Link className="button" href="/start">Create a company</Link>
        <SignOut />
      </div>
    </Shell>
  );
}
