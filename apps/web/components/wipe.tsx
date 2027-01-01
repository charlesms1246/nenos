"use client";
import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";

const CELL = 24, IN = 260, OUT = 380;
/** Pages that people read. Between the screens they work in, nothing gets in the way. */
const read = (path: string) => /^\/(proof|check|start|how-it-works|security|get-started|pitch|terms|privacy)?(\/|$)/.test(path);

/** Pixels close over the canvas, and open again once `ready`, which gets the time gone by. Returns a way to stop. With `shut` they begin closed. */
export function flood(canvas: HTMLCanvasElement, ready: (gone: number) => boolean, shut = false) {
  const g = canvas.getContext("2d")!, began = performance.now() - (shut ? IN + 20 : 0), wide = Math.ceil(innerWidth / CELL), high = Math.ceil(innerHeight / CELL);
  let frame = 0, opens = 0;
  canvas.width = innerWidth; canvas.height = innerHeight;
  const order = Array.from({ length: wide * high }, (_, i) => {
    const x = i % wide, y = Math.floor(i / wide);
    const cloud = Math.sin(x * 0.17 + began) + Math.sin(y * 0.21 - began * 0.7) + Math.sin((x + y) * 0.11 + began * 1.3) + Math.sin((x - y * 1.6) * 0.07 - began);
    return 0.12 + 0.095 * (cloud + 4) + 0.12 * (Math.abs(Math.sin(i * 12.9898) * 43758.5453) % 1);
  });
  const step = (now: number) => {
    if (!opens && now - began > IN && ready(now - began)) opens = now;
    const closed = Math.min(1, (now - began) / IN), open = opens ? (now - opens) / OUT : 0;
    g.clearRect(0, 0, canvas.width, canvas.height);
    for (const [i, at] of order.entries()) if (at <= closed && at > open) {
      g.fillStyle = closed < 1 && closed - at < 0.14 || open > 0 && at - open < 0.1 ? "#1fc27e" : "#171a18"; // the edge is green
      g.fillRect((i % wide) * CELL, Math.floor(i / wide) * CELL, CELL, CELL);
    }
    if (open < 1) frame = requestAnimationFrame(step);
  };
  frame = requestAnimationFrame(step);
  return () => { cancelAnimationFrame(frame); g.clearRect(0, 0, canvas.width, canvas.height); };
}

/** Pixels close over the page on the way to another one, and open again when it is there. The change itself never waits for them. */
export function Wipe() {
  const ref = useRef<HTMLCanvasElement>(null), path = usePathname(), arrived = useRef(path);
  useEffect(() => { arrived.current = path; }, [path]);
  useEffect(() => {
    let stop = () => {};
    function leave(e: MouseEvent) {
      const a = (e.target as Element).closest?.("a");
      if (!a || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || a.target === "_blank" || a.hasAttribute("download") || a.origin !== location.origin) return;
      if (a.pathname === location.pathname || !(read(a.pathname) && read(location.pathname)) || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      const from = location.pathname;
      stop(); stop = flood(ref.current!, (gone) => arrived.current !== from || gone > 4000);
    }
    document.addEventListener("click", leave);
    return () => { document.removeEventListener("click", leave); stop(); };
  }, []);
  return <canvas ref={ref} className="wipe" width={0} height={0} aria-hidden="true" />;
}
