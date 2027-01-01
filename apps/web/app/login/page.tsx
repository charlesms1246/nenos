import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { AccountForm } from "../../components/account-forms.tsx";
import { Shell } from "../../components/shell.tsx";
import { SignIn } from "../../components/signin.tsx";
import { getAccount } from "../../lib/account.ts";
import { demoOn } from "../../lib/demo.ts";

export const metadata: Metadata = { title: "Log in" };

export default async function Page() {
  if (!demoOn()) notFound();
  if (await getAccount()) redirect("/dashboard");
  return (
    <Shell>
      <div className="enter">
        <section className="panel">
          <h1>Log in</h1>
          <p>Go on with your company where you left it.</p>
          <AccountForm fresh={false} />
          <p>New here? <Link href="/signup">Sign up</Link></p>
        </section>
        <section className="panel">
          <h2>Use your own wallet</h2>
          <p>For a seat or a company that belongs to your wallet. No password needed.</p>
          <SignIn />
        </section>
      </div>
    </Shell>
  );
}
