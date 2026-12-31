"use client";
import { useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { startChange, submitChange, type Change } from "../app/actions.ts";
import { AddressCheck } from "./address-check.tsx";
import { endOf } from "../lib/last-day.ts";
import { typedDollars } from "../lib/money.ts";
import { signTransaction, walletError } from "../lib/wallet.ts";
import { useLive } from "../lib/live.ts";

interface Tools { org: string; wallet: string; seat: { id: number; title: string; limit: string; signMax: string; canManage: boolean; active: boolean; empty: boolean; open: boolean; seq: number; person: string | null; lastDay: string }; below: number; places: { id: number; title: string }[] }

/** A dialog whose form becomes one change, signed by the person's wallet. */
function ChangeDialog({ org, wallet, opener, title, children, submit, read }: {
  org: string; wallet: string; opener: string; title: string; children: ReactNode; submit: string; read: (form: FormData) => { change: Change; label?: string } | string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const router = useRouter();
  const live = useLive();
  const [step, setStep] = useState("");
  const [error, setError] = useState("");

  async function send(form: FormData) {
    const wanted = read(form);
    if (typeof wanted === "string") return setError(wanted);
    setError("");
    try {
      setStep("Preparing");
      const start = await startChange(org, wanted.change);
      if (start.error !== undefined) return setError(start.error);
      setStep("Waiting for your wallet");
      const tx = await signTransaction(wallet, start.ok.tx);
      setStep("Confirming on Solana");
      const end = await submitChange(org, wanted.change, start.ok.id, tx, wanted.label);
      if (end.error !== undefined) return setError(end.error);
      dialog.current?.close();
      router.refresh();
    } catch (e) {
      setError(walletError(e));
    } finally {
      setStep("");
    }
  }
  return (
    <>
      <button className="button" disabled={!live} onClick={() => { setError(""); dialog.current?.showModal(); }}>{opener}</button>
      <dialog ref={dialog} aria-label={title}>
        <form onSubmit={(e) => { e.preventDefault(); void send(new FormData(e.currentTarget)); }}>
          <h2>{title}</h2>
          {children}
          {error && <p className="bad" role="alert">{error}</p>}
          <div className="row end">
            <button type="button" className="button" onClick={() => dialog.current?.close()}>Cancel</button>
            <button className="button primary" disabled={step !== ""}>{step || submit}</button>
          </div>
        </form>
      </dialog>
    </>
  );
}

function Terms({ limit, signMax, canManage }: { limit?: string; signMax?: string; canManage?: boolean }) {
  return (
    <>
      <label>Monthly limit<span className="money"><input name="limit" inputMode="decimal" required defaultValue={limit} /></span></label>
      <label>Largest single load they can sign for<span className="money"><input name="signMax" inputMode="decimal" required defaultValue={signMax} /></span></label>
      <label className="check"><input type="checkbox" name="canManage" defaultChecked={canManage} />May add seats below and approve their loads</label>
    </>
  );
}
/** For contractors and cover. Only the person's time ends: the seat and the team below go on. */
function LastDay({ day = "" }: { day?: string }) {
  return (
    <label>Last day, if you know it<input type="date" name="lastDay" defaultValue={day} min={new Date().toISOString().slice(0, 10)} />
      <small>After that day (UTC) they cannot load or sign, and their card is frozen. The seat and everyone below carry on.</small>
    </label>
  );
}
function readTerms(form: FormData) {
  const limit = String(form.get("limit")).trim(), signMax = String(form.get("signMax")).trim();
  for (const text of [limit, signMax]) if (typedDollars(text) === null) return "Write amounts in dollars, such as 250 or 250.50.";
  return { limit, signMax, canManage: form.get("canManage") === "on" };
}

export function SeatTools({ org, wallet, seat, below, above, places, invited }: Tools & { above: boolean; invited: { name: string; wallet: string } | null }) {
  const shared = { org, wallet };
  return (
    <div className="row">
      {above && seat.empty && (
        <ChangeDialog {...shared} opener="Place someone" title={`Place someone in ${seat.title}`} submit="Sign and place"
          read={(form) => ({ change: { kind: "setHolder", seat: seat.id, holder: String(form.get("holder")).trim(), until: endOf(String(form.get("lastDay"))) }, label: String(form.get("name")) })}>
          <AddressCheck key={invited?.wallet} invited={invited} />
          <LastDay />
        </ChangeDialog>
      )}
      {above && !seat.empty && <Link className="button" href={`/${org}/seats/${seat.id}/remove/${seat.seq}`}>Remove {seat.person}</Link>}
      {above && (
        <ChangeDialog {...shared} opener="Change limits" title={`Change limits for ${seat.title}`} submit="Sign and save"
          read={(form) => {
            const terms = readTerms(form);
            if (typeof terms === "string") return terms;
            // Only what was edited is sent, so another manager's change to another field survives.
            const changed = Object.fromEntries(Object.entries(terms).filter(([key, value]) => value !== seat[key as keyof typeof terms]));
            const day = form.get("lastDay");
            if (day !== null && day !== seat.lastDay) Object.assign(changed, { until: endOf(String(day)) });
            return Object.keys(changed).length ? { change: { kind: "setTerms", seat: seat.id, ...changed } } : "Nothing has changed.";
          }}>
          <Terms {...seat} />
          {!seat.empty && <LastDay day={seat.lastDay} />}
        </ChangeDialog>
      )}
      {seat.canManage && seat.open && (
        <ChangeDialog {...shared} opener="Add a seat below" title={`Add a seat below ${seat.title}`} submit="Sign and add"
          read={(form) => {
            const terms = readTerms(form);
            return typeof terms === "string" ? terms : { change: { kind: "createSeat", parent: seat.id, ...terms }, label: String(form.get("title")) };
          }}>
          <label>Title<input name="title" required maxLength={60} /></label>
          <Terms />
        </ChangeDialog>
      )}
      {places.length > 0 && (
        <ChangeDialog {...shared} opener="Move" title={`Move ${seat.title}${below > 0 ? " and everyone below" : ""}`} submit="Sign and move"
          read={(form) => ({ change: { kind: "moveSeat", seat: seat.id, newParent: Number(form.get("parent")) } })}>
          <label>Put it under<select name="parent" required>{places.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</select></label>
          <p className="muted">Limits and what was loaded stay with each seat. What was already loaded this month still counts for the seats above the old place, not the new one.</p>
        </ChangeDialog>
      )}
      {above && (
        <ChangeDialog {...shared} opener={seat.active ? "Close branch" : "Reopen branch"} title={seat.active ? `Close ${seat.title} and everything below?` : `Reopen ${seat.title}?`}
          submit={seat.active ? "Sign and close" : "Sign and reopen"} read={() => ({ change: { kind: "setTerms", seat: seat.id, active: !seat.active } })}>
          <p>{seat.active
            ? `This stops loads for ${below === 0 ? "this seat" : `this seat and ${below} below it`}. Money already on cards can still be spent until each card is frozen.`
            : "Loads can start again. Limits and what was loaded this month are unchanged."}</p>
        </ChangeDialog>
      )}
    </div>
  );
}
