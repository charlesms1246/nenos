import type { Metadata } from "next";
import Link from "next/link";
import { Shell } from "../../components/shell.tsx";
import { REPO } from "../../lib/site.ts";

export const metadata: Metadata = { title: "Terms" };
export default function Terms() {
  return (
    <Shell>
      <div className="lead"><h1>Terms</h1><p>This site is a demo on Solana devnet, with test money.</p></div>
      <div className="tiles">
        <section className="tile half"><h2>A demo</h2><p>It is offered as it is, and may change or stop. The program has not been audited. Do not send real money to it.</p></section>
        <section className="tile half"><h2>Your keys</h2><p>We never ask for a private key or seed phrase. You decide what your wallet signs.</p></section>
        <section className="tile half"><h2>What a limit covers</h2><p>Limits decide how much leaves the company account and who signs. They do not decide what a card buys, money on a card cannot be pulled back, and Solana cannot tell Vibed's payment address from another one.</p></section>
        <section className="tile half"><h2>Source code</h2><p>You can <a href={REPO} target="_blank" rel="noreferrer">read the code</a>. See also <Link href="/privacy">Privacy</Link>.</p></section>
      </div>
    </Shell>
  );
}
