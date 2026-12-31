import { belongs, getCompany } from "../../../../../lib/company.ts";
import { getKept, getNames } from "../../../../../lib/db.ts";
import { earlierPeople } from "../../../../../lib/past.ts";
import { toCsv } from "../../../../../lib/csv.ts";
import { getCard, getPast, getSession, ServiceError } from "../../../../../lib/service.ts";

const plain = (status: number, text: string) => new Response(text, { status, headers: { "cache-control": "no-store" } });

export async function GET(request: Request, { params }: { params: Promise<{ org: string; seat: string }> }) {
  const { org, seat: id } = await params;
  const [session, company] = await Promise.all([getSession(), getCompany(org)]);
  if (!session) return plain(401, "Please sign in again.");
  const seat = /^\d{1,9}$/.test(id) ? company?.seats[Number(id)] : undefined;
  if (!company || !seat || !belongs(company, session.wallet)) return plain(404, "There is nothing here.");
  try {
    // The card service decides who may read this.
    const before = new URL(request.url).searchParams.get("earlier");
    const who = before === null ? { badge: seat.badge, name: seat.person ?? "" } : earlierPeople(seat, getNames(org).people).find((p) => String(p.seq) === before);
    if (!who) return plain(404, "There is nothing here.");
    const views = before === null ? [await getCard(org, seat.id)] : await getPast(org, seat.id, Number(before));
    const cards = views.flatMap((v) => (v.card ? [{ rows: v.purchases.rows, kept: getKept(org, v.card.id), who: { id: who.badge, title: seat.title, person: who.name, card: v.card.last4 ?? "" } }] : []));
    if (!cards.length) return plain(404, "There is no virtual card in this seat.");
    return new Response(toCsv(cards), {
      headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${who.badge.replace(/[^\w.-]/g, "")}.csv"`, "cache-control": "no-store" },
    });
  } catch (error) {
    return error instanceof ServiceError ? plain(error.status, error.message) : plain(500, "Something went wrong on our side.");
  }
}
