"use client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { logOut } from "../app/account/actions.ts";
import { clearDemo, readDemo } from "../lib/demo-store.ts";
import type { DemoCompany, DemoPerson } from "../lib/demo.ts";

// Loaded only here, so that the real product never delivers a wallet.
const wallets = () => import("../lib/demo-wallet.ts");

/** The number is where the company stands on the chain. See demoStep. */
const STEPS: { as?: string; go?: string; at?: string; text: string }[] = [
  { as: "Sam", go: "Open Sam's card", at: "/card", text: "Sam is a sales rep. Load $50 on Sam's card: every limit above Sam is checked first." },
  { as: "Sam", go: "Open Sam's card", at: "/card", text: "Now ask for $100. That is more than Sam may sign for, so it goes to Maya, the sales lead." },
  { as: "Maya", go: "Open the request", at: "/approvals", text: "Sam's request waits for Maya. Look at the full price, then sign it as Maya." },
  { as: "Priya", go: "Open Maya's seat", at: "/seats/1", text: "People change too. Maya is leaving, so remove Maya. Sam's budget is not touched." },
  { as: "Priya", go: "Check the people", at: "/seats/1/remove/1", text: "Maya's seat is empty. Maya placed Dario, so Dario is already set to “Empty the seat”. You decide." },
  { as: "Priya", go: "Open the empty seat", at: "/seats/1", text: "Put Leo in the seat. It keeps its limit and what was loaded this month." },
  { text: "That was it: cards loaded, a request approved, a person replaced, and every limit held. Look around as anyone." },
];
const CARD_ONLY = [2, 3, 5]; // seats without a team open on their own card
const HIDDEN = "nenos-demo-steps";

export function DemoBar({ wallet, madeUp, at, account }: {
  wallet: string | null;
  /** The signed-in person is one of the made-up ones. */
  madeUp: boolean;
  /** When the server made this page. It changes with every refresh, which is when the steps can have moved on. */
  at: number;
  /** Logged in with a name and a password, so the company can be opened again. */
  account: boolean;
}) {
  const [demo, setDemo] = useState<DemoCompany | null | undefined>(undefined);
  const [step, setStep] = useState<number | null>(null);
  const [open, setOpen] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const path = usePathname();
  const active = useRef<HTMLButtonElement>(null);
  const ending = useRef<HTMLDialogElement>(null);
  // On a phone the row of people is wider than the screen.
  useEffect(() => {
    const row = active.current?.parentElement;
    if (row) row.scrollLeft = active.current!.offsetLeft - row.offsetLeft - 60;
  }, [demo, wallet]);

  // Before anything is painted: the trial can have begun since this page was opened.
  useLayoutEffect(() => {
    const found = readDemo();
    if (found && wallet) void wallets().then((w) => w.registerDemo(found));
    setDemo(found);
    setOpen(sessionStorage.getItem(HIDDEN) === null);
  }, [wallet]);
  const org = demo?.org;
  useEffect(() => {
    if (!org || !open) return;
    let old = false;
    void fetch(`/demo/step?org=${org}`).then((r) => (r.ok ? r.json() : null), () => null).then((answer) => { if (answer && !old) setStep(answer.step); });
    return () => { old = true; };
  }, [org, open, path, at]);
  // Not there while the card is frozen, for example.
  const [form, setForm] = useState(false);
  useEffect(() => setForm(!!document.getElementById("load")), [demo, path, at]);
  // Signed out, the first page offers to go on.
  if (!wallet || demo === undefined || (!demo && !madeUp)) return null;
  // Another tab: the browser is signed in, but the keys are only in the tab where the trial began.
  if (!demo) {
    return (
      <section className="demo" aria-label="Test wallet">
        <div className="inner"><div className="step">
          <p>You can look around here. {account ? "To sign as someone, log in again: this browser does not have your test keys any more." : "To sign as someone, go back to the tab where you started: only that tab has the test keys."}</p>
          <button className="button" onClick={async () => { await logOut(); location.assign(account ? "/login" : "/"); }}>{account ? "Log in again" : "Start again here"}</button>
        </div></div>
      </section>
    );
  }

  const me = demo.people.find((p) => p.address === wallet);
  const first = (p: DemoPerson) => p.name.split(" ")[0];
  async function go(person: DemoPerson, at?: string) {
    setBusy(first(person));
    setError("");
    try {
      if (person !== me) {
        const w = await wallets();
        w.registerDemo(demo!);
        await w.actAs(person);
      }
      if (at === undefined && path.startsWith("/invite/")) return location.reload();
      location.assign(`/${demo!.org}${at ?? (CARD_ONLY.includes(person.seat ?? -1) ? "/card" : "")}`);
    } catch (e) {
      console.error(e);
      setError("The switch did not work. Try again in a moment.");
      setBusy("");
    }
  }
  function show(on: boolean) {
    if (on) sessionStorage.removeItem(HIDDEN);
    else sessionStorage.setItem(HIDDEN, "1");
    setOpen(on);
  }
  const now = step === null ? null : STEPS[step];
  const actor = demo.people.find((p) => first(p) === now?.as);
  const there = actor === me && now?.at !== undefined && path.startsWith(`/${demo.org}${now.at}`);

  return (<>
    <section className="demo" aria-label="Test wallet">
      <div className="inner">
        {open && now && (
          <div className="step">
            <p role="status">{now.text}</p>
            {actor && !there && <button className="button" disabled={busy !== ""} onClick={() => go(actor, now.at)}>{actor === me ? now.go : `${now.go} as ${now.as}`}</button>}
            {there && form && now.at === "/card" && <a className="link" href="#load">Go to the amount</a>}
            {step === STEPS.length - 1 && <Link className="link" href="/proof">See what was tested</Link>}
            <button className="link" onClick={() => show(false)}>Close the steps</button>
          </div>
        )}
        <div className="cast">
          <span><b>Test wallet</b> {me ? `You are ${first(me)}` : "Nobody is signed in"}</span>
          <div className="people-row" role="group" aria-label="Act as">
            {demo.people.map((p) => (
              <button key={p.address} ref={p === me ? active : undefined} aria-pressed={p === me} title={p.name} disabled={busy !== ""} onClick={() => go(p)}>{busy === first(p) ? "Signing in" : first(p)}{p.seat === null && <small> new</small>}</button>
            ))}
          </div>
          <span className="ends">
            {!open && <button className="link" onClick={() => show(true)}>Show the steps</button>}
            {account ? <Link className="link" href="/account">Your account</Link> : <>
              <Link className="link" href="/signup">Keep this company</Link>
              <button className="link" onClick={() => ending.current?.showModal()}>End the trial</button>
            </>}
          </span>
        </div>
        {error && <p role="alert">{error}</p>}
      </div>
    </section>
    <dialog ref={ending} aria-label="End the trial?">
      <form method="dialog">
        <h2>End the trial?</h2>
        <p>This test company cannot be opened again. To keep it, sign up first.</p>
        <div className="row end">
          <button className="button">Stay in the trial</button>
          <button type="button" className="button primary" onClick={async () => { clearDemo(); await logOut(); location.assign("/"); }}>End the trial</button>
        </div>
      </form>
    </dialog>
  </>);
}
