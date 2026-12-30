"use client";
export default function Failed({ reset }: { reset: () => void }) {
  return <main><div className="door"><p className="test">Test money</p><h1>This page could not be read</h1><p>Solana or the card service did not answer. Nothing was changed.</p><button className="button" onClick={reset}>Try again</button></div></main>;
}
