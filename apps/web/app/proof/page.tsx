import type { Metadata } from "next";
import { NENOS_PROGRAM_ADDRESS } from "@nenos/client";
import { Shell } from "../../components/shell.tsx";
import { short } from "../../lib/company.ts";
import { dollars } from "../../lib/money.ts";
import { CLUSTER, EVIDENCE, explorer, getCode, getProof } from "../../lib/proof.ts";

export const metadata: Metadata = { title: "Check it yourself" };

const Out = ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>;
/** A link only where the public explorer can find it. */
const Address = ({ at, name = short(at) }: { at: string; name?: string }) => (CLUSTER ? <Out href={explorer("address", at)}>{name}</Out> : <>{name}</>);
const when = (ms: number) => `${new Date(ms).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" })} UTC`;

export default async function Proof({ searchParams }: { searchParams: Promise<{ org?: string | string[] }> }) {
  const { org } = await searchParams;
  const asked = typeof org === "string" ? org.trim().slice(0, 60) : "";
  const [proof, code] = await Promise.all([getProof(asked).catch(() => undefined), getCode().catch(() => null)]);
  return (
    <Shell>
      <div className="title checked"><h1>Check it yourself</h1>
      <p>One company account, a limit for every seat and a virtual card for each person. The limits and the account are on Solana, so you do not have to believe this page: every company, seat and load has a link.</p></div>

      <div className="halves"><section className="panel">
        <h2>A company, live from Solana</h2>
        <form action="/proof"><label>Address of a company<input name="org" defaultValue={asked} placeholder="Leave empty for the one with the newest load" maxLength={60} autoComplete="off" /></label><div className="row"><button className="button">Show</button></div></form>
        {proof === undefined && <p className="bad" role="status">This could not be read from Solana. Try again in a minute. A company made before the program's latest update can no longer be read here.</p>}
        {proof === null && <p role="status">{asked ? "There is no company at this address." : "No company has loaded a card in the last two days."}</p>}
        {proof && <>
          <dl className="price">
            <dt>Company</dt><dd><Address at={proof.org} /></dd>
            <dt>Its one account</dt><dd><Address at={proof.vault} /></dd>
            <dt className="total">In the account now</dt><dd className="total">{dollars(proof.balance)}</dd>
          </dl>
          <table>
            <caption className="unseen">Limits</caption>
            <thead><tr><th>Seat</th><th className="num">Limit</th><th className="num">Loaded</th><th className="num">Left</th></tr></thead>
            <tbody>{proof.seats.map((s) => (
              <tr key={s.id}><td><Address at={s.at} name={`Seat ${s.id}`} /><small>{s.parent === null ? "whole company" : `under seat ${s.parent}`}</small></td><td className="num">{dollars(s.limit)}</td><td className="num">{dollars(s.spent)}</td><td className="num">{dollars(s.left)}</td></tr>
            ))}</tbody>
          </table>
          <p className="muted">“Loaded” also counts the seats below, and fees. “Left” is the lowest figure up to the whole company. Limits are for a month and start again on {proof.resets}, UTC. Names are not on Solana, so they are not shown here.</p>
        </>}
      </section>

      <div className="stack">{proof && (
        <section className="panel">
          <h2>Its newest loads</h2>
          {proof.loads.length === 0 ? <p>No load in the last two days.</p> : (
            <table>
              <thead><tr><th>Transaction</th><th>Limits checked</th><th className="num">Amount</th></tr></thead>
              <tbody>{proof.loads.map((l) => (
                <tr key={l.to}><td>{l.signature && CLUSTER ? <Out href={explorer("tx", l.signature)}>{when(l.when)}</Out> : when(l.when)}</td><td>Seat {l.path.join(", then ")}<small>paid to <Address at={l.to} /></small></td><td className="num">{dollars(l.amount)}{l.returned > 0n && <small>{dollars(l.returned)} returned</small>}</td></tr>
              ))}</tbody>
            </table>
          )}
          <p className="muted">Up to ten, from the last two days.</p>
        </section>
      )}

      <section className="panel">
        <h2>The program that checks the limits</h2>
        <dl className="price">
          <dt>Address</dt><dd><Address at={NENOS_PROGRAM_ADDRESS} /></dd>
          <dt>Who can change it</dt><dd>{code ? (code.upgrader ? <Address at={code.upgrader} /> : "Nobody") : "Not known"}</dd>
        </dl>
        <p>SHA-256 of its code, read from Solana:</p>
        <p className="key">{code?.hash ?? "Solana did not answer in time."}</p>
        <p>To get the same number without us:</p>
        <p className="key">solana program dump -u devnet {NENOS_PROGRAM_ADDRESS} nenos.so && shasum -a 256 nenos.so</p>
        <p className="muted">{code?.upgrader && "The key above can replace this program, and the number would then change. "}To compare it with the source, build it as the <Out href="https://github.com/charlesms1246/nenos">README</Out> says and take the number of target/deploy/nenos.so. Other versions of the tools can give another number.</p>
      </section></div></div>

      <div className="evidence">{EVIDENCE.map((group) => (
        <section className="panel" key={group.title}>
          <h2>{group.title}</h2>
          <p className="muted">{group.about}</p>
          <ul className="plain">{group.claims.map((c) => (
            <li key={c.says}><h3>{c.says}</h3><p>{c.shown}</p><p className="row">{c.links.map(([name, href]) => <Out key={href} href={href}>{name}</Out>)}</p></li>
          ))}</ul>
        </section>
      ))}</div>

      <section className="panel">
        <h2>What none of this shows</h2>
        <ul>
          <li>Solana cannot tell Vibed's payment address from anybody else's. It only checks how much leaves, and who signed.</li>
          <li>We do not control what a card buys, and cannot block a shop or a kind of purchase.</li>
          <li>We cannot pull money back off a card.</li>
        </ul>
        <h3>Never tried</h3>
        <ul>
          <li>A real card from Vibed, or real money. In this version both are switched off.</li>
          <li>An audit by somebody outside.</li>
          <li>A wallet app such as Phantom or Solflare. Our tests sign with keys of their own.</li>
          <li>Messages that Vibed sends to our service by itself, and one-time codes from Vibed. Its sandbox gave us neither.</li>
        </ul>
      </section>
    </Shell>
  );
}
