import type { Metadata } from "next";
import { Deck } from "../../components/deck.tsx";
import { Shell } from "../../components/shell.tsx";

export const metadata: Metadata = { title: "Pitch" };
export default function Pitch() {
  return <Shell><Deck /></Shell>;
}
