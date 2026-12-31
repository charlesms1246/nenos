import Link from "next/link";
import { Shell } from "../components/shell.tsx";
import { whySeatless } from "../lib/demo.ts";
import { getSession } from "../lib/service.ts";

export default async function NotFound() {
  // This page has to come even when something else does not answer.
  const why = await getSession().then((s) => s && whySeatless(s.wallet)).catch(() => null);
  if (why) return <Shell><div className="door"><h1>No seat in this company</h1><p>{why}</p></div></Shell>;
  return <Shell><div className="door"><h1>Nothing here for you</h1><p>Your wallet has no seat in this company, or the page does not exist. Someone who was removed sees this too.</p><Link className="button" href="/">Go to your companies</Link></div></Shell>;
}
