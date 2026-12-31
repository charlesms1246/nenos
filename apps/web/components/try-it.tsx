"use client";
import { useState } from "react";
import { takeDemo } from "../app/demo/actions.ts";
import { writeDemo } from "../lib/demo-store.ts";

class Shown extends Error {}

export function TryIt() {
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState("");
  const [error, setError] = useState("");
  async function start() {
    setBusy(true);
    setStage("Getting your company ready");
    setError("");
    try {
      const answer = await takeDemo();
      if (answer.error !== undefined) throw new Shown(answer.error);
      const { actAs, registerDemo } = await import("../lib/demo-wallet.ts");
      writeDemo(answer.ok);
      registerDemo(answer.ok);
      setStage("Signing you in as Priya");
      await actAs(answer.ok.people[0]);
      setStage("Opening your company");
      return location.assign(`/${answer.ok.org}`); // stays busy until the page has changed
    } catch (e) {
      if (!(e instanceof Shown)) console.error(e);
      setError(e instanceof Shown ? e.message : "This did not start. A current version of Chrome, Edge, Firefox or Safari is needed.");
    }
    setBusy(false);
  }
  return (
    <div className="try">
      <button className="button primary big" disabled={busy} onClick={start}>{busy ? stage : "Try it with test money"}</button>
      <p className="muted" role="status">{busy ? "This runs on a public Solana test network, so it can take half a minute." : "No wallet and no sign-up. You get a made-up company and play everyone in it."}</p>
      {error && <p className="bad" role="alert">{error}</p>}
    </div>
  );
}
