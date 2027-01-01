/** The edge between two sections: pixels of the next colour rising into this one. The same on every visit. */
const ROWS = 6, COLUMNS = 160;
/** What is solid from the start, then three groups that fly in while the edge crosses the screen. */
const PATHS = [0, 1, 2, 3].map((group) => Array.from({ length: ROWS * COLUMNS }, (_, i) => {
  const x = i % COLUMNS, y = Math.floor(i / COLUMNS);
  const wave = (Math.sin(x * 0.13) + Math.sin(x * 0.041 + 2) + 2) / 4, noise = Math.abs(Math.sin(i * 12.9898) * 43758.5453) % 1;
  const deep = (y + 1) / ROWS - wave * 0.75 - noise * 0.45;
  return deep > 0 && group === (deep > 0.34 ? 0 : 1 + (i % 3)) ? `M${x} ${y}h1.05v1.05h-1.05z` : "";
}).join(""));
/** Pixels scattered behind a picture, thinning out to one side. */
const SCATTER = Array.from({ length: 48 * 32 }, (_, i) => {
  const x = i % 48, y = Math.floor(i / 48), noise = Math.abs(Math.sin(i * 78.233) * 43758.5453) % 1;
  return Math.sin(x * 0.21 + 1) + Math.sin(y * 0.33 + x * 0.07) + noise * 0.9 > 1.35 ? `M${x} ${y}h.93v.93h-.93z` : "";
}).join("");
export const Scatter = () => <svg viewBox="0 0 48 32" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><path d={SCATTER} /></svg>;
export const Dissolve = ({ to }: { to: "ink" | "paper" }) => (
  <svg className={`dissolve to-${to}`} viewBox={`0 0 ${COLUMNS} ${ROWS}`} preserveAspectRatio="xMidYMax slice" shapeRendering="crispEdges" aria-hidden="true">{PATHS.map((d, i) => <path key={i} d={d} />)}</svg>
);
