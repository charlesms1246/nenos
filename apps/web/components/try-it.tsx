"use client";
import { useState } from "react";
import { takeDemo } from "../app/demo/actions.ts";
import { writeDemo } from "../lib/demo-store.ts";

export function TryIt() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function start() {
    setBusy(true);
    setError("");
    try {
      const answer = await takeDemo();
      if (answer.error !== undefined) return setError(answer.error);
      const { actAs, registerDemo } = await import("../lib/demo-wallet.ts");
      writeDemo(answer.ok);
      registerDemo(answer.ok);
      await actAs(answer.ok.people[0]);
      location.assign(`/${answer.ok.org}`);
    } catch (e) {
      console.error(e);
      setError("This did not start. A current version of Chrome, Edge, Firefox or Safari is needed.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="try">
      <button className="button primary big" disabled={busy} onClick={start}>{busy ? "Getting your company ready" : "Try it with test money"}</button>
      <p className="muted">No wallet and no sign-up. You get a made-up company and play everyone in it.</p>
      {error && <p className="bad" role="alert">{error}</p>}
    </div>
  );
}
