"use client";
import { useEffect, useState } from "react";
import { readDemo } from "../lib/demo-store.ts";

/** Asks for a person and their wallet, and makes sure that the whole address was compared with them. */
export function AddressCheck({ own, invited }: { own?: string; invited?: { name: string; wallet: string } | null }) {
  const [name, setName] = useState(invited?.name ?? "");
  const [holder, setHolder] = useState(invited?.wallet ?? "");
  // In the public trial, the made-up person who has no seat yet.
  const [spare, setSpare] = useState<{ name: string; address: string } | null>(null);
  useEffect(() => setSpare(readDemo()?.people.find((p) => p.seat === null) ?? null), []);
  const ready = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(holder);
  return (
    <>
      {spare && holder === "" && <button type="button" className="button" onClick={() => { setName(spare.name); setHolder(spare.address); }}>Fill in {spare.name}, a made-up person</button>}
      <label>Name<input name="name" required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /></label>
      <label>Their wallet address<input name="holder" required autoComplete="off" spellCheck={false} pattern="[1-9A-HJ-NP-Za-km-z]{32,44}" title="A Solana wallet address" value={holder} onChange={(e) => setHolder(e.target.value.trim())} /></label>
      {ready && holder !== own && (
        <div className="compare" key={holder}>
          <p className="muted">Call {name || "them"} or meet them, and compare every character. Do not use the chat or email that the address came from.</p>
          <p className="address" aria-label="Address to compare">{holder.match(/.{1,4}/g)!.map((part, i) => <span key={i}>{part}</span>)}</p>
          <label className="check"><input type="checkbox" required />{name || "The person"} confirmed this whole address to me</label>
        </div>
      )}
      <p className="muted">Whoever holds this wallet can load up to this seat's limits.</p>
    </>
  );
}
