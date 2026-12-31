import type { Metadata } from "next";
import { Hanken_Grotesk } from "next/font/google";
import { connection } from "next/server";
import "./globals.css";

const face = Hanken_Grotesk({ subsets: ["latin"], variable: "--face" });
export const metadata: Metadata = { title: { default: "Nenos", template: "%s · Nenos" }, description: "Company budgets that belong to seats, with a virtual card for each person. Test money." };

export default async function Layout({ children }: { children: React.ReactNode }) {
  // The security policy has a new code for each request, so no page may be built in advance.
  await connection();
  return <html lang="en" className={face.variable}><body>{children}</body></html>;
}
