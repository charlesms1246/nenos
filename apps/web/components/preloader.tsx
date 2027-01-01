"use client";
import { useEffect, useRef, useState } from "react";
import { Mark } from "./mark.tsx";
import { flood } from "./wipe.tsx";

/** Long enough to see the logo build, counted from when the page was asked for. Nobody waits longer than MOST for a font. */
const LEAST = 1000, MOST = 2500;

/** Covers the first page until it can be used, then opens in pixels. Without scripts the styles take it away. */
export function Preloader() {
  const [there, setThere] = useState(true);
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return setThere(false);
    let stop = () => {};
    const wait = (until: number) => new Promise((done) => setTimeout(done, until - performance.now()));
    // Someone who uses the keys must see where they are.
    const key = new Promise((done) => addEventListener("keydown", done, { once: true }));
    void Promise.race([key, Promise.all([wait(LEAST), Promise.race([document.fonts.ready, wait(MOST)])])]).then(() => {
      if (!canvas.current) return;
      stop = flood(canvas.current, () => true, true);
      requestAnimationFrame(() => setThere(false)); // the pixels are there by now, and let clicks through
    });
    return () => stop();
  }, []);
  return <>
    {there && <div className="preloader" role="status" aria-label="Loading Nenos"><Mark /><div className="along"><i /></div></div>}
    <canvas ref={canvas} className="wipe parting" width={0} height={0} aria-hidden="true" />
  </>;
}
