"use client";
import { useEffect, useRef } from "react";

const CREW = [["Sam", "#0a7a4b"], ["Maya", "#171a18"], ["Dario", "#b34700"]];

/** The people of the trial company, as named pointers. They go to what has just come into view. Decoration only. */
export function Crew() {
  const all = useRef<(HTMLDivElement | null)[]>([]);
  useEffect(() => {
    if (!matchMedia("(min-width: 1001px) and (prefers-reduced-motion: no-preference)").matches) return;
    const places = CREW.map((_, i) => [-80, innerHeight * (0.3 + i * 0.2)]), seen = new Set<Element>();
    let turn = 0;
    const go = () => {
      const near = [...seen];
      if (near.length === 0) return;
      const i = turn++ % CREW.length, box = near[turn % near.length].getBoundingClientRect();
      // The lower right corner, where no text is.
      const to = [box.right - 76 - (turn % 3) * 30, Math.min(box.bottom - 30, innerHeight - 90)];
      all.current[i]!.style.opacity = "1";
      all.current[i]!.animate([{ transform: `translate(${places[i][0]}px, ${places[i][1]}px)` }, { transform: `translate(${to[0]}px, ${to[1]}px)` }], { duration: 900, easing: "cubic-bezier(.3, 0, .1, 1)", fill: "forwards" });
      places[i] = to;
    };
    const sight = new IntersectionObserver((list) => { for (const e of list) if (e.isIntersecting) seen.add(e.target); else seen.delete(e.target); }, { threshold: 0.6 });
    for (const e of document.querySelectorAll(".tile, .scrap")) sight.observe(e);
    // What they point at moves away under them, and text may take its place.
    const away = () => { for (const e of all.current) if (e) e.style.opacity = "0"; };
    addEventListener("scroll", away, { passive: true });
    const timer = setInterval(go, 900);
    return () => { removeEventListener("scroll", away); clearInterval(timer); sight.disconnect(); };
  }, []);
  return <div aria-hidden="true">{CREW.map(([name, hue], i) => (
    <div key={name} ref={(e) => { all.current[i] = e; }} className="crew" style={{ "--hue": hue, transform: "translate(-90px, 0)" } as React.CSSProperties}><svg width="18" height="20" viewBox="0 0 18 20"><path d="M2 2l14 7-6 2-3 7z" /></svg><span>{name}</span></div>
  ))}</div>;
}
