import Link from "next/link";
import { Shell } from "../components/shell.tsx";
export default function NotFound() {
  return <Shell><div className="door"><h1>Nothing here for you</h1><p>This company or seat does not exist, or your wallet has no seat in it.</p><Link className="button" href="/">Go to your companies</Link></div></Shell>;
}
