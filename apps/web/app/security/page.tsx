import type { Metadata } from "next";
import Link from "next/link";
import { Crew } from "../../components/crew.tsx";
import { Shell } from "../../components/shell.tsx";
import { EVIDENCE } from "../../lib/proof.ts";

export const metadata: Metadata = { title: "Security" };

const KEYS: [string, string, string][] = [
  ["The owner's wallet", "the owner", "Take the money out, change the whole company's limit"],
  ["A person's wallet", "each person", "Sign loads inside their limit, and for people below them"],
  ["Our Solana key", "the card service", "Add its signature to a load. It cannot load by itself"],
  ["The program's upgrade key", "us, while this is a demo", "Replace the Solana program, and with it the rules"],
  ["The Vibed key", "the card service", "Order, freeze and read cards"],
  ["This website", "nobody", "It has no key that moves money"],
];
const HOLDS: [string, string][] = [
  ["Limits live on Solana", "A program checks them, not our database. Changing our records does not change a limit."],
  ["The owner can leave without us", "The owner takes everything out with their own wallet, also when our servers are off."],
  ["Card details stay with the holder", "They are shown after a new signature each time, and we do not store them."],
  ["Nothing is tried twice by itself", "A load that fails is not repeated. A limit comes back only together with the money."],
  ["Cards can be frozen", "People freeze their own card, managers any card below them. Removing someone freezes theirs."],
  ["A second pair of eyes", "A separate alarm compares every payment on Solana with the card records."],
];

export default function Security() {
  return (
    <Shell>
      <div className="lead"><h1>Every limit is checked on Solana</h1><p>Every load needs a person's signature and has to fit every limit above that person.</p></div>
      <div className="tiles">
        <div className="tile lit"><p className="stat">0</p><p>keys on this website that move money</p></div>
        <div className="tile"><p className="stat">8</p><p>levels of limits checked in one load</p></div>
        <div className="tile dark"><p className="stat">1</p><p>account on Solana for all of the company's USDC</p></div>
      </div>
      <section className="part"><h2>Who holds which key</h2><div className="tile full"><table><thead><tr><th>Key</th><th>Held by</th><th>What it can do</th></tr></thead><tbody>{KEYS.map(([key, by, can]) => <tr key={key}><td>{key}</td><td>{by}</td><td>{can}</td></tr>)}</tbody></table></div></section>
      <section className="part"><h2>What keeps it in check</h2><div className="tiles">{HOLDS.map(([what, how]) => <div className="tile" key={what}><h3>{what}</h3><p>{how}</p></div>)}</div></section>
      <section className="part"><h2>Seen on Solana devnet</h2><div className="tiles">{EVIDENCE[0].claims.map((c) => <div className="tile half" key={c.says}><h3>{c.says}</h3><p>{c.shown}</p><p className="row">{c.links.map(([name, href]) => <a key={href} href={href} target="_blank" rel="noreferrer">{name}</a>)}</p></div>)}</div>
        <p className="row"><Link className="button big" href="/proof">Check it yourself</Link></p></section>
      <Crew />
    </Shell>
  );
}
