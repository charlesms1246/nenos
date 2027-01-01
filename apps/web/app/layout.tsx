import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { cookies, headers } from "next/headers";
import { connection } from "next/server";
import { DemoBar } from "../components/demo-bar.tsx";
import { Preloader } from "../components/preloader.tsx";
import { Wipe } from "../components/wipe.tsx";
import Link from "next/link";
import { getAccount } from "../lib/account.ts";
import { demoOn } from "../lib/demo.ts";
import { isDemoWallet } from "../lib/db.ts";
import { COOKIE, getSession } from "../lib/service.ts";
import "./globals.css";

const face = Geist({ subsets: ["latin"], variable: "--face" });
const mono = Geist_Mono({ subsets: ["latin"], variable: "--mono" });
export const metadata: Metadata = { title: { default: "Nenos", template: "%s · Nenos" }, description: "One company account on Solana, budgets that branch out from it, and a virtual card for each person. Test money." };

export default async function Layout({ children }: { children: React.ReactNode }) {
  // The security policy has a new code for each request, so no page may be built in advance.
  await connection();
  const demo = demoOn();
  const wallet = demo ? (await getSession().catch(() => null))?.wallet ?? null : null;
  // Only on arriving from elsewhere, and never over the screens of someone who is signed in.
  const arrives = ["none", "cross-site", "same-site"].includes((await headers()).get("sec-fetch-site") ?? "") && !(await cookies()).has(COOKIE);
  return (
    <html lang="en" className={`${face.variable} ${mono.variable}`}>
      <body>
        {arrives && <Preloader />}
        {children}
        <footer>
          {/* Said only once the site really runs against the sandbox. */}
          <p>{process.env.VIBED_SANDBOX === "1"
            ? "The virtual cards come from Vibed's sandbox, which gives no Solana address. Test money goes to an address we make up, and a test call tells Vibed that it was paid."
            : "Runs on Solana devnet with test money. The virtual cards come from a stand-in for Vibed."}</p>
          <p><Link href="/proof">Check it yourself</Link> · <Link href="/check">Check an employee ID</Link>{demo && <> · <Link href="/terms">Terms</Link> · <Link href="/privacy">Privacy</Link></>}</p>
        </footer>
        {demo && <DemoBar wallet={wallet} madeUp={wallet !== null && isDemoWallet(wallet)} at={Date.now()} account={(await getAccount()) !== null} />}
        <Wipe />
      </body>
    </html>
  );
}
