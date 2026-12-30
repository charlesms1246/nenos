import { callService, ServiceError } from "../../lib/service.ts";

const ACTIONS = ["reveal", "codes", "walletLink"];
const answer = (status: number, body: unknown) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

/** Passes card details from the card service to the holder. They are never logged or kept, so errors carry no detail either. */
export async function secret(request: Request, route: (body: { org: string; seat: number; action: string; message?: string; signature?: string }) => [string, unknown]) {
  if (request.headers.get("sec-fetch-site") !== "same-origin") return answer(403, { error: "This must come from the Nenos site." });
  const body = await request.json().catch(() => null);
  if (!body || !ACTIONS.includes(body.action) || !Number.isInteger(body.seat) || !/^\w{32,44}$/.test(body.org)) return answer(400, { error: "This request is not complete." });
  try {
    return answer(200, await callService("POST", ...route(body)));
  } catch (error) {
    return error instanceof ServiceError ? answer(error.status, { error: error.message }) : answer(500, { error: "Something went wrong on our side." });
  }
}
