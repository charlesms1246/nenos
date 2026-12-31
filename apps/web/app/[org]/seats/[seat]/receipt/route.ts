import { findBought, type Which } from "../../../../../lib/bought.ts";
import { getReceipt } from "../../../../../lib/db.ts";
import { demoOn } from "../../../../../lib/demo.ts";
import { deleteReceipt, keepReceipt, LARGEST, MIME, readReceipt, readUpTo, typeOf } from "../../../../../lib/receipts.ts";
import { ServiceError } from "../../../../../lib/service.ts";

type Params = { params: Promise<{ org: string; seat: string }> };
const answer = (status: number, error: string | null) => Response.json(error === null ? {} : { error }, { status, headers: { "cache-control": "no-store" } });

/** The same rights as for the list of purchases, checked before anything is read or kept. */
const open = (changes: boolean, work: (request: Request, which: Which, found: Awaited<ReturnType<typeof findBought>>) => Promise<Response>) =>
  async (request: Request, { params }: Params) => {
    // Strangers may not keep files on our server.
    if (demoOn()) return answer(404, "Receipts are switched off in the trial.");
    if (changes && request.headers.get("sec-fetch-site") !== "same-origin") return answer(403, "This must come from the Nenos site.");
    try {
      const { org, seat } = await params;
      const asked = new URL(request.url).searchParams;
      const number = (text: string | null) => (text && /^\d{1,9}$/.test(text) ? Number(text) : -1);
      const which = { org, seat: number(seat), seq: number(asked.get("seq")), card: asked.get("card") ?? "", purchase: asked.get("purchase") ?? "" };
      const found = await findBought(which);
      if (changes && !found.mayChange) return answer(403, "Only the person whose card this is can change it.");
      return await work(request, which, found);
    } catch (error) {
      if (error instanceof ServiceError) return answer(error.status, error.message);
      console.error("a receipt could not be handled:", (error as Error).message);
      return answer(500, "Something went wrong on our side. Try again in a moment.");
    }
  };

export const GET = open(false, async (_, which, { row }) => {
  const receipt = getReceipt(which);
  if (!receipt) return answer(404, "There is no receipt.");
  return new Response(new Uint8Array(await readReceipt(receipt)), {
    headers: {
      "content-type": MIME[receipt.type], "content-disposition": `attachment; filename="receipt-${new Date(row.date).toISOString().slice(0, 10)}.${receipt.type}"`,
      "x-content-type-options": "nosniff", "cache-control": "no-store",
    },
  });
});

export const POST = open(true, async (request, which, { wallet }) => {
  const file = Number(request.headers.get("content-length") ?? 0) > LARGEST ? null : await readUpTo(request.body);
  if (!file) return answer(413, "This file is larger than 5 MB.");
  const type = typeOf(file);
  if (!type) return answer(415, "Choose a JPEG, PNG, WebP or PDF file.");
  const kept = await keepReceipt({ org: which.org, card: which.card, purchase: which.purchase, added_by: wallet }, type, file);
  if (kept === "taken") return answer(409, "This purchase has a receipt already.");
  if (kept === "full") return answer(507, "This company has no room left for receipts.");
  return answer(201, null);
});

export const DELETE = open(true, async (_, which, { wallet }) => {
  const receipt = getReceipt(which);
  if (!receipt) return answer(404, "There is no receipt.");
  if (receipt.added_by !== wallet) return answer(403, "Only the person who added this receipt can delete it.");
  await deleteReceipt(receipt);
  return answer(200, null);
});
