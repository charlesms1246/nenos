"use client";
import { useEffect, useRef } from "react";

/** One pixel is this many dollars of a monthly limit. */
const PIXEL = 26;
/** Limits and first loads as in the trial company. `x` and `y` are shares of the picture. */
const SEATS = [
  { title: "WHOLE COMPANY", up: -1, limit: 1560, used: 587, x: 0.5, y: 0.2, wide: 12 },
  { title: "SALES LEAD", up: 0, limit: 600, used: 317, x: 0.27, y: 0.47, wide: 6 },
  { title: "SALES REP", up: 1, limit: 312, used: 57, x: 0.14, y: 0.76, wide: 6 },
  { title: "CONTRACTOR", up: 1, limit: 600, used: 84, x: 0.39, y: 0.76, wide: 6 },
  { title: "ENGINEERING", up: 0, limit: 700, used: 207, x: 0.74, y: 0.47, wide: 6 },
  { title: "BACKEND", up: 4, limit: 312, used: 207, x: 0.62, y: 0.76, wide: 6 },
  { title: "TESTING", up: 4, limit: 156, used: 0, x: 0.87, y: 0.76, wide: 6 },
];
/** Who asks for how much, over and over. Backend's third one does not fit. */
const ASKS: [number, number][] = [[2, 78], [5, 52], [3, 104], [6, 52], [5, 104], [2, 52]];
const INK = "#171a18", GREEN = "#1fc27e", DIM = "#2b332f", PAPER = "#eef0ec", STOP = "#ff7a1a";

/** A company's money as pixels: solid is loaded, dotted is still free. A request climbs past every limit, and only then does money come down. */
export function Field() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!, g = canvas.getContext("2d")!;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const mono = getComputedStyle(canvas).fontFamily;
    let cell = 14, w = 0, h = 0, seen = true, frame = 0, last = 0;
    let used = SEATS.map((s) => s.used), turn = 0, since = 0;
    let dots: CanvasPattern;
    const chain = (id: number): number[] => (id < 0 ? [] : [id, ...chain(SEATS[id].up)]);
    const box = (id: number) => {
      const s = SEATS[id], n = Math.round(s.limit / PIXEL), high = Math.ceil(n / s.wide);
      return { n, high, left: Math.round((s.x * w) / cell - s.wide / 2), top: Math.round((s.y * h) / cell - high / 2), mid: Math.round((s.x * w) / cell) };
    };
    /** The cells of the line from a seat up to the one above. */
    const line = (id: number) => {
      const a = box(id), b = box(SEATS[id].up), cells: [number, number][] = [];
      const from = a.top - 1, to = b.top + b.high + 3, bend = Math.round((from + to) / 2);
      for (let y = from; y >= bend; y--) cells.push([a.mid, y]);
      for (let x = a.mid; x !== b.mid; x += Math.sign(b.mid - a.mid)) cells.push([x, bend]);
      for (let y = bend; y >= to; y--) cells.push([b.mid, y]);
      return cells;
    };
    const put = (x: number, y: number, colour: string | CanvasPattern) => { g.fillStyle = colour; g.fillRect(x * cell, y * cell, cell - 1, cell - 1); };

    function size() {
      const scale = Math.min(devicePixelRatio || 1, 2);
      w = canvas.clientWidth; h = canvas.clientHeight; cell = w < 560 ? 9 : 14;
      canvas.width = w * scale; canvas.height = h * scale;
      g.setTransform(scale, 0, 0, scale, 0, 0);
      const tile = document.createElement("canvas"); tile.width = tile.height = 4;
      const t = tile.getContext("2d")!; t.fillStyle = GREEN; t.fillRect(0, 0, 2, 2); t.fillRect(2, 2, 2, 2);
      dots = g.createPattern(tile, "repeat")!;
      draw(performance.now());
    }
    function draw(now: number) {
      g.fillStyle = INK; g.fillRect(0, 0, w, h);
      // Slow weather behind the company.
      const t = still ? 0 : now / 9000;
      for (let y = 0; y * cell < h; y++) for (let x = 0; x * cell < w; x++) {
        const v = Math.sin(x * 0.19 + t * 2) + Math.sin(y * 0.27 - t * 1.4) + Math.sin((x + y) * 0.11 + t);
        if (v > 1.55) put(x, y, "#1d2320");
      }
      const [seat, amount] = ASKS[turn], path = chain(seat);
      const stop = path.findIndex((id) => used[id] + amount > SEATS[id].limit);
      // One step per cell: up through every line, then down again if nothing said no.
      const up = path.slice(0, -1).flatMap((id) => line(id).map((c) => ({ c, id })));
      const reach = stop < 0 ? up.length : up.findIndex((s) => s.id === path[stop]);
      const step = still ? -1 : Math.floor((now - since) / 38);
      for (let id = 1; id < SEATS.length; id++) for (const [x, y] of line(id)) put(x, y, DIM);
      const goes = stop < 0 ? up.length : Math.max(reach, 0);
      if (step >= 0) for (let i = 0; i < 6; i++) {
        const down = step > goes + 8;
        if (down && stop >= 0) break;
        const at = down ? up.length - 1 - (step - goes - 9) + i : step - i;
        const s = down ? up[at] : at < goes ? up[at] : undefined;
        if (s) put(s.c[0], s.c[1], down ? GREEN : PAPER);
      }
      const refusing = stop >= 0 && step >= goes && step < goes + 34;
      for (const [id, s] of SEATS.entries()) {
        const b = box(id), full = Math.round(used[id] / PIXEL), no = refusing && id === path[stop];
        for (let i = 0; i < b.n; i++) put(b.left + (i % s.wide), b.top + Math.floor(i / s.wide), no ? STOP : i < full ? GREEN : dots);
        const y = (b.top + b.high) * cell + 14;
        g.font = `500 ${cell < 12 ? 10 : 12}px ${mono}`; g.textAlign = "left";
        g.fillStyle = PAPER; g.fillText(cell < 12 && id === 0 ? "COMPANY" : s.title, b.left * cell, y);
        g.fillStyle = no ? STOP : "#9aa8a1"; g.fillText(no ? `$${amount} IS TOO MUCH` : `$${s.limit - used[id]} FREE`, b.left * cell, y + (cell < 12 ? 13 : 16));
      }
      const end = stop < 0 ? goes * 2 + 16 : goes + 50;
      if (step > end) {
        if (stop < 0) used = used.map((u, id) => (path.includes(id) ? u + amount : u));
        turn = (turn + 1) % ASKS.length; since = now + 500;
        if (turn === 0) used = SEATS.map((s) => s.used); // a new month
      }
    }
    function run(now: number) {
      frame = requestAnimationFrame(run);
      if (seen && now - last > 33) { last = now; draw(now); }
    }
    since = performance.now() + 600;
    size();
    const watch = new ResizeObserver(size); watch.observe(canvas);
    const sight = new IntersectionObserver(([e]) => { seen = e.isIntersecting; }); sight.observe(canvas);
    void document.fonts.ready.then(() => draw(performance.now()));
    if (!still) frame = requestAnimationFrame(run);
    return () => { cancelAnimationFrame(frame); watch.disconnect(); sight.disconnect(); };
  }, []);
  return <canvas ref={ref} className="field" role="img" aria-label="An example company. Its budget branches out into two teams and four seats. Each request climbs past every limit above it. If one limit is too small, nothing moves." />;
}
