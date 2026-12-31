import Link from "next/link";
import { isAbove, type Company } from "../lib/company.ts";
import type { Removal } from "../lib/db.ts";

export const Unfinished = ({ company, wallet, removals }: { company: Company; wallet: string; removals: Removal[] }) => removals.map((r) => (
  <p key={`${r.seat}.${r.seq}`} className="notice">
    {r.ended ? `The time of ${r.name} in ${company.seats[r.seat].title} is over. The team keeps loading. The people below and the card were not checked yet.` : `Removing ${r.name} is not finished.`}{" "}
    {isAbove(company, wallet, r.seat) ? <Link href={`/${company.org}/seats/${r.seat}/remove/${r.seq}`}>{r.ended ? "Check now" : "Continue"}</Link> : "A manager above this seat can finish it."}
  </p>
));
