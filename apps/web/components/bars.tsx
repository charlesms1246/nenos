import { dollars } from "../lib/money.ts";

/** One budget bar. All bars in a group share `scale`, so their lengths compare in dollars. */
export function Bar({ limit, spent, scale, add = 0n, closed = false }: { limit: bigint; spent: bigint; scale: bigint; add?: bigint; closed?: boolean }) {
  const share = (n: bigint, of: bigint) => (of === 0n ? "0%" : `${Number((n * 10_000n) / of) / 100}%`);
  const over = spent + add > limit;
  return (
    <span className={`bar${closed ? " closed" : ""}${over ? " over" : ""}`} style={{ width: share(limit, scale) }} aria-hidden="true">
      <i style={{ width: share(spent > limit ? limit : spent, limit) }} />
      {add > 0n && <b style={{ width: share(over ? (limit > spent ? limit - spent : 0n) : add, limit) }} />}
    </span>
  );
}

export interface Limit { id: number; title: string; limit: bigint; spent: bigint }
/** Every limit a load has to pass, from this seat up to the company. */
export function Limits({ rows, add = 0n }: { rows: Limit[]; add?: bigint }) {
  const scale = rows.reduce((most, r) => (r.limit > most ? r.limit : most), 1n);
  return (
    <ol className="limits">
      {rows.map((r) => {
        const left = r.limit - r.spent - add;
        return (
          <li key={r.id}>
            <span>{r.title}</span>
            <span className={`num${left < 0n ? " bad" : ""}`}>{left < 0n ? `${dollars(-left)} over` : `${dollars(left)} left`}{add > 0n && left >= 0n && " after this"}</span>
            <Bar limit={r.limit} spent={r.spent} scale={scale} add={add} />
          </li>
        );
      })}
    </ol>
  );
}
