"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { REPO } from "../lib/site.ts";

const PAGES = [["/how-it-works", "How it works"], ["/security", "Security"], ["/get-started", "Get started"], ["/pitch", "Pitch"]];

export function Links() {
  const path = usePathname();
  return (
    <nav aria-label="Main" data-public>
      {PAGES.map(([href, name]) => <Link key={href} href={href} aria-current={path === href ? "page" : undefined}>{name}</Link>)}
      <a href={REPO} target="_blank" rel="noreferrer">GitHub</a>
    </nav>
  );
}
