import type { Metadata } from "next";
import { Shell } from "../../components/shell.tsx";
import { REPO } from "../../lib/site.ts";

export const metadata: Metadata = { title: "Privacy" };
export default function Privacy() {
  return (
    <Shell>
      <div className="lead"><h1>Privacy</h1><p>What this demo keeps, and what is public. Please use made-up names.</p></div>
      <div className="tiles">
        <section className="tile half"><h2>Never kept</h2><p>Private keys, seed phrases, card numbers, security codes and one-time codes.</p></section>
        <section className="tile half"><h2>Kept on our server</h2><p>Wallet addresses, the names and job titles you type, limits, loads, notes and categories of purchases, and invites.</p></section>
        <section className="tile half"><h2>Public on Solana</h2><p>Wallet addresses, seat numbers, limits and loads. Names and job titles are not on Solana. What is on Solana stays there.</p></section>
        <section className="tile half"><h2>In your browser</h2><p>A cookie that keeps you signed in, and the test keys of a trial, in that one tab. We use no trackers.</p></section>
        <section className="tile half"><h2>Your internet address</h2><p>Held in memory for a day, to share out the test companies fairly. It is not written to our records.</p></section>
        <section className="tile half"><h2>Questions</h2><p><a href={`${REPO}/issues`} target="_blank" rel="noreferrer">Open an issue on GitHub</a>. It is public.</p></section>
      </div>
    </Shell>
  );
}
