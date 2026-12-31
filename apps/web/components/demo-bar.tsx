"use client";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { signOut } from "../app/actions.ts";
import { clearDemo, readDemo } from "../lib/demo-store.ts";
import type { DemoCompany, DemoPerson } from "../lib/demo.ts";

// Loaded only here, so that the real product never delivers a wallet.
const wallets = () => import("../lib/demo-wallet.ts");

/** The number is where the company stands on the chain. See demoStep. */
const STEPS: { as: string; go: string; at: string; text: string }[] = [
  { as: "Priya", go: "Open Maya's seat", at: "/seats/1", text: "Maya runs sales and was just fired. Remove Maya." },
  { as: "Priya", go: "Check the people", at: "/seats/1/remove/1", text: "Maya's seat is empty. Maya placed Dario, so Dario is already set to “Empty the seat”. You decide." },
  { as: "Sam", go: "Open Sam's card", at: "/card", text: "Sam worked for Maya. Load $50 as Sam: the team keeps working." },
  { as: "Priya", go: "Open the empty seat", at: "/seats/1", text: "Put Leo in Maya's old seat. It keeps its limit and what was loaded this month." },
  { as: "Priya", go: "See the company", at: "", text: "That was it. Next, load $200 as Sam and see who has to approve it." },
];
const CARD_ONLY = [2, 3, 5]; // seats without a team open on their own card
const HIDDEN = "nenos-demo-steps";

export function DemoBar({ wallet, at }: {
  wallet: string | null;
  /** When the server made this page. It changes with every refresh, which is when the steps can have moved on. */
  at: number;
}) {
  const [demo, setDemo] = useState<DemoCompany | null>(null);
  const [step, setStep] = useState<number | null>(null);
  const [open, setOpen] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const path = usePathname();

  useEffect(() => {
    const found = readDemo();
    if (found) void wallets().then((w) => w.registerDemo(found));
    setDemo(found);
    setOpen(sessionStorage.getItem(HIDDEN) === null);
  }, []);
  const org = demo?.org;
  useEffect(() => {
    if (!org || !open) return;
    let old = false;
    void fetch(`/demo/step?org=${org}`).then((r) => (r.ok ? r.json() : null), () => null).then((answer) => { if (answer && !old) setStep(answer.step); });
    return () => { old = true; };
  }, [org, open, path, at]);
  if (!demo) return null;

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
  const actor = now && demo.people.find((p) => first(p) === now.as)!;

  return (
    <section className="demo" aria-label="Test wallet">
      <div className="inner">
        {open && now && actor && (
          <div className="step">
            <p role="status">{now.text}</p>
            <button className="button" disabled={busy !== ""} onClick={() => go(actor, now.at)}>{actor === me ? now.go : `${now.go} as ${now.as}`}</button>
            <button className="link" onClick={() => show(false)}>Close the steps</button>
          </div>
        )}
        <div className="cast">
          <span><b>Test wallet</b> You are</span>
          <div className="people-row" role="group" aria-label="Act as">
            {demo.people.map((p) => (
              <button key={p.address} aria-pressed={p === me} title={p.name} disabled={busy !== ""} onClick={() => go(p)}>{busy === first(p) ? "Signing in" : first(p)}{p.seat === null && <small> new</small>}</button>
            ))}
          </div>
          <span className="ends">
            {!open && <button className="link" onClick={() => show(true)}>Show the steps</button>}
            <button className="link" onClick={async () => { clearDemo(); await signOut(); location.assign("/"); }}>End the trial</button>
          </span>
        </div>
        {error && <p role="alert">{error}</p>}
      </div>
    </section>
  );
}
