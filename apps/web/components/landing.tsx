import Link from "next/link";
import { Dissolve, Scatter } from "./dissolve.tsx";
import { Field } from "./field.tsx";
import { Receipt } from "./receipt.tsx";
import { TryIt } from "./try-it.tsx";

const DOES: [string, string][] = [
  ["One account, many budgets", "The company's USDC stays in one account. Teams and people get monthly limits that branch out from it, up to eight levels deep."],
  ["A virtual card for each person", "Everyone loads their own card, inside their limit. It works online, and standard cards can be added to a phone wallet."],
  ["The right person signs", "Small loads need nobody else. A larger one goes to the first person above who may sign for that much."],
  ["Limits belong to the seat", "People join, move and leave, or stay until a set date. The seat keeps its limit, its number and what was loaded this month, so the team carries on."],
  ["You see what is at risk", "One figure adds up what is on cards and what can still leave the account this month. People can freeze their own card, and managers any card below them."],
  ["You can leave without us", "The owner takes the money out with their own wallet, straight from Solana. Our website is not needed for that, and cannot do it."],
];

/** The front page of the public trial. */
export function Landing() {
  return (
    <div className="front">
      <section className="hero"><div className="stage">
        <div className="pitch">
          <h1><span>One company account.</span> <span>A card for everyone.</span></h1>
          <p>Budgets branch out from one USDC account on Solana. Before a dollar leaves, every limit above that person's virtual card is checked.</p>
          <TryIt />
        </div>
        <div className="sky"><Field /></div>
      </div></section>
      <Dissolve to="paper" />

      <section className="band"><Receipt /></section>

      <section className="band looks">
        <h2>The whole company on one page.</h2>
        <p>Everyone sees the seats, the limits and what is left. Each person has a page for their own virtual card.</p>
        <div className="shots">
          <figure><div className="shot"><Scatter /><img src="/company.png" alt="The company page: seven seats as a tree, each with a bar for its limit and what was loaded, and the total at risk." loading="lazy" /></div><figcaption>Seats, limits and what is at risk</figcaption></figure>
          <figure><div className="shot phone"><Scatter /><img src="/card.png" alt="A person's page on a phone, with their virtual card, its balance and buttons to show its details or freeze it." loading="lazy" /></div><figcaption>One person's card</figcaption></figure>
        </div>
      </section>

      <Dissolve to="ink" />
      <section className="band ink does">
        <h2>Built for the way a company spends.</h2>
        <ul>{DOES.map(([what, how]) => <li key={what}><h3>{what}</h3><p>{how}</p></li>)}</ul>
      </section>
      <Dissolve to="paper" />

      <section className="band next">
        <h2>Play a company in a minute.</h2>
        <p>Load a card, approve a larger load and replace a manager, with test money on Solana.</p>
        <div className="row"><Link className="button primary big" href="/get-started">Get started</Link><Link className="button big" href="/how-it-works">See how it works</Link></div>
      </section>
    </div>
  );
}
