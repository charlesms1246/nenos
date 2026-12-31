import type { Metadata } from "next";
import { Shell } from "../../components/shell.tsx";
import { newCheck } from "../actions.ts";

export const metadata: Metadata = { title: "Check an ID" };
export default function Check() {
  return (
    <Shell>
      <div className="door">
        <h1>Check an employee ID</h1>
        <p>See if the person you are talking to holds a seat in a company right now. You get a link for them to open and sign.</p>
        <form action={newCheck}><button className="button primary">Start a check</button></form>
        <p className="muted">This does not prove their legal identity, or that the company is genuine.</p>
      </div>
    </Shell>
  );
}
