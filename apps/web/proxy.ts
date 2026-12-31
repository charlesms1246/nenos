import { NextResponse, type NextRequest } from "next/server";

/** Only scripts that this server sent may run, and the page may talk to this server only. */
export function proxy(request: NextRequest) {
  const nonce = btoa(crypto.randomUUID());
  const dev = process.env.NODE_ENV === "development";
  const policy = [
    "default-src 'none'", `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'", // widths of the budget bars
    "img-src 'self' data:", // wallets give their icon as data
    "font-src 'self'", `connect-src 'self'${dev ? " ws:" : ""}`, "form-action 'self'", "base-uri 'none'", "worker-src 'self'", "frame-ancestors 'none'",
  ].join("; ");
  const headers = new Headers(request.headers);
  headers.set("content-security-policy", policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("content-security-policy", policy);
  return response;
}
export const config = { matcher: "/((?!_next/static|favicon.ico).*)" };
