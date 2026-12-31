"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { startLoad, submitLoad, type LoadInput } from "../app/actions.ts";
import { dollars, toUnits, typedDollars } from "../lib/money.ts";
import { signTransaction, walletError } from "../lib/wallet.ts";
import { Limits, type Limit } from "./bars.tsx";
import { useLive } from "../lib/live.ts";

export type Quote = { tx: string; total: string; price: { onCard: string; cardPrice: string; vibedFee: string; ourFee: string } };
const money = (text: string) => dollars(toUnits(text) ?? 0n);

export const TRUST = "Your wallet cannot confirm the card, or that the address is Vibed's. You are trusting our service for both.";
export const Price = ({ quote }: { quote: Quote }) => (
  <dl className="price">
    <dt>On the card</dt><dd>{money(quote.price.onCard)}</dd>
    {toUnits(quote.price.cardPrice) !== 0n && <><dt>Price of the card</dt><dd>{money(quote.price.cardPrice)}</dd></>}
    <dt>Vibed fee</dt><dd>{money(quote.price.vibedFee)}</dd>
    <dt>Nenos fee</dt><dd>{money(quote.price.ourFee)}</dd>
    <dt className="total">Leaves the company account</dt><dd className="total">{money(quote.total)}</dd>
  </dl>
);

/** Loads the seat's virtual card, or orders one when `order` is set. */
export function LoadCard({ org, seat, wallet, limits, order = false, onlineOnly = false, waiting = false }: {
  org: string; seat: number; wallet: string; limits: Limit[]; order?: boolean; onlineOnly?: boolean;
  /** The load before this one has not arrived. The card service refuses a second one until then. */
  waiting?: boolean;
}) {
  const router = useRouter();
  const live = useLive();
  const [amount, setAmount] = useState("");
  const [type, setType] = useState<"standard" | "online">(onlineOnly ? "online" : "standard");
  const [phone, setPhone] = useState("");
  // One id per intent. Retries keep it, so the same payment can never be made twice.
  const [id, setId] = useState("");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [step, setStep] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const typed = typedDollars(amount);
  const wanted = typed !== null && typed > 0n ? typed : 0n;

  function reset() {
    setQuote(null);
    setId("");
    setError("");
    setNote("");
  }
  async function ask() {
    setError("");
    setNote("");
    if (wanted === 0n) return setError("Write an amount in dollars, such as 50 or 50.25.");
    const input: LoadInput = { id: id || crypto.randomUUID(), org, seat, onCard: amount.trim() };
    if (order) input.newCard = { type, ...(type === "standard" && { phone: phone.trim() }) };
    setId(input.id);
    setStep("Getting the price");
    const answer = await startLoad(input);
    setStep("");
    if (answer.error !== undefined) return setError(answer.error);
    if (answer.ok.status === "sign") return setQuote(answer.ok);
    setNote(`This is more than you can sign for alone. It was sent to ${answer.ok.approver}.`);
    setAmount("");
    setId("");
    router.refresh();
  }
  async function sign() {
    if (!quote) return;
    setError("");
    try {
      setStep("Waiting for your wallet");
      const tx = await signTransaction(wallet, quote.tx);
      setStep("Sending");
      const answer = await submitLoad(id, tx);
      if (answer.error !== undefined) return setError(answer.error);
      reset();
      setAmount("");
      router.refresh();
    } catch (e) {
      setError(walletError(e));
    } finally {
      setStep("");
    }
  }

  return (
    <div className="load">
      <form onSubmit={(e) => { e.preventDefault(); void (quote ? sign() : ask()); }}>
        {order && !quote && (
          <fieldset>
            <legend>Which virtual card</legend>
            {!onlineOnly && <label className="check"><input type="radio" name="type" checked={type === "standard"} onChange={() => { setType("standard"); reset(); }} />Standard: online and phone wallets</label>}
            <label className="check"><input type="radio" name="type" checked={type === "online"} onChange={() => { setType("online"); reset(); }} />Online only</label>
            {type === "standard" && <label>Mobile number for payment codes<input type="tel" autoComplete="tel" required pattern="\+[1-9][0-9]{6,14}" title="Start with + and the country code, such as +14155550123" placeholder="+14155550123" value={phone} onChange={(e) => { setPhone(e.target.value); reset(); }} /></label>}
          </fieldset>
        )}
        {!quote && (
          <label>{order ? "First amount on the card" : "Amount to put on the card"}
            <span className="money large"><input disabled={!live} inputMode="decimal" autoComplete="off" placeholder="0" value={amount} onChange={(e) => { setAmount(e.target.value); reset(); }} /></span>
          </label>
        )}
        {quote && (
          <Price quote={quote} />
        )}
        <div className="row">
          <button className="button primary" disabled={!live || step !== "" || waiting}>{step || (waiting ? "Your last load is on its way" : quote ? "Sign and load" : "See the full price")}</button>
          {quote && step === "" && <button type="button" className="button" onClick={reset}>Change amount</button>}
        </div>
        {error && <p className="bad" role="alert">{error}</p>}
        {note && <p role="status">{note}</p>}
        {quote && <p className="muted">{TRUST}</p>}
      </form>
      <div>
        <h3>Every limit this must pass</h3>
        <Limits rows={limits} add={quote ? toUnits(quote.total) ?? 0n : wanted} />
        <p className="muted">{quote || wanted === 0n ? "Solana checks all of them, or nothing moves." : "Before fees. Solana checks all of them, or nothing moves."}</p>
      </div>
    </div>
  );
}

/** Reads the page again while a load is on its way. */
export function Watch() {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => router.refresh(), 4000);
    return () => clearInterval(timer);
  }, [router]);
  return null;
}
