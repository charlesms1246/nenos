import { Bar } from "./bars.tsx";
import { Person } from "./person.tsx";
import { SignIn } from "./signin.tsx";
import { TryIt } from "./try-it.tsx";

const row = (depth: number, title: string, name: string | null, id: number, loaded: number, limit: number, note: string) => ({ depth, title, name, id, loaded: BigInt(loaded), limit: BigInt(limit), note });
const ROWS = [
  row(0, "Finance lead", "Priya Nair", 0, 639, 1560, "approves in the meantime"),
  row(1, "Sales lead", null, 1, 369, 600, "the budget stays with the seat"),
  row(2, "Sales rep", "Sam Okoye", 2, 110, 312, "just loaded $50"),
];

/** The front page of the public trial. */
export function Landing() {
  return (
    <>
      <div className="landing">
        <div className="pitch">
          <h1>Fire a manager. The team keeps working.</h1>
          <p>A budget belongs to the seat, not to the person in it. Everyone gets a virtual card, and Solana checks every limit above a seat before a dollar leaves the company's account.</p>
          <TryIt />
        </div>
        <section className="panel tree still" aria-labelledby="example">
          <header><h2 id="example">After Maya was removed</h2><p className="legend">An example</p></header>
          <ul>
            {ROWS.map((r) => (
              <li key={r.id} style={{ "--depth": r.depth } as React.CSSProperties}>
                {r.depth > 0 && <i className="turn" style={{ "--at": r.depth - 1 } as React.CSSProperties} />}
                <div>
                  <span className="who"><b>{r.title}</b><Person name={r.name} seat={r.id} /></span>
                  <span className="budget"><Bar limit={r.limit} spent={r.loaded} scale={1560n} /><small>{r.note}</small></span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      </div>
      <div className="split below-pitch">
        <section className="panel">
          <h2>Three things we cannot do</h2>
          <ul className="plain">
            <li>We cannot block a shop or a kind of purchase.</li>
            <li>We cannot pull money back off a card.</li>
            <li>We cannot prove that a payment address belongs to Vibed.</li>
          </ul>
        </section>
        <aside><section className="panel"><h2>Use your own wallet</h2><SignIn /></section></aside>
      </div>
    </>
  );
}
