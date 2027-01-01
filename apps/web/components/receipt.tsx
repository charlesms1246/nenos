"use client";
import { useEffect, useRef, useState } from "react";

/** The trial company as a visitor finds it. In dollars, with what is still free this month. */
const WHO = [
  { name: "Sam", title: "Sales rep", may: 60, chain: [["Sales rep", 312, 57], ["Sales lead", 600, 317], ["Whole company", 1560, 587]], above: [["Maya, sales lead", 250], ["Priya, finance lead", 500]] },
  { name: "Dario", title: "Contractor", may: 100, chain: [["Contractor", 600, 84], ["Sales lead", 600, 317], ["Whole company", 1560, 587]], above: [["Maya, sales lead", 250], ["Priya, finance lead", 500]] },
  { name: "Tomasz", title: "Backend engineer", may: 220, chain: [["Backend engineer", 312, 207], ["Engineering lead", 700, 207], ["Whole company", 1560, 587]], above: [["Ines, engineering lead", 300], ["Priya, finance lead", 500]] },
] as { name: string; title: string; may: number; chain: [string, number, number][]; above: [string, number][] }[];

/** A number whose digits roll to their place, first when it comes into view. */
function Roll({ value }: { value: number }) {
  const ref = useRef<HTMLSpanElement>(null), [away, setAway] = useState(false);
  useEffect(() => {
    const below = ref.current!.getBoundingClientRect().top > innerHeight;
    if (!below) return; // already on the screen: nothing may jump
    setAway(true);
    const sight = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setAway(false); sight.disconnect(); } }, { threshold: 0.6 });
    sight.observe(ref.current!);
    return () => sight.disconnect();
  }, []);
  return <span ref={ref} className="roll" aria-hidden="true">${[...String(value)].map((d, i, all) => <span key={all.length - i}><i style={{ transform: `translateY(-${away ? 0 : Number(d)}0%)` }}>{"0123456789".split("").map((n) => <b key={n}>{n}</b>)}</i></span>)}</span>;
}

/** Pick a person and an amount, and see what each limit says. An example: the real check runs on Solana. */
export function Receipt() {
  const [who, setWho] = useState(0);
  const [amount, setAmount] = useState(50);
  const p = WHO[who];
  const no = p.chain.find(([, limit, used]) => used + amount > limit);
  const signer = amount <= p.may ? p.name : p.above.find(([, may]) => amount <= may)?.[0];
  return (
    <div className="tryout">
      <div className="ask-for">
        <h2>Every limit above has to agree.</h2>
        <p>Pick someone and an amount. Solana checks their own limit and each one above it, all at once. If one says no, nothing moves.</p>
        <div className="tabs" role="group" aria-label="Who is asking">
          {WHO.map((o, i) => <button key={o.name} type="button" aria-pressed={i === who} onClick={() => setWho(i)}>{o.name}</button>)}
        </div>
        <label className="amount"><span className="unseen">Amount in dollars</span>
          <output className="num"><span className="unseen">${amount}</span><Roll value={amount} /></output>
          <input type="range" min={10} max={500} step={10} value={amount} onChange={(e) => setAmount(Number(e.target.value))} />
        </label>
      </div>
      <div className="slip" aria-live="polite">
        <p className="slip-head"><b>Northwind</b><span>This month</span></p>
        <dl>
          <dt>{p.name}, {p.title.toLowerCase()}</dt><dd>wants ${amount}</dd>
        </dl>
        <dl key={`${who}`} className="checks">
          {p.chain.map(([title, limit, used]) => {
            const ok = used + amount <= limit;
            return <div key={title} className={ok ? undefined : "no"}><dt>{title}, ${limit - used} free</dt><dd>{ok ? "yes" : "no"}</dd></div>;
          })}
        </dl>
        <dl><dt>Who has to sign</dt><dd>{no ? "nobody" : signer}</dd></dl>
        <p className={`verdict${no ? " no" : ""}`}><b>{no ? "Nothing moves" : `$${amount} goes to the card`}</b></p>
        <p className="small">An example. Card fees are left out.</p>
      </div>
    </div>
  );
}
