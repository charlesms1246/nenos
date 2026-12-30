import Link from "next/link";
import type { Removal } from "../lib/db.ts";

export const Unfinished = ({ org, removals }: { org: string; removals: Removal[] }) => removals.map((r) => (
  <p key={`${r.seat}.${r.seq}`} className="notice">Removing {r.name} is not finished. <Link href={`/${org}/seats/${r.seat}/remove/${r.seq}`}>Continue</Link></p>
));
