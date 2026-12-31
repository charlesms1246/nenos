import type { Metadata } from "next";
import { Hanken_Grotesk } from "next/font/google";
import { connection } from "next/server";
import { DemoBar } from "../components/demo-bar.tsx";
import { demoOn } from "../lib/demo.ts";
import { getSession } from "../lib/service.ts";
import "./globals.css";

const face = Hanken_Grotesk({ subsets: ["latin"], variable: "--face" });
export const metadata: Metadata = { title: { default: "Nenos", template: "%s · Nenos" }, description: "Company budgets that belong to seats, with a virtual card for each person. Test money." };

export default async function Layout({ children }: { children: React.ReactNode }) {
  // The security policy has a new code for each request, so no page may be built in advance.
  await connection();
  const demo = demoOn();
  const wallet = demo ? (await getSession().catch(() => null))?.wallet ?? null : null;
  return (
    <html lang="en" className={face.variable}>
      <body>
        {children}
        <footer>{process.env.VIBED_STANDIN === "1"
          ? "The virtual cards here come from a stand-in for Vibed, not from Vibed itself."
          : "The virtual cards come from Vibed's sandbox, where a test call settles each payment."}</footer>
        {demo && <DemoBar wallet={wallet} at={Date.now()} />}
      </body>
    </html>
  );
}
