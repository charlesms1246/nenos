import type { Metadata } from "next";
import Link from "next/link";
import { Accept } from "../../../components/invite.tsx";
import { Watch } from "../../../components/load.tsx";
import { Shell } from "../../../components/shell.tsx";
import { SignIn } from "../../../components/signin.tsx";
import { SignOut } from "../../../components/sign-out.tsx";
import { openInvite } from "../../../lib/invite.ts";
import { getSession } from "../../../lib/service.ts";

export const metadata: Metadata = { title: "Your invite", referrer: "no-referrer", robots: { index: false } };

export default async function Invited({ params }: { params: Promise<{ secret: string }> }) {
  const { secret } = await params;
  const [found, session] = await Promise.all([openInvite(secret), getSession()]);
  const mine = !!found?.invite.wallet && found.invite.wallet === session?.wallet;
  if (mine && found!.seat.holder === session!.wallet) return (
    <Shell><div className="door"><h1>You have your seat</h1><p>You are {found!.seat.title} at {found!.company.name}.</p><Link className="button primary" href={`/${found!.company.org}/card`}>Open my card</Link></div></Shell>
  );
  if (!found?.open || (found.invite.wallet && !mine)) return (
    <Shell><div className="door"><h1>This invite cannot be used</h1><p>It has ended, or someone has answered it. If that was not you, tell the person who sent it, and ask for a new one.</p></div></Shell>
  );
  const { company, seat } = found;
  return (
    <Shell>
      <div className="door">
        <h1>{mine ? "One step left, and it is not yours" : `Join ${company.name}`}</h1>
        {mine ? (
          <>
            <Watch />
            <p>The person who invited you will call or meet you to compare this address. Read all of it to them. After they sign, you are {seat.title}.</p>
            <p className="address" aria-label="Your address">{session!.wallet.match(/.{1,4}/g)!.map((part, i) => <span key={i}>{part}</span>)}</p>
            <p className="muted">This page changes by itself when it is done. You can also close it and open the link again.</p>
          </>
        ) : (
          <>
            <p>You are invited to be {seat.title}. You get a virtual card of your own, loaded from the company account within the limits of that seat.</p>
            <p className="muted">Anyone can write any company name, so go on only if you know who sent you this link.</p>
            {!session ? <SignIn /> : (
              <>
                <p>You are signed in with the wallet {session.wallet.slice(0, 4)}…{session.wallet.slice(-4)}. This will be the wallet of your seat. <SignOut /></p>
                <Accept secret={secret} />
              </>
            )}
          </>
        )}
      </div>
    </Shell>
  );
}
