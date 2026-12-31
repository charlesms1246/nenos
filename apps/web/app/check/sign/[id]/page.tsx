import type { Metadata } from "next";
import { ProveSeat } from "../../../../components/identity.tsx";
import { Shell } from "../../../../components/shell.tsx";
import { SignIn } from "../../../../components/signin.tsx";
import { badgeOf, codeOf, findPlaces, short } from "../../../../lib/company.ts";
import { checkToSign, toList } from "../../../../lib/check.ts";
import { getNames } from "../../../../lib/db.ts";
import { getSession } from "../../../../lib/service.ts";

export const metadata: Metadata = { title: "Show your ID" };
export default async function Prove({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ org?: string }> }) {
  const { id } = await params;
  const check = checkToSign(id);
  const session = await getSession();
  const wanted = (await searchParams).org?.trim();
  const all = session && check ? (await findPlaces(session.wallet)).seats : [];
  const places = toList(all, wanted);
  const seats = places.map(({ org, id: seat, seq }) => {
    const { company, titles } = getNames(org);
    return { org, seat, label: `${titles.get(seat) ?? `Seat ${seat}`}, ${company?.name ?? short(org)}`, badge: badgeOf(company?.code ?? codeOf(org), seat, seq) };
  });
  return (
    <Shell>
      <div className="door">
        <h1>Show that you hold your seat</h1>
        {!check ? <p>This link has ended. Ask the person for a new one.</p> : check.used ? <p>This link was used. The other person can see the result.</p> : (
          <>
            <p className="notice">Only sign if you are talking to the person who sent this link right now. If someone just sent it to you, close this page.</p>
            {!session ? <SignIn /> : seats.length === 0 ? <p>Your wallet does not hold a seat in any company, so there is nothing to show.</p> : <ProveSeat id={id} wallet={session.wallet} seats={seats} />}
            {places.length < all.length && <form className="wide"><label>Your seat is not listed? Paste your company's address<input name="org" required defaultValue={wanted} /></label><button className="button">Find my seat</button></form>}
          </>
        )}
      </div>
    </Shell>
  );
}
