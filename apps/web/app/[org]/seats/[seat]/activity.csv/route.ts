import { belongs, getCompany } from "../../../../../lib/company.ts";
import { toCsv } from "../../../../../lib/csv.ts";
import { getCard, getSession, ServiceError } from "../../../../../lib/service.ts";

const plain = (status: number, text: string) => new Response(text, { status, headers: { "cache-control": "no-store" } });

export async function GET(_: Request, { params }: { params: Promise<{ org: string; seat: string }> }) {
  const { org, seat: id } = await params;
  const [session, company] = await Promise.all([getSession(), getCompany(org)]);
  if (!session) return plain(401, "Please sign in again.");
  const seat = /^\d{1,9}$/.test(id) ? company?.seats[Number(id)] : undefined;
  if (!company || !seat || !belongs(company, session.wallet)) return plain(404, "There is nothing here.");
  try {
    // The card service decides who may read this.
    const view = await getCard(org, seat.id);
    if (!view.card) return plain(404, "There is no virtual card in this seat.");
    return new Response(toCsv(view.purchases.rows, { id: seat.badge, title: seat.title, person: seat.person ?? "", card: view.card.last4 ?? "" }), {
      headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${seat.badge.replace(/[^\w.-]/g, "")}.csv"`, "cache-control": "no-store" },
    });
  } catch (error) {
    return error instanceof ServiceError ? plain(error.status, error.message) : plain(500, "Something went wrong on our side.");
  }
}
