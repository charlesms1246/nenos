"use client";
import { useEffect, useState } from "react";
import { askIdentity, proveIdentity } from "../app/actions.ts";
import { signMessage, walletError } from "../lib/wallet.ts";
import { Copy } from "./copy.tsx";
import { useLive } from "../lib/live.ts";

export function CheckLink({ path }: { path: string }) {
  const [origin, setOrigin] = useState("");
  useEffect(() => setOrigin(location.origin), []);
  return <Copy label="Link for the person" text={origin + path} />;
}

export function ProveSeat({ id, wallet, seats }: { id: string; wallet: string; seats: { org: string; seat: number; label: string; badge: string }[] }) {
  const [at, setAt] = useState(0);
  const live = useLive();
  const [step, setStep] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  if (done) return <p role="status">Signed. The other person can now see the result.</p>;

  async function prove() {
    const { org, seat } = seats[at];
    setError("");
    try {
      setStep("Waiting for your wallet");
      const ask = await askIdentity(id, org, seat);
      if (ask.error !== undefined) return setError(ask.error);
      const answer = await proveIdentity(id, org, seat, ask.ok.message, await signMessage(wallet, ask.ok.message));
      if (answer.error !== undefined) return setError(answer.error);
      setDone(true);
    } catch (e) {
      setError(walletError(e));
    } finally {
      setStep("");
    }
  }
  return (
    <form onSubmit={(e) => { e.preventDefault(); void prove(); }}>
      <fieldset>
        <legend>They will see this seat, your title and your name</legend>
        {seats.map((s, i) => <label key={`${s.org}${s.seat}`} className="check"><input type="radio" name="seat" checked={at === i} onChange={() => setAt(i)} />{s.label} <span className="badge">{s.badge}</span></label>)}
      </fieldset>
      <button className="button primary" disabled={!live || step !== ""}>{step || "Sign and show"}</button>
      {error && <p className="bad" role="alert">{error}</p>}
      <p className="muted">You sign a message. It moves no money.</p>
    </form>
  );
}
