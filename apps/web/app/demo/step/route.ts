import { demoOn, demoStep } from "../../../lib/demo.ts";

/** Tells only how far a made-up company has come. */
export async function GET(request: Request) {
  const step = demoOn() ? await demoStep(new URL(request.url).searchParams.get("org") ?? "").catch(() => null) : null;
  return Response.json({ step }, { status: step === null ? 404 : 200, headers: { "cache-control": "no-store" } });
}
