import Link from "next/link";
import { Shell } from "../components/shell.tsx";
export default function NotFound() {
  return <Shell><div className="door"><h1>Nothing here for you</h1><p>Your wallet has no seat in this company, or the page does not exist. Someone who was removed sees this too.</p><Link className="button" href="/">Go to your companies</Link></div></Shell>;
}
