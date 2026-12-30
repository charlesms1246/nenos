import type { Metadata } from "next";
import { Hanken_Grotesk } from "next/font/google";
import "./globals.css";

const face = Hanken_Grotesk({ subsets: ["latin"], variable: "--face" });
export const metadata: Metadata = { title: { default: "Nenos", template: "%s · Nenos" }, description: "Company budgets that belong to seats, with a virtual card for each person. Test money." };

export default function Layout({ children }: { children: React.ReactNode }) {
  return <html lang="en" className={face.variable}><body>{children}</body></html>;
}
