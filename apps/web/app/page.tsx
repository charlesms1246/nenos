import { redirect } from "next/navigation";
import { Landing } from "../components/landing.tsx";
import { Shell } from "../components/shell.tsx";
import { SignIn } from "../components/signin.tsx";
import { getAccount } from "../lib/account.ts";
import { demoOn } from "../lib/demo.ts";
import { getSession } from "../lib/service.ts";

export default async function Home() {
  const session = await getSession();
  if (session || await getAccount()) redirect("/dashboard");
  if (demoOn()) return <Shell><Landing /></Shell>;
  return (
    <Shell>
      <div className="door">
        <h1>Sign in to your company</h1>
        <p>Each seat has a monthly budget and a virtual card. Sign in with the wallet that holds your seat.</p>
        <SignIn />
      </div>
    </Shell>
  );
}
