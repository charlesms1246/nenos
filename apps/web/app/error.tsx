"use client";
export default function Failed({ retry }: { retry: () => void }) {
  return <main><div className="door"><p className="test">Test money</p><h1>This page could not be read</h1><p>Solana or the card service did not answer. If you just signed something, it may still have gone through: look at this page again before you repeat it.</p><div className="row"><button className="button primary" onClick={retry}>Try again</button><a className="button" href="/">Go to the first page</a></div></div></main>;
}
