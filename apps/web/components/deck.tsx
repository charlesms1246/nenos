"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { flood } from "./wipe.tsx";

const SLIDES: { title: string; line: string; points?: [string, string][] }[] = [
  { title: "One company account. A card for everyone.", line: "Nenos gives each person in a company a virtual card, loaded from one USDC account on Solana." },
  { title: "Company money is hard to hand out", line: "Today a company that holds USDC often picks one of these.", points: [["Share one card", "Nobody knows who bought what."], ["Fund many wallets", "Money sits everywhere, and someone has to refill it."], ["Ask finance each time", "People wait for every small purchase."]] },
  { title: "Budgets that branch", line: "The money stays in one account. Limits branch out from it, like the company does.", points: [["Whole company", "$1,560 a month"], ["Sales lead", "$600 of it"], ["Sales rep", "$312 of that"]] },
  { title: "Every limit above has to agree", line: "Before a dollar leaves, a Solana program checks the person's limit and each one above it. One no, and nothing moves." },
  { title: "The right person signs", line: "Small loads need nobody else. A larger one goes to the first person above who may sign for that much." },
  { title: "People change. The seat stays.", line: "The limit belongs to the seat. When someone leaves, their card is frozen, the team carries on, and the next person takes the same seat." },
  { title: "Why Solana, why Vibed", line: "Each does the part that it is good at.", points: [["Solana", "Checks the limits in the same step that moves the USDC."], ["Vibed", "Turns USDC into a virtual card that works online."], ["Nenos", "Connects the two to the way a company is built."]] },
  { title: "It runs today", line: "The program is on Solana devnet, and anyone can play a whole company with test money." },
];

export function Deck() {
  const [at, setAt] = useState(0);
  const canvas = useRef<HTMLCanvasElement>(null), now = useRef(0), stop = useRef(() => {}), from = useRef(0);
  function go(to: number) {
    if (to < 0 || to >= SLIDES.length || to === now.current) return;
    now.current = to;
    stop.current();
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return setAt(to);
    stop.current = flood(canvas.current!, () => { setAt(now.current); return true; });
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === "ArrowRight" || e.key === "PageDown") go(now.current + 1);
      else if (e.key === "ArrowLeft" || e.key === "PageUp") go(now.current - 1);
      else return;
      e.preventDefault();
    };
    addEventListener("keydown", key);
    return () => { removeEventListener("keydown", key); stop.current(); };
  }, []);
  const slide = SLIDES[at];
  return (
    <section aria-label="Pitch" onTouchStart={(e) => { from.current = e.touches[0].clientX; }} onTouchEnd={(e) => { const moved = e.changedTouches[0].clientX - from.current; if (Math.abs(moved) > 60) go(now.current + (moved < 0 ? 1 : -1)); }}>
      <div className="along" aria-hidden="true"><i style={{ width: `${((at + 1) / SLIDES.length) * 100}%` }} /></div>
      <div className="deck" key={at} aria-live="polite">
        <h1>{slide.title}</h1><p>{slide.line}</p>
        {slide.points && <div className="tiles">{slide.points.map(([what, how], i) => <div className={`tile ${i ? "" : "dark"}`} key={what} style={{ "--i": i } as React.CSSProperties}><h3>{what}</h3><p>{how}</p></div>)}</div>}
        {at === SLIDES.length - 1 && <div className="row"><Link className="button primary big" href="/get-started">Get started</Link></div>}
      </div>
      <div className="slide-keys"><button className="button" disabled={at === 0} onClick={() => go(at - 1)}>Back</button><span>{at + 1} of {SLIDES.length}</span><button className="button" disabled={at === SLIDES.length - 1} onClick={() => go(at + 1)}>Next</button></div>
      <canvas ref={canvas} className="wipe" width={0} height={0} aria-hidden="true" />
    </section>
  );
}
