import type { Metadata } from "next";
import { CheckLink } from "../../../components/identity.tsx";
import { Watch } from "../../../components/load.tsx";
import { Shell } from "../../../components/shell.tsx";
import { getCompany } from "../../../lib/company.ts";
import { checkToView } from "../../../lib/check.ts";
import { newCheck } from "../../actions.ts";

export const metadata: Metadata = { title: "Check an ID" };
const Again = () => <form action={newCheck}><button className="button">Start another check</button></form>;

/** Whether the ID is valid is read from the chain each time, so a person removed a moment ago fails. */
export default async function CheckResult({ params }: { params: Promise<{ view: string }> }) {
  const check = checkToView((await params).view);
  if (!check) return <Shell><div className="door"><h1>This check has ended</h1><p>A check lasts five minutes. If nobody signed, nothing was confirmed.</p><Again /></div></Shell>;
  const until = new Date(check.ends).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
  const { answer } = check;
  if (!answer) {
    return (
      <Shell>
        <Watch />
        <div className="door">
          <h1>Waiting for them to sign</h1>
          <p>Give this link to the person while you talk to them. It ends at {until} UTC.</p>
          <CheckLink path={`/check/sign/${check.id}`} />
          <p className="muted">Nothing is confirmed until this page says so.</p>
        </div>
      </Shell>
    );
  }
  const company = await getCompany(answer.org);
  const seat = company?.seats[answer.seat];
  const valid = answer.holds === 1 && !!seat && seat.holder === answer.wallet && seat.holderSeq === answer.seq && seat.open && !seat.leaving;
  return (
    <Shell>
      <Watch />
      <div className="door">
        <h1 className={valid ? "good" : "bad"}>{valid ? "This ID is valid now" : "This ID is not valid"}</h1>
        {valid ? <p>They signed just now with the wallet that holds this seat.</p> : <p>The wallet that signed does not hold an open seat here. Do not rely on anything this person says about it.</p>}
        {valid && (
          <section className="panel wide">
            <dl className="price facts">
              <dt>ID</dt><dd>{seat.badge}</dd>
              <dt>Seat</dt><dd>Number {seat.id}</dd>
              <dt>Title, stated by the organisation</dt><dd>{seat.title}</dd>
              <dt>Name, stated by the organisation</dt><dd>{seat.person}</dd>
              <dt>Organisation, name chosen by itself</dt><dd>{company!.name}</dd>
            </dl>
            <p className="muted">Organisation address</p><p className="key">{company!.org}</p>
          </section>
        )}
        <p className="muted">This page keeps checking until {until} UTC. It does not prove legal identity, or that the organisation is genuine.</p>
        <Again />
      </div>
    </Shell>
  );
}
