"use client";
export default function Failed({ reset }: { reset: () => void }) {
  return <main><div className="door"><p className="test">Test money</p><h1>This page could not be read</h1><p>Solana or the card service did not answer. Nothing was changed.</p><div className="row"><button className="button primary" onClick={reset}>Try again</button><a className="button" href="/">Go to the first page</a></div></div></main>;
}
