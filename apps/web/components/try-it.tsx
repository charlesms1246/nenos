"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { takeDemo } from "../app/demo/actions.ts";
import type { DemoCompany } from "../lib/demo.ts";
import { canRunDemo, readDemo, writeDemo } from "../lib/demo-store.ts";

class Shown extends Error {}

export function TryIt() {
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState("");
  const [error, setError] = useState("");
  const [full, setFull] = useState(false);
  const [able, setAble] = useState<boolean | null>(null); // not known until the page is live
  const [kept, setKept] = useState<DemoCompany | null>(null);
  useEffect(() => {
    void canRunDemo().then(setAble);
    setKept(readDemo());
  }, []);
  async function start(old: DemoCompany | null) {
    setBusy(true);
    setStage("Getting your company ready");
    setError("");
    setFull(false);
    try {
      const answer: Awaited<ReturnType<typeof takeDemo>> = old ? { ok: old } : await takeDemo();
      if (answer.error !== undefined) {
        setFull(!!answer.full);
        throw new Shown(answer.error);
      }
      const { actAs, registerDemo } = await import("../lib/demo-wallet.ts");
      writeDemo(answer.ok);
      registerDemo(answer.ok);
      setStage("Signing you in as Priya");
      await actAs(answer.ok.people[0]);
      setStage("Opening your company");
      return location.assign(`/${answer.ok.org}`); // stays busy until the page has changed
    } catch (e) {
      if (!(e instanceof Shown)) console.error(e);
      setError(e instanceof Shown ? e.message : "This did not start. Try again in a moment.");
    }
    setBusy(false);
  }
  return (
    <div className="try">
      <button className="button primary big" disabled={busy || !able} onClick={() => start(kept)}>{busy ? stage : kept ? "Go on with your test company" : "Try it with test money"}</button>
      {kept && !busy && <button className="link" onClick={() => start(null)}>Start again with a new company</button>}
      {able === false ? <p className="bad" role="status">This browser cannot sign for the made-up people. Open this page in a current version of Chrome, Edge, Firefox or Safari.</p> : <p className="muted" role="status">{busy ? "This runs on a public Solana test network, so it can take half a minute." : "No wallet and no sign-up. You get a made-up company and play everyone in it."}</p>}
      {!busy && <p className="muted"><Link href="/signup">Sign up</Link> to come back to your company later, from any device.</p>}
      {error && <p className="bad" role="alert">{error}{full && <> Come back tomorrow, or see a live company on the <Link href="/proof">proof page</Link>.</>}</p>}
    </div>
  );
}
