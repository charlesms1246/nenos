import type { Metadata } from "next";
import Link from "next/link";
import { Crew } from "../../components/crew.tsx";
import { Shell } from "../../components/shell.tsx";

export const metadata: Metadata = { title: "How it works" };

const STEPS: [string, string, React.ReactNode][] = [
  ["Put USDC in one account", "The company has a single account on Solana. The owner can take it out again with their own wallet, without us.",
    <><span>Company account<b>$1,013</b></span><span>Owner<b>your wallet</b></span></>],
  ["Give each person a seat", "A seat has a monthly limit and sits below another seat. The person in it gets their own virtual card.",
    <><span>Sam, sales rep<b>$312 a month</b></span><span>Below<b>Maya, sales lead</b></span><span>Signs alone up to<b>$60</b></span></>],
  ["Ask for an amount", "Sam types what they need and sees the full price, with every fee, before signing.",
    <><span>On the card<b>$50.00</b></span><span>Who has to sign<b>Sam</b></span><span className="go">Sign and load</span></>],
  ["Every limit above is checked", "A Solana program looks at Sam's limit, the sales lead's and the company's, all at once. If one is too low, nothing moves.",
    <><span className="ok">Sales rep, $255 left</span><span className="ok">Sales lead, $283 left</span><span className="ok">Whole company, $973 left</span></>],
  ["The money is on the card", "USDC leaves the company account for this one load, and the virtual card can be used online.",
    <><span>Sam's virtual card<b>+$50.00</b></span><div className="meter"><i style={{ width: "34%" }} /></div><span>Left this month<b>$202</b></span></>],
];
const FIXES: [string, string, string][] = [
  ["A shared card number", "Everyone uses one card, and nobody knows who bought what.", "Each person has their own card, with their own limit."],
  ["Money parked everywhere", "Every team needs its own funded wallet.", "The money stays in one account until the moment a card is loaded."],
  ["Limits that only add up on paper", "Five people under one budget can together spend more than it.", "A load counts against every limit above the person."],
  ["A manager leaves", "Their budget and their team's cards stop with them.", "The limit belongs to the seat. The team carries on, and the next person takes the same seat."],
];
const MORE: [string, string][] = [
  ["The right person signs", "A larger load goes to the first person above who may sign for that much."],
  ["A last day", "A contractor's time can end by itself on a date."],
  ["Invite links", "Send a link for an empty seat. You still check the wallet and sign."],
  ["Notes and categories", "Say what a purchase was for, and download it all as a file."],
  ["Payments that repeat", "Likely subscriptions are listed, also when someone leaves."],
  ["Employee ID check", "See if someone holds a seat in a company right now."],
];

export default function HowItWorks() {
  return (
    <Shell>
      <div className="lead"><h1>From one account to a card for each person</h1><p>Five steps, from the company's USDC to a virtual card that works online.</p></div>
      <ol className="path">{STEPS.map(([what, how, scrap]) => <li key={what}><div><h3>{what}</h3><p>{how}</p></div><div className="scrap">{scrap}</div></li>)}</ol>
      <section className="part"><h2>What it fixes</h2><div className="tiles">{FIXES.map(([what, before, after]) => <div className="tile half" key={what}><h3>{what}</h3><p className="muted">{before}</p><p>{after}</p></div>)}</div></section>
      <section className="part"><h2>And more</h2><div className="tiles">{MORE.map(([what, how]) => <div className="tile" key={what}><h3>{what}</h3><p>{how}</p></div>)}</div></section>
      <section className="part"><h2>Try it yourself</h2><Link className="button primary big" href="/get-started">Get started</Link></section>
      <Crew />
    </Shell>
  );
}
