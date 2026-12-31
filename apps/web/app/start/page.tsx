import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Shell } from "../../components/shell.tsx";
import { StartCompany } from "../../components/start.tsx";
import { short } from "../../lib/company.ts";
import { getSession } from "../../lib/service.ts";

export const metadata: Metadata = { title: "Create a company" };
export default async function Start() {
  const session = await getSession();
  if (!session) redirect("/");
  return (
    <Shell person={short(session.wallet)}>
      <div className="narrow">
        <div className="title"><h1>Create a company</h1><p>One company account, with budgets that branch out from it. You add the other seats afterwards.</p></div>
        <StartCompany wallet={session.wallet} />
      </div>
    </Shell>
  );
}
