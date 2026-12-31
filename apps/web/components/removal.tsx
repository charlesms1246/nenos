"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { confirmRemoval, endRemoval, startChange, startRemoval, submitChange, type Change } from "../app/actions.ts";
import { signMessage, signTransaction, walletError } from "../lib/wallet.ts";
import { useLive } from "../lib/live.ts";

const need = <T,>(answer: { ok?: T; error?: string }): T => {
  if (answer.error !== undefined) throw new Error(answer.error);
  return answer.ok as T;
};
type Say = (step: string) => void;

async function stop(org: string, wallet: string, seat: number, say: Say) {
  say("Waiting for your wallet");
  const { message } = need(await confirmRemoval(org, seat));
  const signature = await signMessage(wallet, message);
  say("Freezing cards");
  need(await startRemoval(org, seat, message, signature));
}
async function empty(org: string, wallet: string, seat: number, say: Say) {
  const change: Change = { kind: "setHolder", seat, holder: null };
  say("Preparing");
  const { id, tx } = need(await startChange(org, change));
  say("Waiting for your wallet");
  const signed = await signTransaction(wallet, tx);
  say("Confirming on Solana");
  need(await submitChange(org, change, id, signed));
}

function useSteps() {
  const router = useRouter();
  const [step, setStep] = useState("");
  const [error, setError] = useState("");
  const run = async (work: (say: Say) => Promise<unknown>) => {
    setError("");
    try {
      await work(setStep);
    } catch (e) {
      setError(walletError(e));
    } finally {
      setStep("");
      router.refresh();
    }
  };
  return { step, error, run, router };
}

/** The first signature stops loads and freezes cards. The second empties the seat on Solana. */
export function RemovalButton({ org, wallet, seat, stopped }: { org: string; wallet: string; seat: number; stopped: boolean }) {
  const live = useLive();
  const { step, error, run } = useSteps();
  return (
    <>
      <div className="row"><button className="button primary" disabled={!live || step !== ""} onClick={() => run((say) => (stopped ? empty : stop)(org, wallet, seat, say))}>
        {step || (stopped ? "Sign and empty the seat" : "Sign and stop their loads")}
      </button></div>
      {error && <p className="bad" role="alert">{error}</p>}
    </>
  );
}

export interface Below { id: number; title: string; person: string; holder: string; limits: string; placedBy: string | null; placer: string; leaving: boolean }

/** Everyone below needs a decision. People placed by someone who goes start as "empty". */
export function PeopleBelow({ org, wallet, seat, seq, gone, people, frozen }: { org: string; wallet: string; seat: number; seq: number; gone: string[]; people: Below[]; frozen: boolean }) {
  const live = useLive();
  const { step, error, run, router } = useSteps();
  const [chosen, setChosen] = useState<Record<number, "keep" | "empty">>({});
  const going = new Set(gone);
  const choice = new Map<number, "keep" | "empty" | undefined>();
  // Repeated because someone who goes may have placed others, above or below them in the list.
  for (let changed = true; changed;) {
    changed = false;
    for (const p of people) {
      const now = p.leaving ? "empty" : chosen[p.id] ?? (going.has(p.holder) || (p.placedBy && going.has(p.placedBy)) ? "empty" : p.placedBy ? "keep" : undefined);
      if (choice.get(p.id) !== now) { choice.set(p.id, now); changed = true; }
      if (now === "empty" && !going.has(p.holder)) { going.add(p.holder); changed = true; }
    }
  }
  const out = people.filter((p) => choice.get(p.id) === "empty");
  const open = people.filter((p) => !choice.get(p.id)).length;

  return (
    <>
      {people.length > 0 && (
        <ul className="people">
          {people.map((p) => (
            <li key={p.id}>
              <div><b>{p.person}</b><small>{p.title}. {p.limits}</small><small>Placed by {p.placer}</small></div>
              <fieldset disabled={!live || step !== "" || p.leaving}>
                <legend className="unseen">{p.person}, {p.title}</legend>
                {(["keep", "empty"] as const).map((c) => (
                  <label key={c} className="check"><input type="radio" name={`seat-${p.id}`} checked={choice.get(p.id) === c} onChange={() => setChosen({ ...chosen, [p.id]: c })} />{c === "keep" ? "Keep" : "Empty the seat"}</label>
                ))}
              </fieldset>
            </li>
          ))}
        </ul>
      )}
      <div className="row">
        {out.length > 0 ? (
          <button className="button primary" disabled={!live || step !== "" || open > 0} onClick={() => run(async (say) => {
            for (const p of out) {
              const named: Say = (text) => say(`${p.person}: ${text.toLowerCase()}`);
              if (!p.leaving) await stop(org, wallet, p.id, named);
              await empty(org, wallet, p.id, named);
            }
          })}>{step || `Empty ${out.length} ${out.length === 1 ? "seat" : "seats"}`}</button>
        ) : (
          <button className="button primary" disabled={!live || step !== "" || open > 0 || !frozen} onClick={() => run(async (say) => {
            say("Finishing");
            need(await endRemoval(org, seat, seq));
            router.push(`/${org}/seats/${seat}`);
          })}>{step || (people.length ? "Keep everyone listed and finish" : "Finish")}</button>
        )}
      </div>
      {out.length > 0 && <p className="muted">You sign twice for each person: once to stop their loads and freeze their cards, once to empty the seat.</p>}
      {open > 0 && <p className="muted">Choose for {open === 1 ? "the person" : `the ${open} people`} without an answer.</p>}
      {out.length === 0 && !frozen && <p className="muted">You can finish when every card above is frozen.</p>}
      {error && <p className="bad" role="alert">{error}</p>}
    </>
  );
}
