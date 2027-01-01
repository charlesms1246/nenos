import Link from "next/link";
import { demoOn } from "../lib/demo.ts";
import { Links } from "./links.tsx";
import { Mark } from "./mark.tsx";
import { SignOut } from "./sign-out.tsx";

export function Shell({ org, name, here, person, card, approvals = null, children }: {
  org?: string; name?: string; here?: "dashboard" | "company" | "card" | "approvals"; person?: string; card?: boolean;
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
            <Link href="/dashboard" aria-current={here === "dashboard" ? "page" : undefined}>Dashboard</Link>
            <Link href={`/${org}`} aria-current={here === "company" ? "page" : undefined}>Company</Link>
            {card && <Link href={`/${org}/card`} aria-current={here === "card" ? "page" : undefined}>My card</Link>}
            {approvals !== null && <Link href={`/${org}/approvals`} aria-current={here === "approvals" ? "page" : undefined}>Approvals{approvals > 0 && <span className="count">{approvals}</span>}</Link>}
          </nav>
        )}
        {!org && !person && demoOn() && <Links />}
        <span className="test">Test money</span>
        {person && <span className="me"><Link href="/account" aria-label={`${person}, your account`}><span>{person}</span></Link> <SignOut /></span>}
        {!person && !org && demoOn() && <span className="me"><Link href="/login">Log in</Link></span>}
      </header>
      <main>{children}</main>
    </>
  );
}
