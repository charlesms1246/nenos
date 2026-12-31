"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { acceptInvite, endInvite, invite } from "../app/actions.ts";
import { readDemo } from "../lib/demo-store.ts";
import { useLive } from "../lib/live.ts";
import { Copy } from "./copy.tsx";

/** Runs one thing at a time and shows what went wrong. */
function useWork() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = async <T,>(work: () => Promise<{ ok?: T; error?: string }>, done?: (ok: T) => void) => {
    setBusy(true);
    const answer = await work().catch(() => ({ error: "The site did not answer. Try again in a moment.", ok: undefined }));
    setBusy(false);
    setError(answer.error ?? "");
    if (answer.error === undefined) { done?.(answer.ok as T); router.refresh(); }
  };
  return { busy, error, run };
}

/** For someone above an empty seat. */
export function Invite({ org, seat, title, sent }: { org: string; seat: number; title: string; sent: { until: string; name: string | null } | null }) {
  const live = useLive();
  const { busy, error, run } = useWork();
  const [link, setLink] = useState("");
  const make = () => run(() => invite(org, seat), (secret) => setLink(`${location.origin}/invite/${secret}`));
  const end = () => run(() => endInvite(org, seat), () => setLink(""));
  return (
    <section className="panel">
      <h2>{sent?.name ? "Someone answered the invite" : "Invite someone to this seat"}</h2>
      {sent?.name ? <p>They wrote the name “{sent.name}”. Anyone who had the link could have written it. Press “Place someone”: the name and address are filled in. Call a number you already have, and compare the whole address before you sign.</p>
        : sent && link ? <><Copy label="Link for one person" text={link} /><p className="muted">Send it to them. It is shown only now, works once, and ends on {sent.until}. It gives no access: you still compare their address and sign.</p>{readDemo() && <p>To try it here, <a href={link}>open the link in this tab</a> and act as Leo.</p>}</>
        : sent ? <p>A link is out and nobody has answered yet. It ends on {sent.until}.</p>
        : <p>They open a link, sign in with their own wallet and write their name. Then you compare the address with them and sign. Nobody has to copy an address.</p>}
      <div className="row">
        {!sent?.name && !link && <button className="button" disabled={!live || busy} onClick={make}>{sent ? "Make a new link" : "Make an invite link"}</button>}
        {sent && <button className="button" disabled={!live || busy} aria-label={`${sent.name ? "Discard the answer" : "End the link"} for ${title}`} onClick={end}>{sent.name ? "Discard the answer" : "End the link"}</button>}
      </div>
      {error && <p className="bad" role="alert">{error}</p>}
    </section>
  );
}

/** For the person who was invited. */
export function Accept({ secret }: { secret: string }) {
  const live = useLive();
  const { busy, error, run } = useWork();
  return (
    <form className="wide" onSubmit={(e) => { e.preventDefault(); const name = String(new FormData(e.currentTarget).get("name")); void run(() => acceptInvite(secret, name)); }}>
      <label>Your name<input name="name" required maxLength={60} autoComplete="name" /></label>
      <button className="button primary" disabled={!live || busy}>{busy ? "Sending" : "Send my name and address"}</button>
      {error && <p className="bad" role="alert">{error}</p>}
    </form>
  );
}
