"use client";
import { useEffect, useRef, useState } from "react";

/** The trial company, in whole dollars for a month. Seat 0 is the company; `x` and `y` are shares of the picture. */
const SEATS = [
  { name: "Company account", role: "Whole company", up: -1, limit: 1560, used: 587, card: 0, x: 0.5, y: 0.2 },
  { name: "Maya", role: "Sales lead", up: 0, limit: 600, used: 317, card: 64, x: 0.27, y: 0.48 },
  { name: "Ines", role: "Engineering lead", up: 0, limit: 700, used: 207, card: 31, x: 0.76, y: 0.48 },
  { name: "Sam", role: "Sales rep", up: 1, limit: 312, used: 57, card: 22, x: 0.17, y: 0.78 },
  { name: "Dario", role: "Contractor", up: 1, limit: 600, used: 84, card: 40, x: 0.47, y: 0.78 },
  { name: "Tomasz", role: "Backend engineer", up: 2, limit: 312, used: 207, card: 18, x: 0.8, y: 0.78 },
];
/** Who asks for how much, over and over. Dario's fits Dario's own limit, and not the one above. */
const ASKS: [number, number][] = [[3, 50], [4, 300], [5, 60]];
const INK = "#171a18", GREEN = "#1fc27e", DIM = "#39433e", PAPER = "#eef0ec", STEP = 1000, END = 3200;
const START = SEATS.map(({ used, card }) => ({ used, card }));
const pathOf = (id: number): number[] => (id < 0 ? [] : [id, ...pathOf(SEATS[id].up)]);
/** What a seat can still load: the lowest figure from its own limit up to the company's. */
const leftOf = (now: typeof START, id: number) => Math.min(...pathOf(id).map((i) => SEATS[i].limit - now[i].used));

/** When the first screen stays in place while the company spreads out. The styles ask the same. */
const PINNED = "(min-width: 1001px) and (prefers-reduced-motion: no-preference)";
const noise = (n: number) => Math.abs(Math.sin(n * 12.9898) * 43758.5453) % 1;
const clamp = (n: number) => Math.min(1, Math.max(0, n));

