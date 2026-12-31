"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { startCompany, submitCompany } from "../app/actions.ts";
import { typedDollars } from "../lib/money.ts";
import { signTransaction, walletError } from "../lib/wallet.ts";
import { AddressCheck } from "./address-check.tsx";
import { useLive } from "../lib/live.ts";

export function StartCompany({ wallet }: { wallet: string }) {
  const router = useRouter();
  const [who, setWho] = useState<"me" | "other" | null>(null);
  const live = useLive();
  const [step, setStep] = useState("");
  const [error, setError] = useState("");

  async function create(form: FormData) {
    const text = (key: string) => String(form.get(key) ?? "").trim();
    if ([text("limit"), text("signMax")].some((t) => typedDollars(t) === null)) return setError("Write amounts in dollars, such as 1500 or 250.50.");
    setError("");
    try {
      setStep("Preparing");
      const start = await startCompany({
        name: text("company"), code: text("code").toUpperCase(), limit: text("limit"), signMax: text("signMax"), title: text("title"),
        person: text("name"), holder: who === "me" ? wallet : text("holder"),
      });
      if (start.error !== undefined) return setError(start.error);
      setStep("Waiting for your wallet");
      const tx = await signTransaction(wallet, start.ok.tx);
      setStep("Confirming on Solana");
      const end = await submitCompany(start.ok.org, start.ok.id, tx);
      if (end.error !== undefined) return setError(end.error);
      router.push(`/${start.ok.org}`);
    } catch (e) {
      setError(walletError(e));
    } finally {
      setStep("");
    }
  }
  return (
    <form onSubmit={(e) => { e.preventDefault(); void create(new FormData(e.currentTarget)); }}>
      <section className="panel">
        <h2>The company</h2>
        <div className="pair">
          <label>Company name<input name="company" required maxLength={60} autoComplete="organization" /></label>
          <label>Short code for employee IDs<input name="code" required pattern="[A-Za-z0-9]{2,6}" title="2 to 6 letters or digits" placeholder="ACME" className="caps" /></label>
          <label>Most that can leave the company account in a month<span className="money"><input name="limit" inputMode="decimal" required /></span></label>
          <label>Largest single load the top seat can sign for<span className="money"><input name="signMax" inputMode="decimal" required /></span></label>
        </div>
        <p className="muted">Fees and card prices count towards the monthly limit. A new standard card costs extra in its first month.</p>
      </section>
      <section className="panel">
        <h2>The top seat</h2>
        <p>This person runs the whole tree: they add seats, set limits and approve loads. They cannot withdraw from the company account.</p>
        <label>Title<input name="title" required maxLength={60} placeholder="Finance lead" /></label>
        <fieldset>
          <legend>Who sits in it</legend>
          <label className="check"><input type="radio" name="who" required checked={who === "other"} onChange={() => setWho("other")} />Someone else. Your owner wallet then stays out of daily use</label>
          <label className="check"><input type="radio" name="who" required checked={who === "me"} onChange={() => setWho("me")} />I do, with this same wallet</label>
        </fieldset>
        {who === "other" && <AddressCheck own={wallet} />}
        {who === "me" && <label>Your name<input name="name" required maxLength={60} autoComplete="name" /></label>}
      </section>
      <section className="panel">
        <h2>You are the owner</h2>
        <p>The wallet you signed in with becomes the owner. Only the owner can withdraw. Whoever gets this key can take everything in the company account.</p>
        <p className="key">{wallet}</p>
        <p>After this, the site cannot withdraw, change the top seat or change the owner. You do that with the owner tool on your own computer. It can also hand the company to a multisig.</p>
        <div className="row"><button className="button primary" disabled={!live || step !== ""}>{step || "Sign and create"}</button></div>
        {error && <p className="bad" role="alert">{error}</p>}
      </section>
    </form>
  );
}
