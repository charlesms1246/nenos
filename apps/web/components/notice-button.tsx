"use client";
import { useEffect, useState } from "react";
import { turnNoticesOff, turnNoticesOn } from "../app/actions.ts";

const subscription = async () => (await navigator.serviceWorker.getRegistration("/"))?.pushManager.getSubscription();

/** Notices for this browser only. The browser asks for permission after the click and not before. */
export function NoticeButton({ org, publicKey, on: wasOn }: { org: string; publicKey: string; on: boolean }) {
  // Not known until the page is live.
  const [able, setAble] = useState(false);
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    // shortcut: iPhones have this only in a Home Screen app, where wallets may not work. Offer it there once someone has tried it.
    if (!("serviceWorker" in navigator && "PushManager" in window && "Notification" in window)) return;
    setAble(true);
    void subscription().then((s) => setOn(wasOn && !!s && Notification.permission === "granted"), () => {});
  }, [wasOn]);

  async function start() {
    if (await Notification.requestPermission() !== "granted") return "Your browser does not allow notices from this site. You can change that in its settings.";
    await navigator.serviceWorker.register("/sw.js");
    const { pushManager } = await navigator.serviceWorker.ready;
    await (await pushManager.getSubscription())?.unsubscribe(); // it may be for an older key
    const { endpoint } = await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
    const answer = await turnNoticesOn(org, endpoint);
    if (answer.error === undefined) setOn(true);
    return answer.error;
  }
  async function stop() {
    const answer = await turnNoticesOff();
    if (answer.error !== undefined) return answer.error;
    setOn(false);
    await (await subscription())?.unsubscribe();
  }
  if (!able) return null;
  return (
    <section className="panel">
      <h2>Notices</h2>
      <p>{on ? "This browser tells you when a request waits for you, or your own load has arrived, failed or been declined." : "This browser can tell you when a request waits for you, or your own load has arrived, failed or been declined."} The notice says only that there is something new.</p>
      <div className="row"><button className="button" disabled={busy} onClick={async () => {
        setBusy(true);
        setError(await (on ? stop() : start()).catch(() => "Your browser could not do this. Try again in a moment.") ?? "");
        setBusy(false);
      }}>{on ? "Turn notices off" : "Turn notices on"}</button></div>
      {error && <p className="bad" role="alert">{error}</p>}
    </section>
  );
}
