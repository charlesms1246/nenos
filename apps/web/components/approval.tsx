"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { decline, startApproval, submitLoad } from "../app/actions.ts";
import { dollars, toUnits } from "../lib/money.ts";
import { signTransaction, walletError } from "../lib/wallet.ts";
import { Limits, type Limit } from "./bars.tsx";
import { Price, TRUST, type Quote } from "./load.tsx";
import { useLive } from "../lib/live.ts";

/** One request. The price is asked for again here, and the same request id is signed. */
export function Approval({ org, id, wallet, total, limits }: { org: string; id: string; wallet: string; total: string; limits: Limit[] }) {
  const router = useRouter();
  const [quote, setQuote] = useState<Quote | null>(null);
  const live = useLive();
  const [step, setStep] = useState("");
  const [error, setError] = useState("");

  async function run(first: string, work: () => Promise<{ error?: string }>) {
    setError("");
    setStep(first);
    try {
      const answer = await work();
      if (answer.error !== undefined) setError(answer.error);
    } catch (e) {
      setError(walletError(e));
    } finally {
      setStep("");
    }
  }
  const price = () => run("Getting the price", async () => {
    const answer = await startApproval(id);
    if (answer.ok) setQuote(answer.ok);
    return answer;
  });
  const sign = () => run("Waiting for your wallet", async () => {
    const tx = await signTransaction(wallet, quote!.tx);
    setStep("Sending");
    const answer = await submitLoad(id, tx);
    if (answer.error === undefined) {
      router.replace(`/${org}/approvals?signed=${id}`); // this request is about to leave the page, so the page says what happened
      router.refresh(); // the parts around the page do not follow by themselves
    }
    return answer;
  });
  const refuse = () => run("Declining", async () => {
    const answer = await decline(id);
    if (answer.error === undefined) router.refresh();
    return answer;
  });
  return (
    <div className="load">
      <div>
        {quote ? <Price quote={quote} /> : <dl className="price"><dt className="total">Leaves the company account, with fees</dt><dd className="total">{dollars(toUnits(total) ?? 0n)}</dd></dl>}
        <div className="row">
          <button className="button primary" disabled={!live || step !== ""} onClick={quote ? sign : price}>{step || (quote ? "Sign and load" : "See the full price")}</button>
          {step === "" && <button className="button" onClick={refuse}>Decline</button>}
        </div>
        {error && <p className="bad" role="alert">{error}</p>}
        {quote && <p className="muted">{TRUST}</p>}
      </div>
      <div>
        <h3>Every limit this must pass</h3>
        <Limits rows={limits} add={toUnits(quote?.total ?? total) ?? 0n} />
        <p className="muted">Solana checks all of them, or nothing moves.</p>
      </div>
    </div>
  );
}
