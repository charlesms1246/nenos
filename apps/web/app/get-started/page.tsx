import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Shell } from "../../components/shell.tsx";
import { SignIn } from "../../components/signin.tsx";
import { TryIt } from "../../components/try-it.tsx";
import { getAccount } from "../../lib/account.ts";
import { demoOn } from "../../lib/demo.ts";
import { getSession } from "../../lib/service.ts";
import { REPO } from "../../lib/site.ts";

export const metadata: Metadata = { title: "Get started" };

const OWN: [string, string][] = [
  ["Sign in with your wallet", "A message, not a payment."],
  ["Create the company", "Name it, set the monthly limit and sign."],
  ["Add USDC", "Send test USDC to the company account."],
  ["Add seats and people", "Give each a limit, then send an invite link."],
];

export default async function GetStarted() {
  // Whoever is signed in has started: on to their company.
  if (await getAccount() || await getSession().catch(() => null)) redirect("/dashboard");
  return (
    <Shell>
      <div className="lead"><h1>Get started</h1><p>Play a made-up company, or open your own seat.</p></div>
      <div className="tiles">
        {demoOn() && <div className="tile half"><h2>Try it with test money</h2><p>Seven people and one company account. Steps on the screen show you around.</p><TryIt /></div>}
        <div className="tile half"><h2>Already have a seat?</h2><SignIn /></div>
        <div className="tile full"><h2>Start your own company</h2><ol className="tiles">{OWN.map(([what, how]) => <li className="half tile" key={what}><h3>{what}</h3><p>{how}</p></li>)}</ol></div>
        <div className="tile full"><h2>Run it on your own servers</h2><p>The program, the card service and this website are <a href={REPO} target="_blank" rel="noreferrer">on GitHub</a>, with the steps to run them.</p></div>
      </div>
    </Shell>
  );
}
