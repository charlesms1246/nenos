"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { saveNote } from "../app/actions.ts";
import type { Which } from "../lib/bought.ts";
import { CATEGORIES } from "../lib/categories.ts";
import { useLive } from "../lib/live.ts";
import { receiptUrl } from "../lib/receipt-url.ts";

const LARGEST = 5 * 1024 * 1024;

/** Only for someone who may change it. `receipt` is null when receipts are switched off. */
export function PurchaseNote({ which, shop, note, category, receipt }: { which: Which; shop: string; note: string; category: string; receipt: "none" | "mine" | "theirs" | null }) {
  const router = useRouter();
  const live = useLive();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(work: () => Promise<string | undefined>, done = () => {}) {
    setBusy(true);
    const problem = await work().catch(() => "The site did not answer. Try again in a moment.");
    setBusy(false);
    setError(problem ?? "");
    if (!problem) { done(); router.refresh(); }
  }
  const send = async (method: string, body?: File) => {
    const response = await fetch(receiptUrl(which), { method, body });
    return response.ok ? undefined : String((await response.json()).error);
  };
  if (!open) return <button className="link" disabled={!live} aria-label={`${note || category ? "Edit" : "Add"} details for ${shop}`} onClick={() => setOpen(true)}>{note || category ? "Edit details" : "Add details"}</button>;
  return (
    <dialog ref={(d) => { if (d && !d.open) d.showModal(); }} aria-label={`Details for ${shop}`} onClose={() => { setError(""); setOpen(false); }}>
    <form onSubmit={(e) => {
      e.preventDefault();
      const form = new FormData(e.currentTarget);
      void run(async () => (await saveNote(which, String(form.get("note")), String(form.get("category")))).error, () => setOpen(false));
    }}>
      <h2>{shop}</h2>
      <label>Note<input name="note" maxLength={200} defaultValue={note} /></label>
      <label>Category<select name="category" defaultValue={category}><option value="">None</option>{CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></label>
      {receipt === "none" && (
        <label>Receipt<input type="file" accept="image/jpeg,image/png,image/webp,application/pdf" disabled={busy} onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          if (!file) return;
          e.currentTarget.value = "";
          void run(async () => (file.size > LARGEST ? "This file is larger than 5 MB." : send("POST", file)));
        }} /><small>JPEG, PNG, WebP or PDF, up to 5 MB. It is sent when you choose it.</small></label>
      )}
      {receipt === "mine" && <p><button type="button" className="button" disabled={busy} onClick={() => run(() => send("DELETE"))}>Delete the receipt</button></p>}
      {error && <p className="bad" role="alert">{error}</p>}
      <div className="row end">
        <button type="button" className="button" disabled={busy} onClick={() => { setError(""); setOpen(false); }}>Close</button>
        <button className="button primary" disabled={busy}>{busy ? "Saving" : "Save"}</button>
      </div>
    </form>
    </dialog>
  );
}
