"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { freezeBranch, setFrozen } from "../app/actions.ts";
import { signMessage, walletError } from "../lib/wallet.ts";
import { useLive } from "../lib/live.ts";

const SHOWN_SECONDS = 60;
type Action = "reveal" | "codes" | "walletLink";
const TITLES: Record<Action, string> = { reveal: "Card details", codes: "Payment codes", walletLink: "Add to a phone wallet" };

export function FreezeButton({ org, seat, frozen }: { org: string; seat: number; frozen: boolean }) {
  const router = useRouter();
  const live = useLive();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <>
      <button className="button" disabled={!live || busy} onClick={async () => {
        setBusy(true);
        const answer = await setFrozen(org, seat, !frozen);
        setBusy(false);
        setError(answer.error ?? (answer.ok?.frozen === !frozen ? "" : "The card supplier did not do this yet. The card is still usable."));
        router.refresh();
      }}>{busy ? "Asking the card supplier" : frozen ? "Unfreeze" : "Freeze"}</button>
      {error && <p className="bad" role="alert">{error}</p>}
    </>
  );
}

export function FreezeBranch({ org, seat }: { org: string; seat: number }) {
  const router = useRouter();
  const live = useLive();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <>
      <button className="button" disabled={!live || busy} onClick={async () => {
        setBusy(true);
        const answer = await freezeBranch(org, seat);
        setBusy(false);
        setError(answer.error ?? "");
        router.refresh();
      }}>{busy ? "Asking the card supplier" : "Freeze every card in this branch"}</button>
      {error && <p className="bad" role="alert">{error}</p>}
    </>
  );
}

/** Shows secrets after a fresh signature, for a minute, and keeps them nowhere else. */
export function CardSecrets({ org, seat, wallet, standard }: { org: string; seat: number; wallet: string; standard: boolean }) {
  const [shown, setShown] = useState<{ action: Action; details: Record<string, unknown> } | null>(null);
  const live = useLive();
  const [busy, setBusy] = useState<Action | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!shown) return;
    const timer = setTimeout(() => setShown(null), SHOWN_SECONDS * 1000);
    return () => clearTimeout(timer);
  }, [shown]);

  async function show(action: Action) {
    setBusy(action);
    setError("");
    setShown(null);
    const post = async (path: string, extra = {}) => {
      const response = await fetch(`/secret/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ org, seat, action, ...extra }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      return body;
    };
    try {
      const { message } = await post("confirm");
      setShown({ action, details: await post("show", { message, signature: await signMessage(wallet, message) }) });
    } catch (e) {
      setError(walletError(e));
    } finally {
      setBusy(null);
    }
  }
  const actions: Action[] = standard ? ["reveal", "codes", "walletLink"] : ["reveal", "codes"];
  const link = shown && Object.values(shown.details).find((v): v is string => typeof v === "string" && v.startsWith("https://"));
  const lines = shown ? Object.entries(shown.details).flatMap(([key, v]) => (typeof v === "string" && v !== link ? [[key, v]] : [])) : [];
  const codes = shown?.action === "codes" && Array.isArray(shown.details.codes) ? (shown.details.codes as { code: string; receivedAt: string }[]) : null;
  return (
    <>
      <div className="row">
        {actions.map((a) => <button key={a} className="button" disabled={!live || busy !== null} onClick={() => show(a)}>{busy === a ? "Waiting for your wallet" : { reveal: "Show card details", codes: "Get a payment code", walletLink: "Add to phone wallet" }[a]}</button>)}
      </div>
      {error && <p className="bad" role="alert">{error}</p>}
      {shown && (
        <section className="secret" aria-live="polite">
          <h3>{TITLES[shown.action]}</h3>
          {lines.length > 0 && <dl>{lines.map(([key, v]) => <div key={key}><dt>{key.replaceAll("_", " ")}</dt><dd>{v}</dd></div>)}</dl>}
          {link && <p><a href={link} target="_blank" rel="noreferrer noopener">Open the supplier's page</a>. It works once.</p>}
          {shown.action === "walletLink" && !link && <p>Add it by hand: open your phone wallet, choose to add a card, and type in the card details.</p>}
          {codes && (codes.length ? <ul>{codes.map((c) => <li key={c.code}><b>{c.code}</b> <small>received {new Date(c.receivedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</small></li>)}</ul> : <p>No code is waiting. Start the payment in the shop first, then ask again.</p>)}
          <p className="muted">This disappears after a minute.</p>
        </section>
      )}
    </>
  );
}
