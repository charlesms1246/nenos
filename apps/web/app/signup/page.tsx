import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { AccountForm } from "../../components/account-forms.tsx";
import { Shell } from "../../components/shell.tsx";
import { SignIn } from "../../components/signin.tsx";
import { getAccount } from "../../lib/account.ts";
import { demoOn } from "../../lib/demo.ts";

export const metadata: Metadata = { title: "Sign up" };

export default async function Page() {
  if (!demoOn()) notFound();
  if (await getAccount()) redirect("/dashboard");
  return (
    <Shell>
      <div className="enter">
        <section className="panel">
          <h1>Sign up</h1>
          <p>You get a made-up company with test money, and play everyone in it. Come back to it from any device.</p>
          <AccountForm fresh={true} />
          <p>Have an account? <Link href="/login">Log in</Link></p>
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