/** One account, a virtual card for each person, and a request that has to pass every limit above it. */
export function Field() {
  const ref = useRef<HTMLCanvasElement>(null), seats = useRef<(HTMLDivElement | null)[]>([]);
  const [now, setNow] = useState(START);
  /** `at`: 0 asks, then one for each limit on the way up, then the end. -1 before anyone asks. */
  const [scene, setScene] = useState({ turn: 0, at: -1 });
  const [seat, amount] = ASKS[scene.turn], path = pathOf(seat);
  const stop = path.findIndex((id) => now[id].used + amount > SEATS[id].limit), last = stop < 0 ? path.length : stop + 1;
  const live = useRef({ scene, path, last, since: 0 });
  live.current = { ...live.current, scene, path, last };
  const paid = stop < 0 && scene.at > path.length;

  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    live.current.since = performance.now();
    const over = scene.at > last;
    const next = setTimeout(() => {
      if (!over) return setScene({ ...scene, at: scene.at + 1 });
      const turn = (scene.turn + 1) % ASKS.length;
      if (turn === 0) setNow(START); // a new month
      else setNow(shown);
      setScene({ turn, at: 0 });
    }, scene.at < 0 ? 2100 : over ? END : STEP);
    return () => clearTimeout(next);
  }, [scene]);

  useEffect(() => {
    const canvas = ref.current!, g = canvas.getContext("2d")!;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const hero = canvas.closest<HTMLElement>(".hero")!, born = performance.now();
    let cell = 14, w = 0, h = 0, seen = true, frame = 0, drawn = 0;
    /** `from` and `wide`: the part of the picture that the company takes. `p`: how far the visitor has scrolled through the scene. */
    let pinned = false, p = -1, from = 0, wide = 0;
    /** The cells of the line from a seat up to the one above. */
    const line = (id: number) => {
      const a = seats.current[id]!, b = seats.current[SEATS[id].up]!, cells: [number, number][] = [];
      const mid = (i: number) => Math.round((from + SEATS[i].x * wide) / cell);
      // Each one stands centred on its place.
      const top = a.offsetTop - a.offsetHeight / 2, foot = b.offsetTop + b.offsetHeight / 2 + 6;
      const start = Math.floor(top / cell) - 1, end = Math.ceil(foot / cell), bend = Math.round((foot + top) / 2 / cell);
      for (let y = start; y >= bend; y--) cells.push([mid(id), y]);
      for (let x = mid(id); x !== mid(SEATS[id].up); x += Math.sign(mid(SEATS[id].up) - mid(id))) cells.push([x, bend]);
      for (let y = bend; y >= end; y--) cells.push([mid(SEATS[id].up), y]);
      return cells;
    };
    const put = (x: number, y: number, colour: string) => { g.fillStyle = colour; g.fillRect(x * cell, y * cell, cell - 1, cell - 1); };

    function size() {
      if (!seats.current[0]) return; // the page is being left
      const scale = Math.min(devicePixelRatio || 1, 2);
      w = canvas.clientWidth; h = canvas.clientHeight; cell = w < 560 ? 7 : 10; pinned = matchMedia(PINNED).matches; p = -1; scrolled();
      canvas.width = w * scale; canvas.height = h * scale;
      g.setTransform(scale, 0, 0, scale, 0, 0);
      draw(performance.now());
    }
    function scrolled() {
      const old = p;
      p = pinned ? clamp(-hero.getBoundingClientRect().top / ((hero.offsetHeight - innerHeight) * 0.8)) : 0;
      if (p === old) return false;
      from = pinned ? (w / 2) * (1 - p) + w * 0.06 * p : 0; wide = pinned ? (w / 2) * (1 - p) + w * 0.88 * p : w;
      hero.style.setProperty("--p", String(p)); hero.classList.toggle("covered", p > 0.85);
      for (const [id, s] of SEATS.entries()) { seats.current[id]!.style.left = `${from + s.x * wide}px`; seats.current[id]!.style.top = `${s.y * 100}%`; }
      return true;
    }
    /** The dark part eats its way to the left, row by row. */
    function ground() {
      g.clearRect(0, 0, w, h); g.fillStyle = INK;
      if (!pinned || p === 0) return g.fillRect(pinned ? w / 2 : 0, 0, w, h);
      const rough = clamp(p * 5) * 12;
      for (let y = 0; y * cell < h; y++) {
        const x = Math.round(((w / 2) * (1 - p * 1.35)) / cell - rough * ((Math.sin(y * 0.21 + 1) + 1) / 2 + noise(y) * 0.5) + rough * 0.6);
        g.fillRect(x * cell, y * cell, w - x * cell, cell);
        for (let i = 1; i < 5; i++) if (noise(y * 7 + i) > 0.5 + i * 0.1) g.fillRect((x - i - 1) * cell, y * cell, cell, cell);
      }
    }
    function draw(time: number) {
      const age = still ? Infinity : time - born;
      ground();
      const left = pinned ? (p === 0 ? w / 2 / cell : -1) : 0;
      // Slow weather behind the company.
      const t = still ? 0 : time / 9000;
      for (let y = 0; y * cell < h; y++) for (let x = Math.ceil(left); x * cell < w; x++) {
        if (p > 0 && p < 0.8 && x * cell < from) continue;
        const v = Math.sin(x * 0.14 + t * 2) + Math.sin(y * 0.19 - t * 1.4) + Math.sin((x + y) * 0.08 + t);
        if (v > 3 - 1.3 * clamp(age / 1600)) put(x, y, "#1b201d");
      }
      const { scene, path, last, since } = live.current, gone = time - since;
      for (let id = 1; id < SEATS.length; id++) {
        const cells = line(id), shown = Math.ceil(cells.length * clamp((age - 320 * (pathOf(id).length - 1)) / 360)); // down from the one above
        for (const [x, y] of cells.slice(cells.length - shown)) put(x, y, DIM);
      }
      if (still || scene.at < 1) return;
      const light = (cells: [number, number][], part: number, colour: string) => { const head = Math.floor(part * (cells.length + 6)); for (const [x, y] of cells.slice(Math.max(0, head - 6), head)) put(x, y, colour); };
      if (scene.at < last) light(line(path[scene.at - 1]), gone / (STEP * 0.9), PAPER); // on to the next limit
      else if (scene.at > path.length) light(path.slice(0, -1).flatMap(line).reverse(), gone / 1100, GREEN); // the money comes down
    }
    function run(time: number) {
      frame = requestAnimationFrame(run);
      if (seats.current[0] && seen && (scrolled() || time - drawn > 33)) { drawn = time; draw(time); }
    }
    size();
    const watch = new ResizeObserver(size); watch.observe(canvas);
    const sight = new IntersectionObserver(([e]) => { seen = e.isIntersecting; }); sight.observe(canvas);
    if (!still) frame = requestAnimationFrame(run);
    return () => { cancelAnimationFrame(frame); watch.disconnect(); sight.disconnect(); };
  }, []);

  const shown = paid ? now.map((s, id) => ({ used: s.used + (path.includes(id) ? amount : 0), card: s.card + (id === seat ? amount : 0) })) : now;
  const who = SEATS[seat].name, above = stop < 0 ? null : SEATS[path[stop]];
  const says = scene.at < 0 ? "Each person loads their own card from one account"
    : scene.at === 0 ? `${who} asks for $${amount}`
    : paid ? `Every limit said yes. $${amount} goes to ${who}'s card`
    : scene.at > last - 1 && above ? `${above.role} has $${above.limit - now[path[stop]].used} left. Nothing moves`
    : `${SEATS[path[scene.at - 1]]?.role ?? "Whole company"}: enough left`;
  return (
    <div className="company" role="img" aria-label="An example company. One account at the top, and below it five people with a virtual card each. A request for money has to fit the person's own limit and every limit above it. If one is too small, nothing moves.">
      <canvas ref={ref} className="field" />
      <div aria-hidden="true">
        {SEATS.map((s, id) => {
          const turn = path.indexOf(id), passed = scene.at > 0 && turn >= 0 && turn < scene.at;
          const state = !passed ? (scene.at >= 0 && id === seat ? "asks" : "") : turn === stop ? "no" : "yes";
          const { used, card } = shown[id], left = leftOf(shown, id);
          return (
            <div key={s.name} ref={(e) => { seats.current[id] = e; }} className={`holder ${id ? "" : "purse"} ${state}`} style={{ left: `${s.x * 100}%`, top: `${s.y * 100}%`, animationDelay: `${0.15 + 0.32 * (pathOf(id).length - 1) + id * 0.05}s` }}>
              {id === seat && scene.at >= 0 && <span className="wants">{paid ? `+$${amount}` : `$${amount}?`}</span>}
              <div className="mini"><b>{s.name}</b>{id ? <><small>{s.role}</small><span>${card}<i>on card</i></span></> : <span>USDC<i>on Solana</i></span>}</div>
              <div className="meter"><i style={{ width: `${(used / s.limit) * 100}%` }} /></div>
              <p>${left} left<i> this month</i></p>
            </div>
          );
        })}
      </div>
      <p className="says" aria-hidden="true" key={says}>{says}</p>
    </div>
  );
}
