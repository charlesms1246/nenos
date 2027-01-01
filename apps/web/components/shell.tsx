import Link from "next/link";
import { demoOn } from "../lib/demo.ts";
import { Links } from "./links.tsx";
import { SignOut } from "./sign-out.tsx";

/** A trunk with two seats branching from it. */
export const Mark = () => (
  <svg className="mark" viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
    <path d="M4 2v16M4 6h6M4 14h6" fill="none" stroke="currentColor" strokeWidth="3" /><path d="M11 3h7v6h-7zM11 11h7v6h-7z" fill="currentColor" />
  </svg>
);

export function Shell({ org, name, here, person, card, approvals = null, children }: {
  org?: string; name?: string; here?: "company" | "card" | "approvals"; person?: string; card?: boolean;
  /** How many wait for this person, or null for someone who approves nothing. */
  approvals?: number | null; children: React.ReactNode;
}) {
  return (
    <>
      <header className="top">
        <Link href="/" className="brand"><Mark />Nenos</Link>
        {name && <span className="scope">{name}</span>}
        {org && (
          <nav aria-label="Main">
            <Link href={`/${org}`} aria-current={here === "company" ? "page" : undefined}>Company</Link>
            {card && <Link href={`/${org}/card`} aria-current={here === "card" ? "page" : undefined}>My card</Link>}
            {approvals !== null && <Link href={`/${org}/approvals`} aria-current={here === "approvals" ? "page" : undefined}>Approvals{approvals > 0 && <span className="count">{approvals}</span>}</Link>}
          </nav>
        )}
        {!org && demoOn() && <Links />}
        <span className="test">Test money</span>
        {person && <span className="me"><span>{person}</span> <SignOut /></span>}
      </header>
      <main>{children}</main>
    </>
  );
}
